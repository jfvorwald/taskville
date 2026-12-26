import { StrictMode } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";
import { BRIDGE_SOURCE_ID } from "../../../../../packages/domain/src/reducer/attention/index.ts";
import {
  eventLog,
  FakeCityEngine,
  register,
  SECRET,
  sse,
} from "../../../test/data/fake-city-engine.ts";
import { App } from "../../App.tsx";
import { selectionStore } from "../../city/interaction/selection.ts";
import { movementLabels } from "../../city/movement/labels.ts";
import { DEFAULT_PROJECT_ID, projectSelection, selectProject } from "../../data/project.ts";
import { getSettingsStore } from "../settings/store.ts";
import "../../styles/tokens.css";

// M11.18: access at the edges (design "Size, density and access"): a window zoomed to 200%, very
// long and right-to-left names and requests, reduced motion, and the order the keyboard takes.
// All data is synthetic.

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
  usePairing: () => ({ state: { status: "paired", secret: SECRET }, retry: () => {} }),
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

async function appOn(
  engine: FakeCityEngine,
  projectId: string,
  { width, height }: { width: number; height: number },
) {
  vi.stubEnv("VITE_TV_TEST_HOOKS", "1");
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

const all = (selector: string, root: ParentNode = document) => [
  ...root.querySelectorAll<HTMLElement>(selector),
];
const shown = (element: Element) =>
  getComputedStyle(element).visibility !== "hidden" && element.getClientRects().length > 0;
const cards = () => all('[data-testid="agent-label"]').filter(shown);
const requests = () => cards().filter((c) => c.dataset.request !== undefined);

const viewport = { width: window.innerWidth, height: window.innerHeight };
let view: Awaited<ReturnType<typeof render>> | undefined;

afterEach(async () => {
  await view?.unmount();
  view = undefined;
  document.getElementById("root")?.remove();
  getSettingsStore().set("reducedMotion", "system");
  selectionStore.select(null);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  localStorage.clear();
  sessionStorage.clear();
  selectProject(DEFAULT_PROJECT_ID);
  await page.viewport(viewport.width, viewport.height);
});

const LONG =
  "Coordinator of the harbour restoration and lighthouse maintenance night shift ".repeat(2);
const HEBREW = "\u05e1\u05d5\u05db\u05df \u05d1\u05d3\u05d9\u05e7\u05d5\u05ea (2)";
const ARABIC = "\u0648\u0643\u064a\u0644 \u0627\u0644\u0627\u062e\u062a\u0628\u0627\u0631 #3";
const NAMES = [LONG.trim(), HEBREW, ARABIC, "x".repeat(120)];
const COMMAND = `echo ${"a-very-long-unbroken-argument-".repeat(12)}`;

/** Four agents with those names, the first three asking to run a very long command. */
function crowd() {
  const emit = eventLog("p");
  const events = NAMES.flatMap((name, i) => {
    const agentId = `long-${i + 1}`;
    const ids = { agentId, sessionId: `session-${agentId}` };
    const registered = [
      emit(
        "agent.registered",
        { sourceAgentId: agentId, displayName: name, role: name, kind: "session" },
        ids,
      ),
      emit("session.started", {}, ids),
    ];
    if (i === 3) return registered;
    return [
      ...registered,
      emit(
        "request.opened",
        {
          requestId: `${agentId}-asks`,
          kind: "permission",
          toolName: "Bash",
          inputPreview: JSON.stringify({ command: COMMAND }),
        },
        { ...ids, sourceId: BRIDGE_SOURCE_ID, at: i + 1 },
      ),
    ];
  });
  const engine = new FakeCityEngine();
  engine.add("p", events);
  return engine;
}

async function app(width: number, height: number) {
  vi.stubEnv("VITE_TV_TEST_HOOKS", "1");
  vi.stubGlobal("fetch", appFetch(crowd()));
  selectProject("p");
  await page.viewport(width, height);
  const container = document.body.appendChild(document.createElement("div"));
  container.id = "root";
  view = await render(
    <StrictMode>
      <App />
    </StrictMode>,
    { container },
  );
  await vi.waitFor(() => expect(movementLabels.getSnapshot()).toHaveLength(4), WAIT);
  await vi.waitFor(() => expect(requests().length).toBeGreaterThan(1), WAIT);
  await document.fonts.ready;
  await new Promise((done) => setTimeout(done, 500));
}

/** What leaves the window sideways, and which requests cannot be pressed. */
function wrong() {
  const faults: string[] = [];
  const page_ = document.scrollingElement as HTMLElement;
  if (page_.scrollWidth > window.innerWidth) faults.push(`page ${page_.scrollWidth} wide`);
  for (const control of all("button, select, input").filter(shown)) {
    const box = control.getBoundingClientRect();
    const name = (control.getAttribute("aria-label") ?? control.textContent ?? "").slice(0, 30);
    if (box.width > 0 && (box.left < -1 || box.right > window.innerWidth + 1)) {
      faults.push(`${name} leaves the window: ${Math.round(box.left)} to ${Math.round(box.right)}`);
    }
  }
  for (const card of requests()) {
    for (const part of card.querySelectorAll<HTMLElement>("*")) {
      const box = part.getBoundingClientRect();
      if (box.width > 0 && box.right > card.getBoundingClientRect().right + 1) {
        faults.push(`${part.textContent?.slice(0, 30)} runs out of its card`);
      }
    }
    card.scrollIntoView({ block: "nearest" });
    const box = card.getBoundingClientRect();
    const x = (box.left + box.right) / 2;
    const hit = document.elementFromPoint(x, Math.min(box.top + 20, window.innerHeight - 1));
    if (!card.contains(hit)) faults.push(`${card.dataset.request} cannot be reached`);
  }
  return faults;
}

it.each([
  ["the desktop", 1440, 900],
  ["a phone", 390, 844],
  ["1440 x 900 zoomed to 200%", 720, 450],
  ["1280 x 720 zoomed to 200%", 640, 360],
  ["2560 x 1440 zoomed to 200%", 1280, 720],
])("holds very long and right-to-left names and requests on %s", async (_name, width, height) => {
  await app(width, height);
  expect(wrong()).toEqual([]);
  // A name is set apart from the text around it, so that its direction stays its own.
  for (const card of cards()) {
    const name = card.querySelector("bdi")?.textContent ?? "";
    // The presenter may shorten a very long name; what it shows is the name's start.
    expect(
      NAMES.some((one) => one.startsWith(name.replace(/(…|\.\.\.)$/u, "").trimEnd())),
      `${name.length}: ${name}`,
    ).toBe(true);
    expect(name.length).toBeGreaterThan(0);
  }
  // The open list and a card, at the same size.
  all("[data-agents-button]")[0]?.click();
  const list = () => document.querySelector<HTMLElement>('[data-testid="agent-list"]');
  await vi.waitFor(() => expect(all('[role="row"]', list() ?? document)).toHaveLength(4), WAIT);
  const names = all(
    '[role="row"] > * > span:first-child > bdi, [role="row"] > span:first-child > bdi',
    list() ?? document,
  ).map((n) => n.textContent ?? "");
  expect(names).toHaveLength(4);
  for (const name of names) {
    const own = name.replace(/(…|\.\.\.)$/u, "").trimEnd();
    expect(
      NAMES.some((one) => one.startsWith(own)),
      name,
    ).toBe(true);
  }
  expect(wrong().filter((fault) => !fault.endsWith("cannot be reached"))).toEqual([]);
  (list() as HTMLElement).focus();
  await userEvent.keyboard("{Escape}");
  requests()[0]?.click();
  await vi.waitFor(
    () => expect(document.querySelector('[data-testid="action-card"]')).not.toBeNull(),
    WAIT,
  );
  await new Promise((done) => setTimeout(done, 500));
  expect(wrong().filter((fault) => !fault.endsWith("cannot be reached"))).toEqual([]);
});

it.each([
  ["the desktop", 1440, 900],
  ["a phone", 390, 844],
])("animates nothing when motion is reduced, on %s", async (_name, width, height) => {
  getSettingsStore().set("reducedMotion", "on");
  await app(width, height);
  all("[data-agents-button]")[0]?.click();
  requests()[0]?.click();
  await new Promise((done) => setTimeout(done, 500));
  const moving = document
    .getAnimations()
    .map((a) => (a.effect as KeyframeEffect).target?.outerHTML.slice(0, 80));
  expect(moving).toEqual([]);
});

it.each([
  ["the desktop", 1440, 900],
  ["a phone", 390, 844],
])(
  "takes the keyboard from the header to the requests, in their order, on %s",
  async (_name, width, height) => {
    await app(width, height);
    (document.activeElement as HTMLElement | null)?.blur();
    const seen: HTMLElement[] = [];
    for (let i = 0; i < 40; i++) {
      await userEvent.tab();
      const at = document.activeElement as HTMLElement;
      if (seen.includes(at) || at === document.body) break;
      seen.push(at);
    }
    const place = (element: Element) => seen.indexOf(element as HTMLElement);
    const asked = seen.filter((e) => e.dataset.request !== undefined);
    expect(asked.map((e) => e.getAttribute("aria-keyshortcuts"))).toEqual(["1", "2", "3"]);
    // The header's controls come first, in the order they stand, History and Settings among them;
    // then the requests, with nothing between one and the next.
    const named = (e: Element) => e.getAttribute("aria-label") ?? e.textContent ?? "";
    const before = seen.slice(0, place(asked[0] as Element)).map(named);
    const wanted = [/need(s)? you$/u, /^Agents/u, /^History$/u, /^Settings$/u];
    const found = wanted.map((name) => before.findIndex((label) => name.test(label)));
    expect(found, `${before}`).toEqual([...found].sort((a, b) => a - b));
    expect(Math.min(...found), `${before}`).toBeGreaterThanOrEqual(0);
    expect(found.at(-1), `${before}`).toBe(before.length - 1);
    expect(place(asked[2] as Element) - place(asked[0] as Element)).toBe(2);
  },
);

it.each([
  ["the desktop", 1440, 900],
  ["a phone", 390, 844],
])(
  "wraps a project name without spaces in the list, its mark in sight, on %s",
  async (_n, width, height) => {
    const engine = crowd();
    for (const project of engine.projects.values()) project.name = "harbour".repeat(18);
    vi.stubEnv("VITE_TV_TEST_HOOKS", "1");
    vi.stubGlobal("fetch", appFetch(engine));
    selectProject("p");
    await page.viewport(width, height);
    const container = document.body.appendChild(document.createElement("div"));
    container.id = "root";
    view = await render(
      <StrictMode>
        <App />
      </StrictMode>,
      { container },
    );
    await vi.waitFor(() => expect(movementLabels.getSnapshot()).toHaveLength(4), WAIT);
    all("[data-agents-button]")[0]?.click();
    const named = () =>
      all('[data-testid="agent-list"] [role="row"] bdi').filter((b) =>
        /^harbour/u.test(b.textContent ?? ""),
      );
    await vi.waitFor(() => expect(named()).toHaveLength(4), WAIT);
    for (const name of named()) {
      const row = name.closest('[role="row"]') as HTMLElement;
      expect(name.getBoundingClientRect().right).toBeLessThanOrEqual(
        row.getBoundingClientRect().right,
      );
      expect(row.scrollWidth).toBeLessThanOrEqual(row.clientWidth);
      expect(Number.parseFloat(getComputedStyle(name, "::before").width)).toBeGreaterThanOrEqual(8);
    }
  },
);
