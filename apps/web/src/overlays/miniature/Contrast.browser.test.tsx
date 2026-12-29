import { StrictMode } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";
import { BRIDGE_SOURCE_ID } from "../../../../../packages/domain/src/reducer/attention/index.ts";
import { needsYou } from "../../../test/audio/fakes.ts";
import {
  eventLog,
  FakeCityEngine,
  register,
  SECRET,
  sse,
} from "../../../test/data/fake-city-engine.ts";
import { PROJECT as RECORDED } from "../../../test/data/fake-engine.ts";
import { timelineEngine } from "../../../test/history/ui/timeline-fixture.ts";
import { App } from "../../App.tsx";
import { selectionStore } from "../../city/interaction/selection.ts";
import { movementLabels } from "../../city/movement/labels.ts";
import { DEFAULT_PROJECT_ID, selectProject } from "../../data/project.ts";
import { getSettingsStore } from "../settings/store.ts";
import "../../styles/tokens.css";
import { attentionStore } from "../header/attentionSync.ts";

// M11.18: contrast, measured from the colours the page computes, in every theme by day and by
// night: 4.5 to 1 for text, 3 to 1 for marks and outlines. All data is synthetic.

vi.mock("../../audio/backend.ts", () => ({
  createWebAudioBackend: () => ({
    async start() {},
    setVolume() {},
    playCue() {},
    startLoop() {},
    stopLoop() {},
    silence() {},
  }),
}));
vi.mock("../../audio/loops.ts", () => ({ loadAmbientLoop: async () => new ArrayBuffer(0) }));
// The fixtures name their Git events with the watcher's hash, and the watcher runs git.
vi.mock("../../../../engine/src/sources/git/watcher.ts", () => ({
  shortHash: (text: string) => `${text.length}`,
}));
vi.mock("../../pairing/session.tsx", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../pairing/session.tsx")>()),
  usePairing: () => ({
    state: { status: "paired", secret: SECRET },
    retry: () => {},
    end: () => {},
  }),
}));
vi.mock("../../pairing/PairingNotice.tsx", () => ({ PairingNotice: () => null }));

vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });
const WAIT = { timeout: 60_000 };

/** The routes the whole app calls beside the city engine's own. */
function appFetch(engine: FakeCityEngine) {
  return async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = new URL(String(input), location.origin);
    if (url.pathname === "/v1/attention/events" && !url.searchParams.has("view")) {
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          const first = sse("snapshot", { projects: [], computedAt: new Date().toISOString() });
          controller.enqueue(new TextEncoder().encode(first));
          init?.signal?.addEventListener("abort", () => {
            controller.error(new DOMException("aborted", "AbortError"));
          });
        },
      });
      return new Response(body);
    }
    // A request made by `askers` is held with its command; the recording's inputs are not held.
    const held = /\/v1\/requests\/((asker-\d+)-\w+)\/input$/u.exec(url.pathname);
    if (held !== null) {
      const [, requestId, agentId] = held;
      return Response.json({
        projectId: url.searchParams.get("projectId"),
        requestId,
        sessionId: `session-${agentId}`,
        toolName: "Bash",
        toolInput: { command: `echo ${requestId}` },
        cwd: "/synthetic",
      });
    }
    if (url.pathname.includes("/input") || url.pathname.includes("/cost")) {
      return new Response("{}", { status: 404 });
    }
    return engine.fetch(input, init);
  };
}

const all = (selector: string, root: ParentNode = document) => [
  ...root.querySelectorAll<HTMLElement>(selector),
];
const viewport = { width: window.innerWidth, height: window.innerHeight };
let view: Awaited<ReturnType<typeof render>> | undefined;

afterEach(async () => {
  await view?.unmount();
  view = undefined;
  document.getElementById("root")?.remove();
  getSettingsStore().set("theme", "cyberpunk");
  getSettingsStore().set("dayNight", "auto");
  selectionStore.select(null);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  localStorage.clear();
  sessionStorage.clear();
  selectProject(DEFAULT_PROJECT_ID);
  await page.viewport(viewport.width, viewport.height);
});

type Rgba = [number, number, number, number];
const paint = document.createElement("canvas").getContext("2d", { willReadFrequently: true });

/** Any computed colour, whatever way the browser writes it, as red, green, blue and alpha. */
function rgba(color: string): Rgba {
  if (paint === null) throw new Error("no 2d canvas");
  paint.clearRect(0, 0, 1, 1);
  paint.fillStyle = color;
  paint.fillRect(0, 0, 1, 1);
  const [r = 0, g = 0, b = 0, a = 0] = paint.getImageData(0, 0, 1, 1).data;
  return [r, g, b, a / 255];
}

const over = ([r, g, b, a]: Rgba, under: Rgba): Rgba => [
  r * a + under[0] * (1 - a),
  g * a + under[1] * (1 - a),
  b * a + under[2] * (1 - a),
  1,
];

/** What is behind an element's content: its own fill and its ancestors', down to the page. */
function behind(element: Element | null): Rgba {
  const fills: Rgba[] = [];
  for (let at = element; at !== null; at = at.parentElement) {
    const fill = rgba(getComputedStyle(at).backgroundColor);
    fills.push(fill);
    if (fill[3] === 1) break;
  }
  return fills.reduceRight(
    (under, fill) => over(fill, under),
    rgba(getComputedStyle(document.body).backgroundColor),
  );
}

function ratio(a: Rgba, b: Rgba): number {
  const light = ([r, g, b_]: Rgba) => {
    const lin = (c: number) =>
      c / 255 <= 0.03928 ? c / 255 / 12.92 : ((c / 255 + 0.055) / 1.055) ** 2.4;
    return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b_);
  };
  const [x, y] = [light(a), light(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

const visible = (element: Element) => {
  const box = element.getBoundingClientRect();
  return box.width > 2 && box.height > 2 && getComputedStyle(element).visibility !== "hidden";
};

const describe_ = (element: Element) =>
  `${element.tagName.toLowerCase()}.${element.getAttribute("class")?.split(" ")[0] ?? ""} "${(element.textContent ?? "").slice(0, 24)}"`;

/** Every piece of text, mark and outline on the page that is too faint. */
function faint(): { faults: string[]; texts: number; marks: number } {
  const faults: string[] = [];
  let texts = 0;
  let marks = 0;
  const judge = (what: string, color: Rgba, back: Rgba, least: number) => {
    const found = ratio(over(color, back), back);
    if (found < least) faults.push(`${what}: ${found.toFixed(2)} of ${least}`);
  };
  for (const element of all("#root *")) {
    if (!visible(element) || element.closest(":disabled, [data-disabled]") !== null) continue;
    const style = getComputedStyle(element);
    const own = [...element.childNodes].some(
      (node) => node.nodeType === Node.TEXT_NODE && (node.textContent ?? "").trim() !== "",
    );
    // A button that draws its words at no size shows a mark instead.
    if (own && Number.parseFloat(style.fontSize) > 0 && !(element instanceof SVGElement)) {
      texts++;
      const size = Number.parseFloat(style.fontSize);
      const large = size >= 24 || (size >= 18.66 && Number(style.fontWeight) >= 700);
      judge(describe_(element), rgba(style.color), behind(element), large ? 3 : 4.5);
    }
  }
  // The marks: a project's square on a card and in the list, a header icon, a card's line.
  for (const mark of all('[data-testid="agent-label"] span[aria-hidden="true"]:empty')) {
    if (!visible(mark)) continue;
    marks++;
    judge(
      `the mark of ${mark.closest("button")?.textContent?.slice(0, 24)}`,
      rgba(getComputedStyle(mark).backgroundColor),
      behind(mark.parentElement),
      3,
    );
  }
  for (const name of all('[data-testid="agent-list"] [role="row"] bdi')) {
    const square = getComputedStyle(name, "::before");
    if (square.content === "none" || !visible(name)) continue;
    marks++;
    judge(`the square of ${name.textContent}`, rgba(square.backgroundColor), behind(name), 3);
  }
  for (const icon of all('[data-slot="header"] svg')) {
    if (!visible(icon)) continue;
    marks++;
    const stroke = getComputedStyle(icon).stroke;
    judge(
      `the icon of ${icon.closest("button")?.getAttribute("aria-label") ?? "the header"}`,
      rgba(stroke === "none" ? getComputedStyle(icon).color : stroke),
      behind(icon.parentElement),
      3,
    );
  }
  // A line runs over the city on a casing of its own, which is what it is read against.
  for (const group of all('[data-testid="miniature-line"]')) {
    const [casing, stroke] = all("line", group);
    if (casing === undefined || stroke === undefined) continue;
    const paint_ = getComputedStyle(casing);
    const [r, g, b, a] = rgba(paint_.stroke);
    const under = over(
      [r, g, b, a * Number(paint_.opacity)],
      rgba(getComputedStyle(document.body).backgroundColor),
    );
    marks++;
    judge("a card's line", rgba(getComputedStyle(stroke).stroke), under, 3);
  }
  return { faults: [...new Set(faults)], texts, marks };
}

/** Five projects, so that every project colour is on the page, two of them asking. */
function five() {
  const engine = new FakeCityEngine();
  for (let i = 0; i < 5; i++) {
    const project = `p${i}`;
    const emit = eventLog(project);
    const agentId = `asker-${i + 1}`;
    const ids = { agentId, sessionId: `session-${agentId}` };
    engine.add(project, [
      register(emit, agentId),
      emit("session.started", {}, ids),
      ...(i < 2
        ? [
            emit(
              "request.opened",
              {
                requestId: `${agentId}-first`,
                kind: "permission",
                toolName: "Bash",
                inputPreview: JSON.stringify({ command: `echo ${i}` }),
              },
              { ...ids, sourceId: BRIDGE_SOURCE_ID, at: i + 1 },
            ),
          ]
        : []),
    ]);
  }
  return engine;
}

const THEMES = ["cyberpunk", "aero", "solarpunk", "steampunk"] as const;
const MODES = ["day", "night"] as const;

it.each([
  ["the desktop", 1440, 900],
  ["a phone", 390, 844],
])("is readable in every theme by day and by night, on %s", async (_name, width, height) => {
  vi.stubEnv("VITE_TV_TEST_HOOKS", "1");
  vi.stubGlobal("fetch", appFetch(five()));
  selectProject("p0");
  await page.viewport(width, height);
  const container = document.body.appendChild(document.createElement("div"));
  container.id = "root";
  view = await render(
    <StrictMode>
      <App />
    </StrictMode>,
    { container },
  );
  await vi.waitFor(() => expect(movementLabels.getSnapshot()).toHaveLength(5), WAIT);
  await vi.waitFor(
    () => expect(all('[data-testid="agent-label"]').length).toBeGreaterThan(3),
    WAIT,
  );
  await document.fonts.ready;
  const found: string[] = [];
  const settle = () => new Promise((done) => setTimeout(done, 250));
  for (const theme of THEMES) {
    for (const mode of MODES) {
      getSettingsStore().set("theme", theme);
      getSettingsStore().set("dayNight", mode);
      // The header and the cards, then with the list open and a card's review beside them.
      await settle();
      const first = faint();
      expect(first.texts).toBeGreaterThan(8);
      all("[data-agents-button]")[0]?.click();
      all('[data-testid="agent-label"][data-request]')[0]?.click();
      await vi.waitFor(() => {
        const allow = all("button").find((b) => b.textContent === "Allow once");
        expect(allow?.matches(":disabled, [data-disabled]")).toBe(false);
      }, WAIT);
      await settle();
      const second = faint();
      expect(second.marks).toBeGreaterThan(3);
      found.push(...[...first.faults, ...second.faults].map((f) => `${theme} ${mode}: ${f}`));
      // The row under the pointer has a ground of its own, and any project may be on it.
      const squares = all('[data-testid="agent-list"] [role="row"] bdi').filter(
        (name) => getComputedStyle(name, "::before").content !== "none",
      );
      expect(squares).toHaveLength(5);
      for (const name of squares) {
        name.closest('[role="row"]')?.setAttribute("data-hovered", "true");
        const square = rgba(getComputedStyle(name, "::before").backgroundColor);
        const read = ratio(square, behind(name));
        if (read < 3) {
          found.push(`${theme} ${mode}, hovered: ${name.textContent} ${read.toFixed(2)} of 3`);
        }
      }
      all('button[aria-label="Close the agent list"]')[0]?.click();
      selectionStore.select(null);
      await settle();
    }
  }
  expect([...new Set(found)]).toEqual([]);
});

/** The page as it is on the glass, by the pixel. */
async function glass(): Promise<(x: number, y: number) => Rgba> {
  const image = new Image();
  image.src = `data:image/png;base64,${await page.screenshot({ save: false })}`;
  await image.decode();
  const canvas = document.createElement("canvas");
  canvas.width = image.width;
  canvas.height = image.height;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (context === null) throw new Error("no 2d canvas");
  context.drawImage(image, 0, 0);
  const { data } = context.getImageData(0, 0, image.width, image.height);
  const scale = image.width / window.innerWidth;
  return (x, y) => {
    const at = (Math.floor(y * scale) * image.width + Math.floor(x * scale)) * 4;
    return [data[at] ?? 0, data[at + 1] ?? 0, data[at + 2] ?? 0, 1];
  };
}

/**
 * How far each request's line stands out from what it covers: at places along it, the most that
 * any pixel across it differs from the same pixel with no line drawn. The middle value of those.
 */
async function requestLines(expected: readonly string[]): Promise<number[]> {
  const asking = all('[data-testid="agent-label"][data-request]').map((c) => c.dataset.agentId);
  const lines = all('[data-testid="miniature-line"]').filter((g) => asking.includes(g.dataset.for));
  expect(lines.map((g) => g.dataset.for)).toEqual(expected);
  const drawn = await glass();
  const layer = lines[0]?.closest("svg");
  if (!layer) throw new Error("no request has a line");
  layer.style.visibility = "hidden";
  const bare = await glass();
  layer.style.visibility = "";
  return lines.map((group) => {
    const line = group.querySelector("line:last-of-type") as SVGLineElement;
    const origin = layer.getBoundingClientRect();
    const [x1, y1, x2, y2] = ["x1", "y1", "x2", "y2"].map((n) => Number(line.getAttribute(n)));
    const [dx, dy] = [(x2 ?? 0) - (x1 ?? 0), (y2 ?? 0) - (y1 ?? 0)];
    const length = Math.hypot(dx, dy);
    const found: number[] = [];
    for (let along = 4; along < length - 4; along += 3) {
      let most = 0;
      for (let across = -3; across <= 3; across += 0.5) {
        const x = origin.left + (x1 ?? 0) + (dx * along - dy * across) / length;
        const y = origin.top + (y1 ?? 0) + (dy * along + dx * across) / length;
        const [with_, without] = [drawn(x, y), bare(x, y)];
        // Untouched pixels are no part of the line: there it passes under a card.
        if (with_.some((v, i) => Math.abs(v - (without[i] ?? 0)) > 8)) {
          most = Math.max(most, ratio(with_, without));
        }
      }
      if (most > 0) found.push(most);
    }
    expect(found.length, "a line long enough to be read").toBeGreaterThan(5);
    return found.sort((a, b) => a - b)[Math.floor(found.length / 2)] ?? 0;
  });
}

// M11.45: in the light themes by day a request's line was amber on tan, and hard to find.
it("draws a request's line 3 to 1 against the ground in every theme, by day and night", {
  timeout: 300_000,
}, async () => {
  vi.stubEnv("VITE_TV_TEST_HOOKS", "1");
  vi.stubGlobal("fetch", appFetch(five()));
  selectProject("p0");
  await page.viewport(1440, 900);
  const container = document.body.appendChild(document.createElement("div"));
  container.id = "root";
  view = await render(
    <StrictMode>
      <App />
    </StrictMode>,
    { container },
  );
  await vi.waitFor(() => expect(movementLabels.getSnapshot()).toHaveLength(5), WAIT);
  await vi.waitFor(
    () => expect(all('[data-testid="agent-label"][data-request]')).toHaveLength(2),
    WAIT,
  );
  await document.fonts.ready;
  // The cards come before their lines.
  await vi.waitFor(() => requestLines(["asker-1"]), WAIT);
  const found: string[] = [];
  for (const theme of THEMES) {
    for (const mode of MODES) {
      getSettingsStore().set("theme", theme);
      getSettingsStore().set("dayNight", mode);
      // Drawn in its new colors once a picture reads as the one before it, which takes a slow
      // computer longer.
      let reads: number[] = [];
      let settled = false;
      for (let tries = 0; tries < 15 && !settled; tries += 1) {
        await new Promise((done) => setTimeout(done, 1_000));
        const before = reads;
        // The second asker's card lies right beside them, which needs no line.
        reads = await requestLines(["asker-1"]);
        settled = reads.every((read, i) => Math.abs(read - (before[i] ?? 0)) < 0.1);
      }
      if (!settled) found.push(`${theme} ${mode}: still changing`);
      for (const read of reads) {
        if (read < 3) found.push(`${theme} ${mode}: ${read.toFixed(2)} of 3`);
      }
    }
  }
  expect(found).toEqual([]);
});

it("gives the sound and notification switches a box that shows on or off, in every theme", async () => {
  vi.stubEnv("VITE_TV_TEST_HOOKS", "1");
  vi.stubGlobal("fetch", appFetch(five()));
  selectProject("p0");
  await page.viewport(1440, 900);
  const container = document.body.appendChild(document.createElement("div"));
  container.id = "root";
  view = await render(
    <StrictMode>
      <App />
    </StrictMode>,
    { container },
  );
  await vi.waitFor(() => expect(movementLabels.getSnapshot()).toHaveLength(5), WAIT);
  all("[data-settings-toggle]")[0]?.click();
  const named = (name: string) =>
    all("#settings-panel-body label").find((l) => l.textContent === name) as HTMLElement;
  await vi.waitFor(() => expect(named("Mute")).toBeDefined(), WAIT);
  const switches = ["Mute", "Chime only", "Desktop notifications"];
  const box = (name: string) => getComputedStyle(named(name), "::before");
  for (const theme of THEMES) {
    for (const mode of MODES) {
      getSettingsStore().set("theme", theme);
      getSettingsStore().set("dayNight", mode);
      await new Promise((done) => setTimeout(done, 250));
      for (const name of switches) {
        const panel = behind(named(name));
        const at = `${theme} ${mode} ${name}`;
        expect(Number.parseFloat(box(name).width), at).toBeGreaterThanOrEqual(14);
        expect(box(name).borderStyle, at).toBe("solid");
        const edge = ratio(rgba(box(name).borderTopColor), panel);
        expect(edge, `${at} edge`).toBeGreaterThanOrEqual(3);
      }
    }
  }
  // On is a tick in the box, not only a colour; the keyboard is seen on it.
  for (const name of switches) expect(box(name).backgroundImage, name).toBe("none");
  const mute = named("Mute").querySelector("input") as HTMLInputElement;
  const tick = () => getComputedStyle(named("Mute"), "::after");
  expect(tick().content).toBe("none");
  mute.focus();
  await userEvent.keyboard(" ");
  await vi.waitFor(() => expect(named("Mute").dataset.selected).toBe("true"), WAIT);
  expect(tick().content).not.toBe("none");
  expect(
    ratio(rgba(tick().borderRightColor), rgba(box("Mute").backgroundColor)),
  ).toBeGreaterThanOrEqual(3);
  expect(named("Mute").dataset.focusVisible).toBe("true");
  expect(getComputedStyle(named("Mute")).outlineStyle).toBe("solid");
});

// M11.36: History's way back, which the walk above never reaches.
it.each([
  ["the desktop", 1440, 900],
  ["a phone", 390, 844],
])("keeps History's way back readable while somebody needs you, on %s", async (_n, w, h) => {
  vi.stubEnv("VITE_TV_TEST_HOOKS", "1");
  const city = appFetch(five());
  const recording = timelineEngine();
  vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) =>
    String(input).includes("/timelines") ? recording.fetcher(input, init) : city(input, init),
  );
  // The project the recording is of.
  selectProject(RECORDED);
  await page.viewport(w, h);
  const container = document.body.appendChild(document.createElement("div"));
  container.id = "root";
  view = await render(
    <StrictMode>
      <App />
    </StrictMode>,
    { container },
  );
  await vi.waitFor(() => expect(movementLabels.getSnapshot()).toHaveLength(5), WAIT);
  await page.getByRole("button", { name: "History", exact: true }).click();
  // Two people wait in another project: the totals come from the stream this page keeps empty.
  attentionStore.setState({
    ready: true,
    feed: {
      p1: { projectId: "p1", name: "p1", attention: [needsYou("a1"), needsYou("a2")] },
    },
  });
  const pill = await vi.waitFor(() => {
    const found = all('button[data-needs-you="true"]').find((b) =>
      b.textContent?.startsWith("Back to live"),
    );
    expect(found).toBeDefined();
    return found as HTMLElement;
  }, WAIT);
  // The marks of its timeline, a sign each, are text of their own.
  await vi.waitFor(
    () => expect(new Set(all("[data-marker]").map((m) => m.dataset.marker)).size).toBe(3),
    WAIT,
  );
  const faults: string[] = [];
  for (const theme of THEMES) {
    for (const mode of MODES) {
      getSettingsStore().set("theme", theme);
      getSettingsStore().set("dayNight", mode);
      await new Promise((done) => setTimeout(done, 250));
      for (const mark of all("[data-marker]")) {
        const said = `${theme} ${mode} ${mark.dataset.marker}`;
        const read = ratio(rgba(getComputedStyle(mark).color), behind(mark));
        if (read < 4.5) faults.push(`${said}: ${read.toFixed(2)}`);
        const edge = ratio(rgba(getComputedStyle(mark).borderTopColor), behind(mark));
        if (edge < 3) faults.push(`${said} outline: ${edge.toFixed(2)}`);
      }
      for (const words of [pill, ...all("span", pill)]) {
        const read = ratio(rgba(getComputedStyle(words).color), behind(words));
        if (read < 4.5) faults.push(`${theme} ${mode} "${words.textContent}": ${read.toFixed(2)}`);
      }
      // Amber with dark ink, as a request is in every theme, so that it is seen to be one.
      const [r, g, b] = rgba(getComputedStyle(pill).backgroundColor);
      if (!(r > g && r > b * 1.5))
        faults.push(`${theme} ${mode} fill: ${r},${g},${b} is not amber`);
      // Its outline says where it ends, on a light sky too.
      const edge = ratio(rgba(getComputedStyle(pill).borderTopColor), behind(pill));
      if (edge < 3) faults.push(`${theme} ${mode} outline: ${edge.toFixed(2)}`);
    }
  }
  expect(faults).toEqual([]);
});
