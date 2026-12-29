import { Canvas, type RootState } from "@react-three/fiber";
import { StrictMode } from "react";
import { Vector3 } from "three";
import { afterEach, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";
import { loadMoment } from "../../../../../fixtures/moments/index.ts";
import { BRIDGE_SOURCE_ID } from "../../../../../packages/domain/src/reducer/attention/index.ts";
import { clickRow } from "../../../test/clickRow.ts";
import {
  eventLog,
  FakeCityEngine,
  register,
  SECRET,
  sse,
} from "../../../test/data/fake-city-engine.ts";
import { App } from "../../App.tsx";
import { CityScene } from "../../city/buildings/CityScene.tsx";
import { fileScreenStore } from "../../city/crew/file-screen/fileScreenStore.ts";
import { cameraRig } from "../../city/interaction/cameraRig.ts";
import { selectionStore } from "../../city/interaction/selection.ts";
import { CITY_CAMERA, CITY_LAYOUT, fitZoom } from "../../city/layout/index.ts";
import { AgentLabels, agentAnchorId } from "../../city/movement/AgentLabels.tsx";
import { movementLabels } from "../../city/movement/labels.ts";
import { projectNumber } from "../../data/identity.ts";
import { DEFAULT_PROJECT_ID, selectProject } from "../../data/project.ts";
import { cityPaletteFromTokens, resolveTokens, themeController } from "../../themes/core/index.ts";
import { createAnchorSource } from "../host/anchors.ts";
import { worldAnchors } from "../host/index.ts";
import type { OverlayProps } from "../host/types.ts";
import { getSettingsStore } from "../settings/store.ts";
import { forgetNumbers } from "./list.ts";
import { landmarks, person } from "./reserved.ts";
import "../../styles/tokens.css";

// M11.18: the Busy recording in the real app, at every size of the design. Every quarter second of
// it, and at every beat, nothing may lie over anything else, every request must be reachable and
// every person named. The engine is scripted and the clock is driven; all data is synthetic.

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

vi.setConfig({ testTimeout: 240_000, hookTimeout: 120_000 });

const WIDTH = 1440;
const HEIGHT = 900;
const WAIT = { timeout: 60_000 };
const PLACES = ["Dispatch", "Workshop", "Test Lab", "Review", "Security", "Archives"];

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
        toolInput: {
          command: `echo ${requestId}`,
          description: "Check the canopy samples",
        },
        cwd: "/synthetic",
      });
    }
    if (url.pathname.includes("/input") || url.pathname.includes("/cost")) {
      return new Response("{}", { status: 404 });
    }
    return engine.fetch(input, init);
  };
}

interface Box {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

const overlap = (a: Box, b: Box, slack = 1) =>
  a.left < b.right - slack &&
  a.right > b.left + slack &&
  a.top < b.bottom - slack &&
  a.bottom > b.top + slack;

const shown = (element: Element) =>
  getComputedStyle(element).visibility !== "hidden" && element.getClientRects().length > 0;

const all = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)];
const cards = () => all('[data-testid="agent-label"]').filter(shown);

/** The part of an element that is seen: a row of a list may be scrolled partly or wholly away. */
function seen(element: Element): Box {
  let { left, top, right, bottom } = element.getBoundingClientRect();
  for (let at = element.parentElement; at !== null; at = at.parentElement) {
    if (getComputedStyle(at).overflowY === "visible") continue;
    const clip = at.getBoundingClientRect();
    left = Math.max(left, clip.left);
    top = Math.max(top, clip.top);
    right = Math.min(right, clip.right);
    bottom = Math.min(bottom, clip.bottom);
  }
  return { left, top, right: Math.max(left, right), bottom: Math.max(top, bottom) };
}

/** Pixels a meter of height takes in the view the drawn sizes were measured in. */
const MEASURED_METER =
  fitZoom({ width: 1440, height: 900 }, CITY_CAMERA, CITY_LAYOUT) *
  Math.cos((CITY_CAMERA.elevation * Math.PI) / 180);

/** Each person on screen, measured here from their own anchor, not by the code under test. */
function bodies(): Map<string, Box> {
  const found = new Map<string, Box>();
  // Points are projected onto the drawing, which under the desktop size starts under the header.
  const drawing = document.querySelector('[data-testid="scene-root"] canvas') as HTMLElement;
  const origin = drawing.getBoundingClientRect();
  for (const { id, urgent } of movementLabels.getSnapshot()) {
    const head = worldAnchors.getAnchor(`agent:${id}`);
    if (head === undefined) continue;
    const feet = worldAnchors.projectPoint([head[0], 0, head[2]]);
    const meter = worldAnchors.projectPoint([head[0], 1, head[2]]);
    if (feet === null || meter === null || !feet.visible) continue;
    const scale = (feet.y - meter.y) / MEASURED_METER;
    // Drawn sizes in the default view (M11.16): a session 84 px tall, a helper 58.
    const helper = head[1] < 3.5;
    const x = feet.x + origin.left;
    const y = feet.y + origin.top;
    found.set(id, {
      left: x - (helper ? 15 : 24) * scale,
      top: y - (helper ? 54 : 80) * scale,
      right: x + (helper ? 15 : 24) * scale,
      bottom: y + 4 * scale,
    });
    // The raised hand of someone who asks.
    if (urgent) {
      found.set(`${id}'s hand`, {
        left: x + 18 * scale,
        top: y - 78 * scale,
        right: x + 40 * scale,
        bottom: y - 48 * scale,
      });
    }
  }
  return found;
}

const signs = () =>
  all('[data-testid="scene-root"] span').filter(
    (span) => PLACES.includes(span.textContent ?? "") && shown(span),
  );

const chrome = () =>
  all(
    '[data-slot="header"] > *, [data-slot="timeline"] > *, [data-settings-floating], [data-testid="overlay-root"] > p',
  ).filter(shown);

/** How wide the text would be if nothing cut it. */
function textWidth(element: Element): number {
  const range = document.createRange();
  range.selectNodeContents(element);
  return range.getBoundingClientRect().width;
}

const frame = () => new Promise((resolve) => requestAnimationFrame(() => resolve(undefined)));
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const desktop = () => window.innerWidth >= 1190 && window.innerHeight >= 705;

/** The nearest ancestor that scrolls. */
function scroller(element: Element): HTMLElement | null {
  for (let at = element.parentElement; at !== null; at = at.parentElement) {
    if (at.scrollHeight > at.clientHeight && getComputedStyle(at).overflowY !== "visible")
      return at;
  }
  return null;
}

/** What is wrong with the screen now. */
function faults(openRequests: number) {
  const conflicts: string[] = [];
  const coveredRequests: string[] = [];
  const clippedControls: string[] = [];
  const shownCards = cards();
  // The city may be a list's neighbour: under the desktop size the rows scroll.
  const rects = shownCards
    .map((card) => ({ id: card.dataset.agentId ?? "", card, box: seen(card) }))
    .filter(({ box }) => box.bottom > box.top);
  const people = bodies();
  const overflow = all("[data-overflow-id]").map((e) => e.dataset.overflowId ?? "");
  const counts = all('[data-testid="line-count"]').filter(shown);
  const bubbles = all('[data-testid="quip-bubble"]').filter(shown);
  const labels = [
    ...rects.map(({ id, box }) => ({ what: `card ${id}`, box })),
    ...counts.map((count) => ({ what: `count ${count.textContent}`, box: seen(count) })),
    ...bubbles.map((b) => ({ what: `bubble ${b.dataset.agentId}`, box: seen(b) })),
  ];
  const root = document.querySelector('[data-testid="scene-root"]') as HTMLElement;
  const origin = root.getBoundingClientRect();
  const tops = landmarks(worldAnchors).map((r) => ({
    left: r.left + origin.left,
    top: r.top + origin.top,
    right: r.right + origin.left,
    bottom: r.bottom + origin.top,
  }));
  const places = signs().map((sign) => ({
    name: sign.textContent,
    box: sign.getBoundingClientRect(),
  }));
  const pieces = chrome().map((piece) => ({
    name: piece.textContent?.slice(0, 30),
    box: piece.getBoundingClientRect(),
  }));
  // Every control on the page that is not itself a card.
  const controls = all("button, select, input")
    .filter((c) => c.dataset.card === undefined && c.closest("[data-card]") === null && shown(c))
    .map((c) => ({ c, box: seen(c) }))
    .filter(({ box }) => box.bottom > box.top && box.right > box.left);
  for (const [i, { what, box }] of labels.entries()) {
    for (const other of labels.slice(i + 1)) {
      if (overlap(box, other.box)) conflicts.push(`${what} over ${other.what}`);
    }
    for (const [who, body] of people) {
      if (overlap(box, body)) conflicts.push(`${what} over person ${who}`);
    }
    for (const sign of places) {
      if (overlap(box, sign.box)) conflicts.push(`${what} over sign ${sign.name}`);
    }
    // A bubble hangs from its speaker, wherever they stand.
    if (!what.startsWith("bubble") && tops.some((top) => overlap(box, top))) {
      conflicts.push(`${what} over a landmark`);
    }
    for (const { c, box: control } of controls) {
      if (overlap(box, control)) {
        conflicts.push(`${what} over ${c.getAttribute("aria-label") ?? c.textContent}`);
      }
    }
  }
  for (const { id, card, box } of rects) {
    for (const piece of pieces) {
      if (overlap(box, piece.box)) conflicts.push(`card ${id} over ${piece.name}`);
    }
    const whole = card.getBoundingClientRect();
    if (whole.left < 0 || whole.right > window.innerWidth) {
      clippedControls.push(`${id} leaves the view`);
    }
    if (whole.width < 44 || whole.height < 44) clippedControls.push(`${id} is under 44 px`);
    // A name, a time and a project of everyday length share the card's first line.
    const head = card.querySelector("bdi");
    const project = card.querySelectorAll("bdi")[1];
    if (desktop() && head && project) {
      // The parts of a long name stand in the row by themselves.
      const a = (head.lastElementChild ?? head).getBoundingClientRect();
      const b = project.getBoundingClientRect();
      if (b.top >= a.bottom - 1) clippedControls.push(`${id}: the project wraps under the name`);
    }
    // Every name and project of the recording is read whole, but for a name too long for the row
    // (M11.50): its start gives way, then the project, and its last word, which tells it apart, stays.
    const [start, last] = head?.children.length === 2 ? [...head.children] : [];
    const short = start !== undefined && textWidth(start) > start.getBoundingClientRect().width + 1;
    for (const part of [last ?? head?.firstElementChild, short ? undefined : project]) {
      if (!part) continue;
      if (textWidth(part) > part.getBoundingClientRect().width + 0.1) {
        clippedControls.push(`${id}: "${part.textContent}" is cut off`);
      }
    }
    for (const part of card.querySelectorAll<HTMLElement>("*")) {
      const inner = part.getBoundingClientRect();
      if (inner.width > 0 && (inner.right > whole.right + 1 || inner.bottom > whole.bottom + 1)) {
        clippedControls.push(`${id}: ${part.textContent} runs out of its card`);
      }
    }
  }
  const requests = shownCards.filter((c) => c.dataset.request !== undefined);
  // Two slots and a "+1" where the window is short.
  const more = all('button[aria-label*=" more request"]').filter(shown);
  const slots = document.querySelector('[data-testid="compact-slots"]') !== null;
  const counted = slots ? Number(more[0]?.textContent?.slice(1) ?? 0) : 0;
  const reachable = requests.length + counted;
  if (reachable !== openRequests) {
    coveredRequests.push(`${reachable} of ${openRequests} requests can be opened`);
  }
  for (const card of [...requests, ...(slots ? more : [])]) {
    const list = scroller(card);
    const at = list?.scrollTop ?? 0;
    if (!desktop()) card.scrollIntoView({ block: "nearest" });
    const box = card.getBoundingClientRect();
    const hit = document.elementFromPoint((box.left + box.right) / 2, (box.top + box.bottom) / 2);
    if (!card.contains(hit)) coveredRequests.push(`${card.textContent} cannot be reached`);
    if (list !== null) list.scrollTop = at;
  }
  // A line passes under a sign, never over its name.
  const holes = all('[data-testid="miniature-cut"]').map((hole) => ({
    x: Number(hole.getAttribute("x")),
    y: Number(hole.getAttribute("y")),
    width: Number(hole.getAttribute("width")),
    height: Number(hole.getAttribute("height")),
  }));
  const ground = document.querySelector('[data-testid="scene-root"]')?.getBoundingClientRect();
  for (const sign of signs()) {
    const box = sign.getBoundingClientRect();
    const x = box.left - (ground?.left ?? 0);
    const y = box.top - (ground?.top ?? 0);
    const cut = holes.some(
      (h) =>
        h.x <= x + 1 &&
        h.y <= y + 1 &&
        h.x + h.width >= x + box.width - 1 &&
        h.y + h.height >= y + box.height - 1,
    );
    if (!cut) conflicts.push(`lines are not cut around the sign ${sign.textContent}`);
  }
  for (const line of all('[data-testid="miniature-line"]')) {
    const id = line.dataset.for ?? "";
    const body = people.get(id);
    const origin = line.closest("svg")?.getBoundingClientRect();
    if (!body || !origin) {
      conflicts.push(`line for ${id}, who is not on screen`);
      continue;
    }
    const x = Number(line.dataset.x) + origin.left;
    const y = Number(line.dataset.y) + origin.top;
    if (x < body.left - 12 || x > body.right + 12 || y < body.top - 12 || y > body.bottom + 12) {
      conflicts.push(`the line of ${id} does not start at its own figure`);
    }
  }
  const named = new Set([...shownCards.map((c) => c.dataset.agentId ?? ""), ...overflow]);
  const rows = movementLabels.getSnapshot();
  if (slots) {
    // Only requests have slots; everyone is one press away, and counted on that control.
    const agents = document.querySelector("[data-agents-button]")?.getAttribute("aria-label");
    if (agents !== `Agents ${rows.length}`) conflicts.push(`"${agents}" for ${rows.length}`);
  } else {
    for (const row of rows) {
      if (!named.has(row.id)) conflicts.push(`${row.id} is missing`);
    }
  }
  return [conflicts, coveredRequests, clippedControls] as const;
}

const viewport = { width: window.innerWidth, height: window.innerHeight };
let view: Awaited<ReturnType<typeof render>> | undefined;

afterEach(async () => {
  await view?.unmount();
  view = undefined;
  document.getElementById("root")?.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  forgetNumbers();
  // A turned city stays turned for the next page.
  cameraRig.reset();
  localStorage.clear();
  sessionStorage.clear();
  selectProject(DEFAULT_PROJECT_ID);
  await page.viewport(viewport.width, viewport.height);
});

/** The sizes of the design, and the desktop with the list of agents open over the city. */
const BUSY = [
  ["1440 x 900", 1440, 900, false],
  ["2560 x 1440", 2560, 1440, false],
  ["390 x 844", 390, 844, false],
  ["480 x 360", 480, 360, false],
  ["1440 x 900 with the list open", 1440, 900, true],
] as const;

/** How high the city's room is, and how high its drawing: the drawing follows some frames later. */
const heights = () => {
  const canvas = document.querySelector("canvas");
  return [canvas?.parentElement, canvas].map((el) =>
    Math.round(el?.getBoundingClientRect().height ?? 0),
  );
};

/** The recording is sampled this often, and at every moment something happens in it. */
const SAMPLE_MS = 250;
/** The least time between two placings of the cards (`Miniature.tsx`). */
const PLACE_MS = 125;

it.each(BUSY)(
  "keeps every request and person readable through the Busy minute, %s",
  async (_name, width, height, list) => {
    const moment = loadMoment("busy");
    const starts = Date.parse(moment.startsAt);
    // The app's clock is the recording's.
    let clock = 0;
    vi.spyOn(Date, "now").mockImplementation(() => starts + clock);
    const engine = new FakeCityEngine();
    for (const project of moment.projects) {
      engine.add(
        project.id,
        moment.events
          .filter((e) => e.atMs <= 0 && e.stored.projectId === project.id)
          .map((e) => e.stored),
      );
      const held = engine.projects.get(project.id);
      if (held) held.name = project.name;
    }
    vi.stubEnv("VITE_TV_TEST_HOOKS", "1");
    vi.stubGlobal("fetch", appFetch(engine));
    selectProject(moment.projects[0]?.id ?? DEFAULT_PROJECT_ID);
    await page.viewport(width, height);
    const container = document.body.appendChild(document.createElement("div"));
    container.id = "root";
    view = await render(
      <StrictMode>
        <App />
      </StrictMode>,
      { container },
    );
    await vi.waitFor(() => expect(movementLabels.getSnapshot().length).toBeGreaterThan(3), WAIT);
    await document.fonts.ready;
    if (list) document.querySelector<HTMLElement>("[data-agents-button]")?.click();
    await pause(500);
    // Only the page is judged, so the city's pixels are not drawn while the minute runs.
    for (const draw of ["drawArrays", "drawElements"] as const) {
      vi.spyOn(WebGL2RenderingContext.prototype, draw).mockImplementation(() => {});
      vi.spyOn(WebGL2RenderingContext.prototype, `${draw}Instanced`).mockImplementation(() => {});
    }
    // From here the clock is driven: walks, placing and ages all read it.
    const began = performance.now();
    vi.spyOn(performance, "now").mockImplementation(() => began + clock);

    const beats = [...new Set(moment.events.map((e) => e.atMs).filter((at) => at > 0))];
    const grid = Array.from({ length: moment.durationMs / SAMPLE_MS + 1 }, (_, i) => i * SAMPLE_MS);
    const found = new Map<string, number[]>();
    /** Judges the screen at the clock's moment; a still city draws seldom, so it is woken. */
    const sample = async () => {
      window.dispatchEvent(new PointerEvent("pointermove"));
      await frame();
      // In a short window the first request takes room from the city.
      await vi.waitFor(() => {
        const [room, drawing] = heights();
        expect(drawing).toBe(room);
      }, WAIT);
      await frame();
      await frame();
      return faults(open).flat();
    };
    /** Whether a fault is only that someone walks under a card which has not yet moved. */
    const underfoot = (fault: string) =>
      movementLabels.getSnapshot().some(
        // Walking with or without somewhere to be: either way the card was placed a step ago.
        (row) =>
          (row.onTheWay || row.state === "walking") && fault.endsWith(`over person ${row.id}`),
      );
    let passing = 0;
    let open = 0;
    let seenOpen = 0;
    for (const at of [...new Set([...grid, ...beats])].sort((a, b) => a - b)) {
      clock = at;
      if (beats.includes(at)) {
        const events = moment.events.filter((e) => e.atMs === at).map((e) => e.stored);
        engine.publish(...events);
        open += events.filter((e) => e.type === "request.opened").length;
        open -= events.filter(
          (e) => e.type === "request.resolved" || e.type === "request.expired",
        ).length;
        seenOpen = Math.max(seenOpen, open);
        // The news is read and drawn before the screen is judged.
        await pause(50);
      }
      let wrong = await sample();
      // A card is placed at most once in PLACE_MS, so somebody walking may be under one for
      // that long and no longer: it is looked at again that much later.
      if (wrong.some(underfoot)) {
        clock = at + PLACE_MS;
        const later = new Set(await sample());
        passing += wrong.filter((fault) => underfoot(fault) && !later.has(fault)).length;
        wrong = wrong.filter((fault) => !underfoot(fault) || later.has(fault));
      }
      for (const fault of wrong) found.set(fault, [...(found.get(fault) ?? []), at]);
    }
    expect(seenOpen).toBe(3);
    // Measured: none, and two in a run where frames were slow. More would be a card left behind.
    expect(passing).toBeLessThanOrEqual(4);
    expect(
      [...found].map(([fault, when]) => `${fault} [${when.length}: ${when.slice(0, 6)}]`),
    ).toEqual([]);
  },
);

/** The real app on one project's recorded events. */
async function appOn(
  engine: FakeCityEngine,
  projectId: string,
  { width = WIDTH, height = HEIGHT, preview = true } = {},
) {
  if (preview) vi.stubEnv("VITE_TV_TEST_HOOKS", "1");
  vi.stubGlobal("fetch", appFetch(engine));
  selectProject(projectId);
  await page.viewport(width, height);
  const container = document.body.appendChild(document.createElement("div"));
  container.id = "root";
  view = await render(
    <StrictMode>
      <App />
    </StrictMode>,
    { container },
  );
}

/** `count` agents, the last of them with two requests, the second the newest of all. */
function askers(count: number) {
  const emit = eventLog("p");
  const asks = (agentId: string, requestId: string, seconds: number) =>
    emit(
      "request.opened",
      {
        requestId,
        kind: "permission",
        toolName: "Bash",
        inputPreview: JSON.stringify({ command: `echo ${requestId}` }),
      },
      { agentId, sessionId: `session-${agentId}`, sourceId: BRIDGE_SOURCE_ID, at: seconds },
    );
  const ids = Array.from({ length: count }, (_, i) => `asker-${i + 1}`);
  const events = ids.flatMap((id, i) => [
    register(emit, id),
    emit("session.started", {}, { agentId: id, sessionId: `session-${id}` }),
    asks(id, `${id}-first`, i + 1),
  ]);
  const last = ids[count - 1] as string;
  events.push(asks(last, `${last}-second`, count + 1));
  const engine = new FakeCityEngine();
  engine.add("p", events);
  return { engine, last };
}

const cardText = () => document.querySelector('[data-testid="action-card"]')?.textContent ?? "";
const requestCard = (request: string) =>
  document.querySelector<HTMLButtonElement>(
    `[data-testid="agent-label"][data-request="${request}"]`,
  );

it("opens the very request whose card was clicked", async () => {
  const { engine, last } = askers(1);
  await appOn(engine, "p");
  await vi.waitFor(() => expect(requestCard(`${last}-second`)).not.toBeNull(), WAIT);

  requestCard(`${last}-second`)?.click();
  await vi.waitFor(() => expect(cardText()).toContain(`${last}-second`), WAIT);
  requestCard(`${last}-first`)?.click();
  await vi.waitFor(() => expect(cardText()).toContain(`${last}-first`), WAIT);
  // The person alone, picked anywhere else, is their first open request.
  selectionStore.select(null);
  selectionStore.select(last);
  await vi.waitFor(() => expect(cardText()).toContain(`${last}-first`), WAIT);
});

it("opens the very request picked from the overflow list", async () => {
  const { engine, last } = askers(14);
  await appOn(engine, "p", { width: 1190, height: 705 });
  const row = () => document.querySelector<HTMLButtonElement>('[data-testid="miniature-overflow"]');
  await vi.waitFor(() => expect(row()).not.toBeNull(), WAIT);
  await vi.waitFor(() => {
    if (row()?.getAttribute("aria-expanded") !== "true") row()?.click();
    const entry = document.querySelector<HTMLButtonElement>(
      `[data-testid="miniature-overflow-list"] [data-request="${last}-second"]`,
    );
    expect(entry).not.toBeNull();
    entry?.click();
    expect(cardText()).toContain(`${last}-second`);
  }, WAIT);
});

it("names the project on a card where only one project is shown", async () => {
  const { engine, last } = askers(1);
  const held = engine.projects.get("p");
  if (held) held.name = "Kite Fen";
  await appOn(engine, "p", { preview: false });
  const card = () => requestCard(`${last}-first`)?.textContent ?? "";
  await vi.waitFor(() => expect(card()).toContain("Kite Fen"), WAIT);

  // Privacy keeps the presenter's safe label, and the name leaves the card at once.
  getSettingsStore().set("privacyMode", true);
  await vi.waitFor(() => expect(card()).toContain(`Project ${projectNumber("p")}`), WAIT);
  expect(card()).not.toContain("Kite Fen");
  getSettingsStore().set("privacyMode", false);
});

it("closes the overflow list on the first Escape and lets the next one do its own work", async () => {
  const { engine, last } = askers(14);
  await appOn(engine, "p", { width: 1190, height: 705 });
  const row = () => document.querySelector<HTMLButtonElement>('[data-testid="miniature-overflow"]');
  const list = () => document.querySelector('[data-testid="miniature-overflow-list"]');
  await vi.waitFor(() => expect(row()).not.toBeNull(), WAIT);
  selectionStore.select(last);
  await vi.waitFor(() => expect(cardText()).toContain(`${last}-first`), WAIT);

  // From one of its entries, and from anywhere else while it is open.
  for (const from of ["entry", "page"]) {
    row()?.click();
    await vi.waitFor(() => expect(list()).not.toBeNull(), WAIT);
    if (from === "entry") list()?.querySelector("button")?.focus();
    else (document.activeElement as HTMLElement | null)?.blur();
    await userEvent.keyboard("{Escape}");
    await vi.waitFor(() => expect(list()).toBeNull(), WAIT);
    expect(document.activeElement, from).toBe(row());
    expect(selectionStore.getSnapshot(), from).toBe(last);
  }
  await userEvent.keyboard("{Escape}");
  await vi.waitFor(() => expect(selectionStore.getSnapshot()).toBeNull(), WAIT);
});

it("never lays the file screen over a card", async () => {
  await page.viewport(WIDTH, HEIGHT);
  // A flat view, 20 px to the meter, with one worker right of the city, where a card above
  // them would lie just where their file screen hangs.
  const anchors = createAnchorSource();
  const scale = [40 / WIDTH, 40 / HEIGHT];
  anchors.setProjection(
    [
      scale[0],
      0,
      0,
      0,
      0,
      scale[1],
      0,
      0,
      0,
      -(scale[1] as number),
      0.001,
      0,
      0,
      0,
      0,
      1,
    ] as number[],
    { width: WIDTH, height: HEIGHT },
  );
  anchors.setAnchor(agentAnchorId("a1"), [28, 4.4, 0]);
  movementLabels.set([
    { id: "a1", name: "A1", status: "Editing", onTheWay: false, state: "idle", urgent: false },
  ]);
  fileScreenStore.set({ agentId: "a1", path: "/synthetic/notes.ts" });
  const props = { anchors, mode: "live", selection: { selectedId: null, select: () => {} } };
  view = await render(
    <div data-testid="overlay-root" style={{ position: "relative", width: WIDTH, height: HEIGHT }}>
      <AgentLabels {...(props as unknown as OverlayProps)} />
    </div>,
  );
  const screen = () => document.querySelector<HTMLElement>('[data-testid="file-screen"]');
  await vi.waitFor(() => expect(cards()).toHaveLength(1), WAIT);
  await pause(700);
  await frame();
  // Room is made for it: it is not simply left out.
  expect(shown(screen() as HTMLElement)).toBe(true);
  const box = (screen() as HTMLElement).getBoundingClientRect();
  expect(overlap(box, (cards()[0] as HTMLElement).getBoundingClientRect())).toBe(false);
  fileScreenStore.set({ agentId: null, path: null });
  movementLabels.set([]);
});

it("keeps the request numbers when the window crosses the desktop size and back", async () => {
  const { engine, last } = askers(2);
  await appOn(engine, "p");
  const numbers = () =>
    cards()
      .filter((card) => card.dataset.request !== undefined)
      .map((card) => `${card.dataset.request} ${card.querySelector("span span")?.textContent}`)
      .sort();
  await vi.waitFor(() => expect(numbers()).toHaveLength(3), WAIT);
  // The oldest is answered; the others keep the numbers they had.
  const emit = eventLog("p");
  engine.publish({
    ...emit(
      "request.resolved",
      { requestId: "asker-1-first", resolution: "answered_elsewhere" },
      { agentId: "asker-1", sourceId: BRIDGE_SOURCE_ID, at: 10 },
    ),
    ingestSequence: engine.log("p").length + 1,
    sourceEventId: "answered",
  });
  const kept = [`${last}-first 2`, `${last}-second 3`];
  await vi.waitFor(() => expect(numbers()).toEqual(kept), WAIT);

  // Under the desktop size the same cards stand in a list, with the same numbers.
  await page.viewport(1000, 700);
  await vi.waitFor(
    () => expect(document.querySelector('[data-testid="reading-list"]')).not.toBeNull(),
    WAIT,
  );
  await vi.waitFor(() => expect(numbers()).toEqual(kept), WAIT);
  await page.viewport(WIDTH, HEIGHT);
  await vi.waitFor(() => expect(numbers()).toHaveLength(2), WAIT);
  expect(numbers()).toEqual(kept);
});

/** The app with two agents of one name, told apart by the folder each works in. */
async function namesakes(
  name: string,
  folders: readonly string[],
  size?: { width: number; height: number },
  /** The project they work in; with one of its own, each of them asks for something. */
  projectId = "p",
): Promise<void> {
  const emit = eventLog(projectId);
  const events = folders.flatMap((folder, i) => {
    const ids = { agentId: `a${i + 1}`, sessionId: `s${i + 1}` };
    return [
      emit(
        "agent.registered",
        { sourceAgentId: ids.agentId, displayName: name, role: "dev", kind: "session" },
        ids,
      ),
      emit("session.started", { workingDirectory: `/synthetic/worktrees/${folder}` }, ids),
      ...(projectId === "p"
        ? []
        : [emit("request.opened", { requestId: `r${i + 1}`, kind: "permission" }, ids)]),
    ];
  });
  const engine = new FakeCityEngine();
  engine.add(projectId, events);
  await appOn(engine, projectId, size);
  const shown = () => all("[data-card] bdi:first-of-type").map((one) => one.textContent ?? "");
  await vi.waitFor(() => {
    for (const folder of folders) expect(shown().some((one) => one.endsWith(folder))).toBe(true);
  }, WAIT);
  await frame();
}

it("keeps a long name on one row, shortened before the folder that tells it apart", async () => {
  const name = "Release preparation and regression sweep agent";
  await namesakes(name, ["harbour-lights", "harbour-masts"]);
  expect(cards()).toHaveLength(2);
  for (const card of cards()) {
    const told = card.querySelector("bdi") as HTMLElement;
    const row = told.parentElement as HTMLElement;
    // One row: two would be twice as high.
    expect(row.getBoundingClientRect().height).toBeLessThan(30);
    // It has the width of a request, more than the 320 of a card whose name fits.
    expect(card.getBoundingClientRect().width).toBeCloseTo(368, 0);
    // The whole name the card has is in its text, for whoever cannot see it cut.
    expect(told.textContent).toMatch(/^Release preparation a\.\.\. harbour-(lights|masts)$/u);
    // The folder is on screen in full, and what comes before it gave way.
    const [start, folder] = [...told.children] as HTMLElement[];
    expect(folder?.textContent).toMatch(/harbour-(lights|masts)$/u);
    expect(folder?.scrollWidth).toBeLessThanOrEqual((folder?.clientWidth ?? 0) + 1);
    expect(start?.scrollWidth).toBeGreaterThan(start?.clientWidth ?? 0);
    expect(folder?.getBoundingClientRect().right).toBeLessThanOrEqual(
      card.getBoundingClientRect().right,
    );
  }
});

/** The part of a card's name that tells it apart. */
const signOf = (card: Element) => card.querySelector("[data-sign]") as HTMLElement;

/**
 * The letter at `at` in that part of each card, which has to be on screen; `cut` where it has to be
 * too long for its room.
 */
function lettersOnCards(at: (text: string) => number, cut = true): string[] {
  return cards().map((card) => {
    const folder = signOf(card);
    const room = folder.getBoundingClientRect();
    if (cut) expect(textWidth(folder), "no room for all of it").toBeGreaterThan(room.width + 1);
    const text = document.createTreeWalker(folder, NodeFilter.SHOW_TEXT).nextNode() as Text;
    const letter = document.createRange();
    letter.setStart(text, at(text.data));
    letter.setEnd(text, at(text.data) + 1);
    const seen = letter.getBoundingClientRect();
    expect(seen.left).toBeGreaterThanOrEqual(room.left - 0.5);
    expect(seen.right).toBeLessThanOrEqual(room.right + 0.5);
    return letter.toString();
  });
}

// Two folders of one kind differ at their end.
it.each([
  ["Ida", "MMMM-WWWW-MMMM-WWWW-MMMM-WWWW-", ["a", "b"]],
  ["Noa", "ששששש-ששששש-ששששש-ששששש-ששש-", ["א", "ב"]],
])("shows the end of a folder too long for %s's card", async (name, folder, ends) => {
  await namesakes(
    name,
    ends.map((end) => folder + end),
  );
  expect(cards()).toHaveLength(2);
  expect(lettersOnCards((text) => text.length - 1).sort()).toEqual(ends);
});

// What follows the parent is the same for both, so it gives way first, and the parent keeps its end.
it.each([
  ["Kim", ["a", "b"], "MMMM-WWWW-MMMM-WWWW-MMMM-WWWW"],
  ["Tal", ["א", "ב"], "ששששש-ששששש-ששששש-ששששש-שששש"],
  ["Uma", ["integration-regression-a", "integration-regression-b"], "app"],
  ["Gil", ["WWWWWWWWWWWWWWWWWWWa", "WWWWWWWWWWWWWWWWWWWb"], "app"],
])("shows which parent %s's folder has", async (name, parents, folder) => {
  await namesakes(
    name,
    parents.map((parent) => `${parent}/${folder}`),
    undefined,
    "harbour-lights-and-masts-sweep",
  );
  expect(cards()).toHaveLength(2);
  const seen = lettersOnCards((text) => text.indexOf("/") - 1, false);
  expect(seen.sort()).toEqual(parents.map((parent) => parent.at(-1)));
});

it("shows all of a long folder that has room, where only its start differs", async () => {
  const folders = ["a/integration-regression-tests", "b/integration-regression-tests"];
  // Another name than above: whoever was told apart once keeps their folder while the page lives.
  await namesakes("Grace", folders);
  expect(cards()).toHaveLength(2);
  for (const card of cards()) {
    expect(card.querySelector("bdi")?.textContent).toMatch(
      /^Grace [ab]\/integration-regression-tests$/u,
    );
    const rest = card.querySelector("[data-rest]") as HTMLElement;
    for (const part of [signOf(card), rest]) {
      expect(textWidth(part)).toBeLessThanOrEqual(part.getBoundingClientRect().width + 0.5);
      expect(part.getBoundingClientRect().right).toBeLessThan(card.getBoundingClientRect().right);
    }
    // One path, with no gap in it.
    expect(rest.getBoundingClientRect().left).toBeCloseTo(
      signOf(card).getBoundingClientRect().right,
      0,
    );
  }
});

it("keeps a folder of several words together, however long the name before it", async () => {
  const folders = ["red integration", "blue integration"];
  await namesakes("Migration rehearsal and nightly sweep agent", folders);
  const shown = cards().map((card) => {
    const folder = card.querySelector("bdi")?.lastElementChild as HTMLElement;
    expect(textWidth(folder)).toBeLessThanOrEqual(folder.getBoundingClientRect().width + 0.5);
    return folder.textContent?.trim();
  });
  expect(shown.sort()).toEqual(["blue integration", "red integration"]);
});

it("keeps the folder of a short name on a request whose project has a long one", async () => {
  await namesakes("Eve", ["tide-a", "tide-b"], undefined, "harbour-lights-and-masts-sweep");
  expect(cards()).toHaveLength(2);
  const shown = cards().map((card) => {
    expect(card.dataset.request).toBeDefined();
    const project = card.querySelectorAll("bdi")[1] as HTMLElement;
    expect(project.scrollWidth, "a row with no room to spare").toBeGreaterThan(project.clientWidth);
    const folder = card.querySelector("bdi")?.lastElementChild as HTMLElement;
    expect(textWidth(folder)).toBeLessThanOrEqual(folder.getBoundingClientRect().width + 0.5);
    return folder.textContent?.trim();
  });
  expect(shown.sort()).toEqual(["tide-a", "tide-b"]);
});

/** The app with two agents of one word each, asking, in a project whose name has to be cut. */
async function oneWord(names: readonly string[]): Promise<HTMLElement[]> {
  const project = "harbour-lights-and-masts-sweep";
  const emit = eventLog(project);
  const engine = new FakeCityEngine();
  engine.add(
    project,
    names.flatMap((displayName, i) => {
      const ids = { agentId: `a${i + 1}`, sessionId: `s${i + 1}` };
      const who = { sourceAgentId: ids.agentId, displayName, role: "dev", kind: "session" };
      return [
        emit("agent.registered", who, ids),
        emit("session.started", {}, ids),
        emit("request.opened", { requestId: `r${i + 1}`, kind: "permission" }, ids),
      ];
    }),
  );
  await appOn(engine, project);
  const told = () => cards().map((card) => card.querySelector("bdi") as HTMLElement);
  await vi.waitFor(
    () =>
      expect(
        told()
          .map((one) => one.textContent)
          .sort(),
      ).toEqual(names),
    WAIT,
  );
  await frame();
  for (const card of cards()) {
    const label = card.querySelectorAll("bdi")[1] as HTMLElement;
    expect(label.scrollWidth, "a row with no room to spare").toBeGreaterThan(label.clientWidth);
  }
  return told();
}

it.each([
  ["long", ["integration-runner-a", "integration-runner-b"]],
  ["short", ["worker-001", "worker-002"]],
])("shortens the project before a name of one %s word", async (_length, names) => {
  for (const told of await oneWord(names)) {
    const word = told.lastElementChild as HTMLElement;
    expect(textWidth(word)).toBeLessThanOrEqual(word.getBoundingClientRect().width + 0.5);
  }
});

// Such a name is read from the right, so its last word stands at the left, as in any text.
it.each([
  ["a word", "סוכן בדיקות (2)", "סוכן", "(2)"],
  ["a folder", "סוכן בדיקות release-a", "סוכן", "release-a"],
])(
  "keeps the order of a name read from right to left that ends in %s",
  async (_end, name, first, last) => {
    await oneWord([name, "worker-003"].sort());
    const told = cards()
      .map((card) => card.querySelector("bdi") as HTMLElement)
      .find((one) => one.textContent === name) as HTMLElement;
    const at = (word: string) => {
      const texts = document.createTreeWalker(told, NodeFilter.SHOW_TEXT);
      for (
        let text = texts.nextNode() as Text | null;
        text;
        text = texts.nextNode() as Text | null
      ) {
        const from = text.data.indexOf(word);
        if (from === -1) continue;
        const range = document.createRange();
        range.setStart(text, from);
        range.setEnd(text, from + word.length);
        return range.getBoundingClientRect();
      }
      throw new Error(`no ${word}`);
    };
    expect(at(last).right).toBeLessThanOrEqual(at(first).left);
    // All of it is there: the project gave way.
    const word = told.lastElementChild as HTMLElement;
    expect(textWidth(word)).toBeLessThanOrEqual(word.getBoundingClientRect().width + 0.5);
  },
);

it("shows the end of a name of one word too long for its card", async () => {
  await oneWord(["WWWWWWWWWWWWWWWWWWWWWWWa", "WWWWWWWWWWWWWWWWWWWWWWWb"]);
  expect(lettersOnCards((text) => text.length - 1).sort()).toEqual(["a", "b"]);
});

it("keeps the wait time of a request inside its card, however long the folder", async () => {
  const folders = ["release-preparation-regression-c", "release-preparation-regression-d"];
  await namesakes("Lin", folders, undefined, "harbour-lights-and-masts-sweep");
  expect(cards()).toHaveLength(2);
  for (const card of cards()) {
    const wait = card.querySelector("bdi")?.parentElement?.lastElementChild?.lastElementChild;
    if (!wait) throw new Error("no wait time");
    expect(wait.textContent).toMatch(/\d+\s?[a-z]/u);
    const edge = card.getBoundingClientRect().right;
    expect(wait.getBoundingClientRect().left + textWidth(wait)).toBeLessThan(edge - 8);
    // The end of the folder is what tells them apart, and it is still there.
    const folder = card.querySelector("bdi")?.lastElementChild as HTMLElement;
    expect(folder.getBoundingClientRect().width).toBeGreaterThan(100);
  }
});

it("shows a name read from right to left with its folder, where the project gives way", async () => {
  const folders = ["release-a", "release-b"];
  await namesakes("סוכן בדיקות", folders, undefined, "harbour-lights-and-masts-sweep");
  expect(cards()).toHaveLength(2);
  for (const card of cards()) {
    const project = card.querySelectorAll("bdi")[1] as HTMLElement;
    expect(project.scrollWidth, "a row with no room to spare").toBeGreaterThan(project.clientWidth);
    expect(textWidth(signOf(card))).toBeLessThanOrEqual(
      signOf(card).getBoundingClientRect().width + 0.5,
    );
  }
});

it("reads a long name whole in the list of a phone", async () => {
  const name = "Release preparation and regression sweep agent";
  const phone = { width: 390, height: 844 };
  await namesakes(name, ["harbour-lights", "harbour-masts"], phone);
  const rows = () => [
    ...document.querySelectorAll<HTMLElement>('[data-testid="reading-list"] [data-card]'),
  ];
  expect(rows()).toHaveLength(2);
  for (const part of rows().flatMap((row) => [...row.querySelectorAll<HTMLElement>("bdi *")]))
    expect(part.scrollWidth, part.textContent ?? "").toBeLessThanOrEqual(part.clientWidth + 1);
});

it("keeps the Security sign clear of the people waiting in line", async () => {
  const palette = cityPaletteFromTokens(resolveTokens(themeController.theme(), "day"));
  await page.viewport(WIDTH, HEIGHT);
  let camera: (() => RootState) | undefined;
  view = await render(
    <div data-testid="scene-root" style={{ position: "fixed", inset: 0 }}>
      <Canvas dpr={1} onCreated={({ get }) => (camera = get)}>
        <CityScene layout={CITY_LAYOUT} palette={palette} />
      </Canvas>
    </div>,
  );
  const sign = () =>
    document.querySelector<HTMLElement>('[data-place-sign="security"]') as HTMLElement;
  await vi.waitFor(() => expect(sign()?.hidden).toBe(false), WAIT);
  await pause(500);
  const before = sign().getBoundingClientRect();

  const queue = CITY_LAYOUT.areas.find((area) => area.id === "security")?.queue ?? [];
  const line = Array.from({ length: 11 }, (_, i) => {
    const arm = queue[i % queue.length] as (typeof queue)[number];
    return { id: `w${i}`, x: arm.x + Math.floor(i / queue.length) * arm.step, z: arm.z };
  });
  movementLabels.set(
    line.map(({ id }) => ({
      id,
      name: id,
      status: "Waiting",
      onTheWay: false,
      state: "waiting",
      urgent: false,
    })),
  );
  for (const { id, x, z } of line) worldAnchors.setAnchor(agentAnchorId(id), [x, 4.4, z]);
  /** Where each of them is drawn, from the camera of this canvas. */
  const drawn = () => {
    const current = camera?.();
    return line.map(({ x, z }) => {
      const point = new Vector3(x, 0, z).project((current as RootState).camera);
      const feet = { x: ((point.x + 1) * WIDTH) / 2, y: ((1 - point.y) * HEIGHT) / 2 };
      return { left: feet.x - 16, top: feet.y - 68, right: feet.x + 16, bottom: feet.y };
    });
  };
  const covered = () =>
    drawn().filter((body) => overlap(sign().getBoundingClientRect(), body)).length;
  // The check means something: where the sign stood, somebody now waits.
  expect(drawn().some((body) => overlap(before, body))).toBe(true);
  await vi.waitFor(() => expect(covered()).toBe(0), WAIT);
  expect(sign().hidden).toBe(false);

  for (const { id } of line) worldAnchors.removeAnchor(agentAnchorId(id));
  movementLabels.set([]);
  // Nobody waits: it is back where it was.
  await vi.waitFor(
    () => expect(sign().getBoundingClientRect().top).toBeCloseTo(before.top, 0),
    WAIT,
  );
});

const text = (selector: string) => document.querySelector(selector)?.textContent ?? "";
const button = (name: RegExp) =>
  [...document.querySelectorAll<HTMLButtonElement>("button")].find(
    (b) => shown(b) && name.test(b.getAttribute("aria-label") ?? b.textContent?.trim() ?? ""),
  );
const list = () => document.querySelector<HTMLElement>('[data-testid="agent-list"]');

it("has the approved header: mark, projects, who needs you, agents, sound and settings", async () => {
  const { engine, last } = askers(2);
  const held = engine.projects.get("p");
  if (held) held.name = "Kite Fen";
  await appOn(engine, "p");
  await vi.waitFor(() => expect(button(/^3 need you$|^2 need you$/u)).toBeDefined(), WAIT);
  const header = () => text('[data-slot="header"]');
  expect(header()).toContain("Taskville");
  await vi.waitFor(() => expect(button(/^Kite Fen/u)).toBeDefined(), WAIT);
  expect(button(/^Back to Unsorted$/u)).toBeUndefined();
  for (const hidden of ["Taskville · paired"]) {
    const found = all("p").filter((p) => p.textContent === hidden && p.clientWidth > 1);
    expect(found, hidden).toEqual([]);
  }
  expect(button(/^Agents \d+$/u)).toBeDefined();
  expect(button(/^Sound$/u)?.getAttribute("aria-pressed")).toBe("false");

  // One row at the top, in order, none over another; the camera sits quietly at the lower right.
  const names = [/^\d+ needs? you$/u, /^Agents/u, /^History$/u, /^Sound$/u, /^Settings$/u];
  const row = names.map((name) => (button(name) as HTMLElement).getBoundingClientRect());
  for (const [i, box] of row.entries()) {
    expect(box.top, String(names[i])).toBeLessThan(80);
    expect(Math.min(box.width, box.height), String(names[i])).toBeGreaterThanOrEqual(32);
    const before = row[i - 1];
    if (before) expect(box.left, String(names[i])).toBeGreaterThanOrEqual(before.right - 1);
  }
  const zoom = (button(/^Zoom in$/u) as HTMLElement).getBoundingClientRect();
  expect(zoom.top).toBeGreaterThan(HEIGHT - 80);
  expect(zoom.left).toBeGreaterThan(WIDTH / 2);

  // "N need you" opens the oldest request.
  button(/^\d+ needs? you$/u)?.click();
  await vi.waitFor(() => expect(cardText()).toContain(`asker-1-first`), WAIT);
  expect(selectionStore.getSnapshot()).toBe("asker-1");
  expect(last).toBe("asker-2");
});

it("keeps the agent list in a drawer that Agents and L open", async () => {
  const { engine } = askers(2);
  await appOn(engine, "p");
  await vi.waitFor(() => expect(button(/^Agents \d+$/u)).toBeDefined(), WAIT);
  await vi.waitFor(() => expect(cards().length).toBeGreaterThan(0), WAIT);
  const open = () => list() !== null && shown(list() as HTMLElement);
  expect(open()).toBe(false);
  button(/^Agents/u)?.click();
  await vi.waitFor(() => expect(open()).toBe(true), WAIT);
  expect(button(/^Agents/u)?.getAttribute("aria-expanded")).toBe("true");
  // It keeps its place: nothing lies over it.
  await pause(800);
  const drawer = (list() as HTMLElement).getBoundingClientRect();
  for (const card of cards()) {
    expect(overlap(card.getBoundingClientRect(), drawer)).toBe(false);
  }
  await userEvent.keyboard("l");
  await vi.waitFor(() => expect(open()).toBe(false), WAIT);
  await userEvent.keyboard("L");
  await vi.waitFor(() => expect(open()).toBe(true), WAIT);
  // Escape from inside closes it and gives the keyboard back to "Agents".
  list()?.querySelector<HTMLElement>('[role="row"]')?.focus();
  await userEvent.keyboard("{Escape}");
  await vi.waitFor(() => expect(open()).toBe(false), WAIT);
  expect(document.activeElement).toBe(button(/^Agents/u));
});

it("tells the latest recorded change at the foot, and hides names under privacy at once", async () => {
  const { engine } = askers(1);
  const held = engine.projects.get("p");
  if (held) held.name = "Kite Fen";
  await appOn(engine, "p");
  const foot = () => text('[data-testid="recent-line"]');
  await vi.waitFor(() => expect(foot()).toContain("Kite Fen"), WAIT);
  expect(foot()).toMatch(/asker-1/u);
  expect(foot()).toMatch(/ago|now/u);
  getSettingsStore().set("privacyMode", true);
  await vi.waitFor(() => expect(foot()).not.toContain("Kite Fen"), WAIT);
  expect(foot()).not.toContain("asker-1");
  getSettingsStore().set("privacyMode", false);
});

it("opens settings under its own button, which stays put and covers nothing in the header", async () => {
  const { engine } = askers(1);
  await appOn(engine, "p");
  await vi.waitFor(() => expect(button(/^Settings$/u)).toBeDefined(), WAIT);
  const toggle = () => button(/^Settings$/u) as HTMLButtonElement;
  const before = toggle().getBoundingClientRect();
  toggle().click();
  await vi.waitFor(() => expect(toggle().getAttribute("aria-expanded")).toBe("true"), WAIT);
  await frame();
  await frame();
  const after = toggle().getBoundingClientRect();
  expect([after.left, after.top]).toEqual([before.left, before.top]);
  for (const name of [/^History$/u, /^Sound$/u]) {
    const header = button(name) as HTMLButtonElement;
    const box = header.getBoundingClientRect();
    const top = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
    expect(header.contains(top), String(name)).toBe(true);
  }
  toggle().click();
});

// M11.39: a card belongs to its robot at a glance.
const marks = () => all('[data-testid="need-mark"]').filter(shown);
const over = (a: Box, b: Box) =>
  a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
const gapBetween = (a: Box, b: Box) =>
  Math.hypot(
    Math.max(a.left - b.right, b.left - a.right, 0),
    Math.max(a.top - b.bottom, b.top - a.bottom, 0),
  );

/** What is wrong with the numbers on the robots, as drawn now. */
function markFaults(expected: Readonly<Record<string, string>>): string[] {
  const found: string[] = [];
  const people = bodies();
  const drawn = new Map(marks().map((mark) => [mark.dataset.mark as string, mark]));
  const listed = all('[data-testid="agent-label"], [data-testid="agent-label"] *').filter(shown);
  for (const [name, number] of Object.entries(expected)) {
    const row = movementLabels.getSnapshot().find((r) => r.name.startsWith(name));
    const mark = row === undefined ? undefined : drawn.get(row.id);
    if (row === undefined || mark === undefined) {
      found.push(`${name} has no number`);
      continue;
    }
    if (mark.textContent !== number) found.push(`${name} says ${mark.textContent}, not ${number}`);
    if (mark.getAttribute("aria-hidden") !== "true") found.push(`${name}'s number is read out`);
    const style = getComputedStyle(mark);
    if (parseFloat(style.fontSize) < 12) found.push(`${name}'s number is ${style.fontSize}`);
    if (style.transitionDuration !== "0s" || style.animationName !== "none") {
      found.push(`${name}'s number moves by itself`);
    }
    const box = mark.getBoundingClientRect();
    if (box.width < 14 || box.height < 14) found.push(`${name}'s number is too small`);
    const own = people.get(row.id) as Box;
    if (gapBetween(box, own) > 8) found.push(`${name}'s number is not on its robot`);
    // The face is the upper part of a robot; the feet and the ring are not.
    const face = { ...own, bottom: own.top + (own.bottom - own.top) * 0.6 };
    if (over(box, face)) found.push(`${name}'s number covers its face`);
    for (const [who, body] of people) {
      if (who !== row.id && over(box, body)) found.push(`${name}'s number covers ${who}`);
    }
    if (listed.some((card) => over(box, card.getBoundingClientRect()))) {
      found.push(`${name}'s number and a card lie on one another`);
    }
  }
  if (drawn.size !== Object.keys(expected).length) found.push(`${drawn.size} numbers are drawn`);
  return found;
}

it.each([
  ["at desktop size", 1440, 900],
  ["on a large monitor", 2560, 1440],
  ["on a phone", 390, 844],
  ["in the smallest window", 480, 360],
])("shows the card's number on each robot that asks, %s", async (_name, width, height) => {
  const { engine } = askers(3);
  await appOn(engine, "p", { width, height });
  // The last of them has two requests: the older one's number, and how many (M11.59).
  const expected = { "asker-1": "1", "asker-2": "2", "asker-3": "3×2" };
  await vi.waitFor(() => expect(markFaults(expected)).toEqual([]), WAIT);
});

it("keeps the number on its robot when the city is turned", async () => {
  const { engine } = askers(2);
  await appOn(engine, "p", { width: 1440, height: 900 });
  const expected = { "asker-1": "1", "asker-2": "2×2" };
  await vi.waitFor(() => expect(markFaults(expected)).toEqual([]), WAIT);
  const places = () => marks().map((m) => Math.round(m.getBoundingClientRect().left));
  const before = places();
  await userEvent.click(page.getByRole("button", { name: "Turn left" }));
  await vi.waitFor(() => expect(places()).not.toEqual(before), WAIT);
  await vi.waitFor(() => expect(markFaults(expected)).toEqual([]), WAIT);
});

/** The page as the Everyday moment has it after 30 seconds, with the clock stopped there. */
async function halfWay() {
  const moment = loadMoment("everyday");
  const starts = Date.parse(moment.startsAt);
  let clock = 0;
  vi.spyOn(Date, "now").mockImplementation(() => starts + clock);
  const engine = new FakeCityEngine();
  for (const project of moment.projects) {
    engine.add(
      project.id,
      moment.events
        .filter((e) => e.atMs <= 0 && e.stored.projectId === project.id)
        .map((e) => e.stored),
    );
  }
  await appOn(engine, moment.projects[0]?.id ?? DEFAULT_PROJECT_ID);
  await vi.waitFor(() => expect(movementLabels.getSnapshot().length).toBeGreaterThan(3), WAIT);
  await document.fonts.ready;
  // Only the page is judged, so the city's pixels are not drawn while the moment plays.
  for (const draw of ["drawArrays", "drawElements"] as const) {
    vi.spyOn(WebGL2RenderingContext.prototype, draw).mockImplementation(() => {});
    vi.spyOn(WebGL2RenderingContext.prototype, `${draw}Instanced`).mockImplementation(() => {});
  }
  // Half way through, with the walks driven by the same clock as the events: who asks stopped
  // where the recording had them by then.
  const began = performance.now();
  vi.spyOn(performance, "now").mockImplementation(() => began + clock);
  for (let at = 0; at <= 30_000; at += SAMPLE_MS) {
    clock = at;
    const events = moment.events.filter((e) => e.atMs > at - SAMPLE_MS && e.atMs <= at && at > 0);
    if (events.length > 0) {
      engine.publish(...events.map((e) => e.stored));
      await pause(50);
    }
    window.dispatchEvent(new PointerEvent("pointermove"));
    await frame();
    await frame();
  }
}

it("puts no card of the Everyday moment beside somebody else", async () => {
  await halfWay();
  const faulty = () => {
    const found: string[] = [];
    const people = [...bodies()].filter(([id]) => !id.endsWith("hand"));
    const asking = cards().filter((card) => card.dataset.request !== undefined);
    if (asking.length !== 2) found.push(`${asking.length} requests have a card`);
    for (const card of asking) {
      const box = card.getBoundingClientRect();
      const own = people.find(([id]) => id === card.dataset.agentId)?.[1] as Box;
      const gap = Math.round(gapBetween(box, own));
      if (gap > 60) found.push(`${card.textContent?.slice(0, 16)} is ${gap} px off`);
      for (const [id, body] of people) {
        if (id === card.dataset.agentId) continue;
        const who = movementLabels.getSnapshot().find((row) => row.id === id)?.name;
        const said = card.textContent?.slice(0, 16);
        if (gapBetween(box, body) < gapBetween(box, own)) found.push(`${said} is beside ${who}`);
        // The ring is wider than its robot, and reaches lower.
        const reach = (body.right - body.left) * 0.3;
        const ring = {
          left: body.left - reach,
          right: body.right + reach,
          top: body.bottom - reach * 1.6,
          bottom: body.bottom + reach,
        };
        if (over(box, ring)) found.push(`${said} lies on the ring of ${who}`);
      }
    }
    return found;
  };
  expect(faulty()).toEqual([]);
  // Its wider letters put the Archives sign where the first request stands.
  const themeId = themeController.theme().id;
  themeController.setTheme("steampunk");
  try {
    await document.fonts.ready;
    for (let turn = 0; turn < 10; turn += 1) await frame();
    expect(faulty()).toEqual([]);
  } finally {
    themeController.setTheme(themeId);
  }
});

// M11.39: the field stood with its foot below the smallest window when the keyboard reached it.
it("brings the whole note field and its ring into view when Tab reaches it, at 480 x 360", async () => {
  // Its held input runs to four lines, so the card must scroll to reach the field.
  const { engine, last } = askers(1);
  await appOn(engine, "p", { width: 480, height: 360 });
  await vi.waitFor(() => expect(requestCard(`${last}-first`)).not.toBeNull(), WAIT);
  requestCard(`${last}-first`)?.click();
  await vi.waitFor(() => expect(cardText()).toContain(`echo ${last}-first`), WAIT);
  await document.fonts.ready;
  const field = () => document.activeElement as HTMLElement;
  for (let press = 0; press < 30 && field().tagName !== "TEXTAREA"; press += 1) {
    await userEvent.tab();
  }
  expect(field().tagName).toBe("TEXTAREA");
  await frame();
  const style = getComputedStyle(field());
  const ring = Number.parseFloat(style.outlineWidth) + Number.parseFloat(style.outlineOffset);
  const box = field().getBoundingClientRect();
  const in_view = seen(field());
  expect(ring).toBeGreaterThan(0);
  expect(box.bottom + ring).toBeLessThanOrEqual(window.innerHeight);
  expect(box.top - ring).toBeGreaterThanOrEqual(0);
  expect(in_view.bottom - in_view.top).toBeCloseTo(box.height, 0);
});

// M11.39: one who settled under the pointer counted as an arrival at every placing after, so any
// card beside anybody walking past jumped.
/** Where a card is, to the pixel. */
const cornerOf = (card: HTMLElement | undefined) => {
  const box = card?.getBoundingClientRect();
  return box === undefined ? undefined : [Math.round(box.left), Math.round(box.top)];
};
const numbered = (number: string) =>
  cards().find(
    (card) => card.dataset.request !== undefined && card.textContent?.startsWith(number),
  );

it("keeps the card that was clicked where it is while its panel opens", async () => {
  await halfWay();
  const before = cornerOf(numbered("1"));
  expect(before).toBeDefined();
  await clickRow(() => numbered("1"));
  await vi.waitFor(() => expect(cardText()).toContain("pnpm test -- canopy"), WAIT);
  await frame();
  await frame();
  expect(cornerOf(numbered("1"))).toEqual(before);
  expect(cards().filter((card) => card.dataset.lit === "true")).toEqual([numbered("1")]);
});

/** The cards alone over a flat view: 20 px to the meter over the ground, 30 to a meter of height. */
async function flatCity(places: Readonly<Record<string, readonly [number, number]>>) {
  await page.viewport(WIDTH, HEIGHT);
  const anchors = createAnchorSource();
  const down = -40 / HEIGHT;
  anchors.setProjection(
    [40 / WIDTH, 0, 0, 0, 0, 60 / HEIGHT, 0, 0, 0, down, 0.001, 0, 0, 0, 0, 1] as number[],
    { width: WIDTH, height: HEIGHT },
  );
  const stand = (id: string, x: number, y: number) =>
    anchors.setAnchor(agentAnchorId(id), [(x - WIDTH / 2) / 20, 4.4, (y - HEIGHT / 2) / 20]);
  for (const [id, [x, y]] of Object.entries(places)) stand(id, x, y);
  const say = (words: Readonly<Record<string, string>> = {}) =>
    movementLabels.set(
      Object.keys(places).map((id) => ({
        id,
        name: id,
        status: words[id] ?? "Editing",
        onTheWay: false,
        state: "idle",
        urgent: false,
      })),
    );
  say();
  const props = { anchors, mode: "live", selection: { selectedId: null, select: () => {} } };
  view = await render(
    <div data-testid="overlay-root" style={{ position: "relative", width: WIDTH, height: HEIGHT }}>
      <AgentLabels {...(props as unknown as OverlayProps)} />
    </div>,
  );
  const card = (id: string) =>
    document.querySelector<HTMLElement>(`[data-agent-id="${id}"]`) as HTMLElement;
  /** A card's box as the layout means it: from the drawing's corner. */
  const at = (id: string) => {
    const from = (
      document.querySelector('[data-testid="overlay-root"]') as HTMLElement
    ).getBoundingClientRect();
    const box = card(id).getBoundingClientRect();
    return {
      left: Math.round(box.left - from.left),
      top: Math.round(box.top - from.top),
      right: Math.round(box.right - from.left),
      bottom: Math.round(box.bottom - from.top),
    };
  };
  const body = (id: string) => person(anchors, id, false)?.body as Box;
  const width = (id: string) => body(id).right - body(id).left;
  await vi.waitFor(() => expect(cards()).toHaveLength(Object.keys(places).length), WAIT);
  return { stand, say, card, at, body, width };
}

it("grows a card away from whoever stands at its end when its words get longer", async () => {
  const { stand, say, at, body, width } = await flatCity({ a1: [800, 500], b1: [1150, 700] });
  await pause(1000);
  const before = at("a1");
  // In the way of a wider card, and not nearer to it than its own robot. No sign is at its left.
  const gap = body("a1").top - before.bottom;
  expect(gap).toBeGreaterThan(0);
  stand("b1", before.right + gap + 8 + width("b1") / 2, before.top + 50);
  await pause(1500);
  expect(at("a1")).toEqual(before);
  say({ a1: "Editing the longest file name of the whole canopy" });
  await vi.waitFor(() => expect(at("a1").right - at("a1").left).toBeGreaterThan(300), WAIT);
  await pause(400);
  expect(at("a1").right).toBe(before.right);
  expect(at("a1").bottom).toBeLessThanOrEqual(before.bottom);
  movementLabels.set([]);
});

it("keeps the card that has the keyboard's focus, also when the mouse has passed over it", async () => {
  const { stand, card, at } = await flatCity({ a1: [350, 400], b1: [1100, 650] });
  await pause(1000);
  await userEvent.keyboard("{Tab}");
  card("a1").focus();
  expect(card("a1").matches(":focus-visible")).toBe(true);
  await userEvent.hover(card("a1"));
  await userEvent.hover(card("b1"));
  await userEvent.unhover(card("b1"));
  const before = at("a1");
  stand("a1", 350, 760);
  await pause(1500);
  expect(at("a1")).toEqual(before);
  card("a1").blur();
  await vi.waitFor(() => expect(at("a1").top).toBeGreaterThan(before.top + 200), WAIT);
  movementLabels.set([]);
});

it("keeps the card under the mouse when the keyboard goes to another", async () => {
  const { stand, card, at } = await flatCity({ a1: [350, 400], b1: [1100, 650] });
  await pause(1000);
  await userEvent.hover(card("a1"));
  card("b1").focus();
  const before = at("a1");
  stand("a1", 350, 760);
  await pause(1500);
  expect(at("a1")).toEqual(before);
  await userEvent.unhover(card("a1"));
  await vi.waitFor(() => expect(at("a1").top).toBeGreaterThan(before.top + 200), WAIT);
  movementLabels.set([]);
});

it("brings a request's card back to its robot once what was in the way has gone", async () => {
  const { engine, last } = askers(1);
  await appOn(engine, "p");
  const card = () => requestCard(`${last}-first`) as HTMLElement;
  const gap = () => {
    const own = bodies().get(last) as Box;
    return gapBetween(card().getBoundingClientRect(), own);
  };
  await vi.waitFor(() => expect(gap()).toBeLessThan(17), WAIT);
  // Something lies all round the robot for a while.
  const own = bodies().get(last) as Box;
  const root = document.querySelector('[data-testid="overlay-root"]') as HTMLElement;
  const from = root.getBoundingClientRect();
  const block = document.createElement("p");
  Object.assign(block.style, {
    position: "absolute",
    margin: "0",
    left: `${own.left - from.left - 60}px`,
    top: `${own.top - from.top - 60}px`,
    width: `${own.right - own.left + 120}px`,
    height: `${own.bottom - own.top + 120}px`,
  });
  root.append(block);
  await vi.waitFor(() => expect(gap()).toBeGreaterThan(40), WAIT);
  block.remove();
  await vi.waitFor(() => expect(gap()).toBeLessThan(17), { timeout: 8_000 });
});

it("counts an arrival once, and moves only a card the newcomer crowds", async () => {
  const { stand, card, at, width } = await flatCity({
    a1: [350, 400],
    b1: [700, 400],
    c1: [1100, 650],
  });
  // Everybody has stood long enough to have arrived.
  await pause(1500);

  await userEvent.hover(card("a1"));
  const held = at("a1");
  stand("a1", 350, 760);
  await pause(1200);
  expect(at("a1")).toEqual(held);

  // Somebody walks down the right side of b1's card, near enough to be crowded by it.
  const beside = at("b1");
  const half = width("c1") / 2;
  for (let step = 0; step < 15; step += 1) {
    stand("c1", beside.right + 6 + half, beside.top + 40 + step * 4);
    await pause(100);
  }
  expect(at("b1")).toEqual(beside);

  // The one who settled gets its own card's move once nothing holds it.
  await userEvent.unhover(card("a1"));
  await vi.waitFor(() => expect(at("a1").top).toBeGreaterThan(held.top + 200), WAIT);
  movementLabels.set([]);
});
