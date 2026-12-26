import { StrictMode } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";
import { BRIDGE_SOURCE_ID } from "../../../../../packages/domain/src/reducer/attention/index.ts";
import {
  projectStateHash,
  REDUCER_VERSION,
  replay,
} from "../../../../../packages/domain/src/reducer/index.ts";
import {
  eventLog,
  FakeCityEngine,
  register,
  SECRET,
  sse,
} from "../../../test/data/fake-city-engine.ts";
import { App } from "../../App.tsx";
import { selectionStore } from "../../city/interaction/selection.ts";
import { DEFAULT_PROJECT_ID, projectSelection, selectProject } from "../../data/project.ts";
import { drawer } from "../agent-list/drawer.ts";
import { getSettingsStore } from "../settings/store.ts";
import { forgetNumbers } from "./list.ts";
import "../../styles/tokens.css";

// M11.18: the keys (design "Size, density and access"). They open and close; none of them
// answers a request. All data is synthetic.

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
/** For what follows at once, so that a failure shows soon. */
const QUICK = { timeout: 10_000 };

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
    // History: the live recording of a project, up to its latest moment.
    const [area, id = "", leaf] = url.pathname.split("/").slice(2).map(decodeURIComponent);
    if (area === "projects" && leaf === "timelines") {
      const log = engine.log(id);
      const timeline = {
        id: `live:${id}`,
        kind: "live",
        projectId: id,
        firstSequence: 1,
        lastSequence: log.length,
        firstAt: log[0]?.receivedAt,
        lastAt: log.at(-1)?.receivedAt,
        eventCount: log.length,
      };
      return Response.json({ projectId: id, timelines: [timeline] });
    }
    if (area === "timelines" && leaf === "state") {
      const projectId = id.slice("live:".length);
      const cursor = Number(url.searchParams.get("at"));
      const state = replay(projectId, engine.log(projectId).slice(0, cursor));
      return Response.json({
        timelineId: id,
        at: state.head,
        cursor: state.head,
        reducerVersion: REDUCER_VERSION,
        stateHash: projectStateHash(state),
        state,
        attention: [],
        computedAt: new Date().toISOString(),
      });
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
  await mount();
}

async function mount() {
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
const all = (selector: string, root: ParentNode = document) => [
  ...root.querySelectorAll<HTMLElement>(selector),
];
const one = (testid: string) => document.querySelector<HTMLElement>(`[data-testid="${testid}"]`);
const requestRow = (request: string) =>
  document.querySelector<HTMLElement>(`[data-testid="agent-label"][data-request="${request}"]`);
const button = (name: RegExp) =>
  all("button").find((b) => name.test(b.getAttribute("aria-label") ?? b.textContent ?? ""));
const drawerOpen = () => (one("agent-list")?.getClientRects().length ?? 0) > 0;
const closed = () => vi.waitFor(() => expect(one("action-card")).toBeNull(), WAIT);
const shows = (request: string) => vi.waitFor(() => expect(cardText()).toContain(request), WAIT);

/** A key press the app sees as the browser would give it, with what a shortcut must ignore. */
const press = (key: string, more: KeyboardEventInit = {}, at: Element = document.body) => {
  const code = /^[a-z]$/iu.test(key) ? `Key${key.toUpperCase()}` : undefined;
  at.dispatchEvent(
    new KeyboardEvent("keydown", {
      key,
      ...(code === undefined ? {} : { code }),
      bubbles: true,
      cancelable: true,
      ...more,
    }),
  );
};
const settle = () => new Promise((resolve) => setTimeout(resolve, 300));

const viewport = { width: window.innerWidth, height: window.innerHeight };
let view: Awaited<ReturnType<typeof render>> | undefined;

afterEach(async () => {
  await view?.unmount();
  view = undefined;
  document.getElementById("root")?.remove();
  getSettingsStore().set("singleKeys", true);
  getSettingsStore().set("privacyMode", false);
  getSettingsStore().set("strictAttribution", false);
  selectionStore.select(null);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  localStorage.clear();
  sessionStorage.clear();
  drawer.set(false);
  forgetNumbers();
  selectProject(DEFAULT_PROJECT_ID);
  await page.viewport(viewport.width, viewport.height);
});

const DESKTOP = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };

/** The app with three open requests, numbered 1 to 3. */
async function app(size = DESKTOP) {
  const made = askers(2);
  await appOn(made.engine, "p", size);
  await vi.waitFor(() => expect(requestRow(`${made.last}-second`)).not.toBeNull(), WAIT);
  return made;
}

it.each([
  ["at desktop size", DESKTOP],
  ["on a phone", PHONE],
])("opens a request by its number and cycles them with N, %s", async (_name, size) => {
  const { last } = await app(size);
  press("2");
  await shows(`${last}-first`);
  press("3");
  await shows(`${last}-second`);
  press("n");
  await shows("asker-1-first");
  press("n");
  await shows(`${last}-first`);
  // No request has this number.
  press("7");
  await settle();
  expect(cardText()).toContain(`${last}-first`);
});

it("leaves typing, chords and held keys alone", async () => {
  await app();
  press("1", { ctrlKey: true });
  press("1", { metaKey: true });
  press("1", { altKey: true });
  press("N", { shiftKey: true });
  press("1", { repeat: true });
  press("l", { ctrlKey: true });
  const field = document.body.appendChild(document.createElement("input"));
  field.focus();
  press("1", {}, field);
  press("l", {}, field);
  press("h", {}, field);
  press("N", { altKey: true, shiftKey: true, code: "KeyN" }, field);
  await settle();
  field.remove();
  expect(one("action-card")).toBeNull();
  expect(drawerOpen()).toBe(false);
});

it("turns the single keys off with one setting, which is kept, and leaves Alt+Shift+N", async () => {
  const { last } = await app();
  expect(requestRow("asker-1-first")?.getAttribute("aria-keyshortcuts")).toBe("1");
  expect(button(/^Agents/u)?.getAttribute("aria-keyshortcuts")).toBe("L");
  expect(button(/^History$/u)?.getAttribute("aria-keyshortcuts")).toBe("H");
  expect(button(/need you$/u)?.getAttribute("aria-keyshortcuts")).toBe("N Alt+Shift+N");

  button(/^Settings$/u)?.click();
  const keys = () =>
    all("label")
      .find((l) => l.textContent?.includes("Single-key shortcuts"))
      ?.querySelector("input");
  await vi.waitFor(() => expect(keys()).toBeDefined(), WAIT);
  expect(one("settings-keys")?.textContent).toMatch(/1 to 9.*N.*L.*H.*Escape/su);
  keys()?.click();
  expect(getSettingsStore().getSnapshot().singleKeys).toBe(false);
  expect(Object.values({ ...localStorage })).toContain("false");
  press("Escape");
  await vi.waitFor(() => expect(keys()).toBeUndefined(), WAIT);

  for (const key of ["1", "n", "l", "h"]) press(key);
  await settle();
  expect(one("action-card")).toBeNull();
  expect(drawerOpen()).toBe(false);
  await vi.waitFor(
    () => expect(requestRow("asker-1-first")?.getAttribute("aria-keyshortcuts")).toBeNull(),
    WAIT,
  );
  expect(button(/^Agents/u)?.getAttribute("aria-keyshortcuts")).toBeNull();
  press("N", { altKey: true, shiftKey: true });
  await shows("asker-1-first");
  press("N", { altKey: true, shiftKey: true });
  await shows(`${last}-first`);
});

it("never allows or denies by a key, with a request card open and focused", async () => {
  const sent: string[] = [];
  const made = askers(2);
  const fetching = appFetch(made.engine);
  vi.stubEnv("VITE_TV_TEST_HOOKS", "1");
  await appOn(made.engine, "p", DESKTOP);
  vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method !== undefined && init.method !== "GET") sent.push(String(input));
    return fetching(input, init);
  });
  await vi.waitFor(() => expect(requestRow(`${made.last}-second`)).not.toBeNull(), WAIT);
  press("1");
  await shows("asker-1-first");
  await vi.waitFor(() => expect(button(/^Allow/u)).toBeDefined(), WAIT);
  // Opening by key does not put the keyboard on an answer.
  expect(document.activeElement?.textContent ?? "").not.toMatch(/^(Allow|Deny)/u);
  const card = one("action-card") as HTMLElement;
  const targets = [card, button(/^Allow/u), button(/^Deny/u)] as HTMLElement[];
  for (const target of targets) {
    target.focus();
    for (const key of "abcdefghijklmnopqrstuvwxyz0123456789[]") {
      press(key, {}, target);
    }
  }
  await settle();
  expect(sent.filter((url) => url.includes("/v1/requests/"))).toEqual([]);
});

it("opens the whole list with L, each person with project, line and offer, and gives focus back", async () => {
  await app();
  const opener = requestRow("asker-1-first") as HTMLElement;
  opener.focus();
  press("l", {}, opener);
  await vi.waitFor(() => expect(drawerOpen()).toBe(true), WAIT);
  const list = one("agent-list") as HTMLElement;
  await vi.waitFor(() => expect(list.contains(document.activeElement)).toBe(true), WAIT);
  const rows = all('[role="row"]', list);
  expect(rows).toHaveLength(2);
  for (const row of rows) {
    expect(row.textContent).toContain("Project p");
    expect(row.textContent).toContain("Review here");
  }
  await userEvent.keyboard("{Escape}");
  await vi.waitFor(() => expect(drawerOpen()).toBe(false), WAIT);
  expect(document.activeElement).toBe(opener);

  press("l");
  await vi.waitFor(() => expect(drawerOpen()).toBe(true), WAIT);
  button(/^Close the agent list$/u)?.focus();
  button(/^Close the agent list$/u)?.click();
  await vi.waitFor(() => expect(drawerOpen()).toBe(false), WAIT);
  expect(document.activeElement).not.toBe(document.body);
});

it("closes what is on top first, and gives focus back to what opened it, never the page", async () => {
  const { last } = await app();
  const card = requestRow(`${last}-second`) as HTMLElement;
  card.focus();
  card.click();
  await shows(`${last}-second`);
  press("l");
  await vi.waitFor(() => expect(drawerOpen()).toBe(true), WAIT);
  await userEvent.keyboard("{Escape}");
  await vi.waitFor(() => expect(drawerOpen()).toBe(false), WAIT);
  expect(one("action-card")).not.toBeNull();
  await userEvent.keyboard("{Escape}");
  await closed();
  await vi.waitFor(() => expect(document.activeElement).toBe(requestRow(`${last}-second`)), WAIT);

  // Opened by its number with nothing focused: its card is the nearest thing to it.
  (document.activeElement as HTMLElement).blur();
  press("1");
  await shows("asker-1-first");
  await userEvent.keyboard("{Escape}");
  await closed();
  await vi.waitFor(() => expect(document.activeElement).toBe(requestRow("asker-1-first")), WAIT);
});

const settingsOpen = () => document.querySelector("#settings-panel-body") !== null;
const toggle = () => document.querySelector<HTMLElement>("[data-settings-toggle]");
const escaping = () => userEvent.keyboard("{Escape}");

it("closes one of Settings and the list when the other opens, so Escape takes what is on top", async () => {
  await appOn(askers(2).engine, "p", { width: 480, height: 360 });
  await vi.waitFor(() => expect(button(/^Agents/u)).toBeDefined(), WAIT);
  button(/^Agents/u)?.click();
  await vi.waitFor(() => expect(drawerOpen()).toBe(true), WAIT);
  toggle()?.click();
  await vi.waitFor(() => expect(settingsOpen()).toBe(true), WAIT);
  await vi.waitFor(() => expect(drawerOpen()).toBe(false), WAIT);
  await escaping();
  await vi.waitFor(() => expect(settingsOpen()).toBe(false), WAIT);
  await vi.waitFor(() => expect(document.activeElement).toBe(toggle()), WAIT);

  toggle()?.click();
  await vi.waitFor(() => expect(settingsOpen()).toBe(true), WAIT);
  press("l");
  await vi.waitFor(() => expect(drawerOpen()).toBe(true), WAIT);
  await vi.waitFor(() => expect(settingsOpen()).toBe(false), WAIT);
});

it("gives the keyboard back to Settings when Escape closes it over a waiting card", async () => {
  await app();
  press("1");
  await shows("asker-1-first");
  toggle()?.click();
  await vi.waitFor(() => expect(settingsOpen()).toBe(true), WAIT);
  await closed();
  await escaping();
  await vi.waitFor(() => expect(settingsOpen()).toBe(false), WAIT);
  await shows("asker-1-first");
  await settle();
  expect(document.activeElement).toBe(toggle());
});

it("closes Settings and shows the oldest request when the header's count is clicked", async () => {
  const { engine } = await app();
  toggle()?.click();
  await vi.waitFor(() => expect(settingsOpen()).toBe(true), WAIT);
  // A request that only arrives leaves Settings where it is.
  const emit = eventLog("p");
  engine.publish({
    ...emit(
      "request.opened",
      { requestId: "asker-1-later", kind: "permission", toolName: "Bash" },
      { agentId: "asker-1", sessionId: "session-asker-1", sourceId: BRIDGE_SOURCE_ID, at: 20 },
    ),
    ingestSequence: engine.log("p").length + 1,
    sourceEventId: "later",
  });
  await vi.waitFor(() => expect(requestRow("asker-1-later")).not.toBeNull(), WAIT);
  await settle();
  expect(settingsOpen()).toBe(true);
  button(/^2 need you$/u)?.click();
  await shows("asker-1-first");
  await vi.waitFor(() => expect(settingsOpen()).toBe(false), WAIT);
});

it("closes a request's sheet before the drawer under it on a phone, and goes back to the row", async () => {
  await app(PHONE);
  await vi.waitFor(() => expect(button(/^Agents/u)).toBeDefined(), WAIT);
  button(/^Agents/u)?.click();
  await vi.waitFor(() => expect(drawerOpen()).toBe(true), WAIT);
  const row = () =>
    document.querySelector<HTMLElement>('[data-testid="agent-list"] [data-agent-id="asker-1"]');
  await vi.waitFor(() => expect(row()?.textContent).toContain("Review here"), WAIT);
  await userEvent.click(row() as HTMLElement);
  await shows("asker-1-first");
  expect(drawerOpen()).toBe(true);
  await escaping();
  await closed();
  expect(drawerOpen()).toBe(true);
  await vi.waitFor(() => expect(document.activeElement).toBe(row()), WAIT);
  await escaping();
  await vi.waitFor(() => expect(drawerOpen()).toBe(false), WAIT);
});

it("goes back to the request that was open last, not to the row pressed before it", async () => {
  const { last } = await app(PHONE);
  await userEvent.click(requestRow("asker-1-first") as HTMLElement);
  await shows("asker-1-first");
  press("n");
  await shows(`${last}-first`);
  // The same person's other request, so the selected person stays the same.
  press("n");
  await shows(`${last}-second`);
  await userEvent.click(button(/^Close$/u) as HTMLElement);
  await closed();
  await vi.waitFor(() => expect(document.activeElement).toBe(requestRow(`${last}-second`)), QUICK);
});

it.each(["Close", "Escape"])(
  "goes back to the other request of the same person when a key opened it: %s",
  async (way) => {
    const { last } = await app(PHONE);
    await userEvent.click(requestRow(`${last}-first`) as HTMLElement);
    await shows(`${last}-first`);
    press("n");
    await shows(`${last}-second`);
    // With Escape the keyboard is still on the row pressed first.
    if (way === "Escape") await escaping();
    else await userEvent.click(button(/^Close$/u) as HTMLElement);
    await closed();
    const wanted = requestRow(`${last}-second`);
    await vi.waitFor(() => expect(document.activeElement).toBe(wanted), QUICK);
  },
);

it("goes back to the counted button when the request a key opened stands behind it", async () => {
  const { engine, last } = askers(2);
  await appOn(engine, "p", { width: 480, height: 360 });
  await vi.waitFor(() => expect(requestRow(`${last}-first`)).not.toBeNull(), WAIT);
  await userEvent.click(requestRow(`${last}-first`) as HTMLElement);
  await shows(`${last}-first`);
  press("n");
  await shows(`${last}-second`);
  await userEvent.click(button(/^Close$/u) as HTMLElement);
  await closed();
  const more = () => button(/^1 more request$/u);
  await vi.waitFor(() => expect(document.activeElement).toBe(more()), QUICK);
});

/** The app as it is served: one project's city, and the feed that names every project's requests. */
async function served(engine: FakeCityEngine, feed: readonly object[]) {
  const fetching = appFetch(engine);
  vi.stubEnv("VITE_TV_TEST_HOOKS", "");
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), location.origin);
    if (url.pathname !== "/v1/attention/events" || url.searchParams.has("view")) {
      return fetching(input, init);
    }
    const first = sse("snapshot", { projects: feed, computedAt: new Date().toISOString() });
    return new Response(
      new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(first));
          init?.signal?.addEventListener("abort", () => {
            controller.error(new DOMException("aborted", "AbortError"));
          });
        },
      }),
    );
  });
  localStorage.setItem("taskville.project", "p");
  selectProject("p");
  await page.viewport(DESKTOP.width, DESKTOP.height);
  await mount();
}

it("cycles N through every project's open requests in the view of one project", async () => {
  const made = askers(2);
  // Another project repeats an agent's ID and its request's.
  const emit = eventLog("q");
  const ids = { agentId: "asker-1", sessionId: "session-asker-1" };
  made.engine.add("q", [
    register(emit, "asker-1"),
    emit("session.started", {}, ids),
    emit(
      "request.opened",
      {
        requestId: "asker-1-first",
        kind: "permission",
        toolName: "Bash",
        inputPreview: JSON.stringify({ command: "echo q" }),
      },
      { ...ids, sourceId: BRIDGE_SOURCE_ID, at: 9 },
    ),
  ]);
  const record = (agentId: string, requestId: string, seconds: number) => ({
    agentId,
    level: "needs_you",
    reason: "permission",
    requestId,
    // On the event log's own clock: the news gives a request the time it was opened.
    since: new Date(Date.UTC(2026, 9, 30, 10, 0, seconds)).toISOString(),
  });
  const feed = [
    {
      projectId: "p",
      name: "Project p",
      attention: [
        record("asker-1", "asker-1-first", 1),
        record("asker-2", "asker-2-first", 2),
        record("asker-2", "asker-2-second", 3),
      ],
    },
    { projectId: "q", name: "Project q", attention: [record("asker-1", "asker-1-first", 9)] },
  ];
  await served(made.engine, feed);
  await vi.waitFor(() => expect(requestRow("asker-2-second")).not.toBeNull(), WAIT);
  const at = async (project: string, request: string) => {
    press("n");
    await vi.waitFor(() => {
      expect(projectSelection.getState().projectId).toBe(project);
      expect(cardText()).toContain(request);
    }, WAIT);
    // The other project's cards are drawn before the next press.
    await settle();
  };
  await at("p", "asker-1-first");
  await at("p", "asker-2-first");
  await at("p", "asker-2-second");
  await at("q", "asker-1-first");
  await at("p", "asker-1-first");
});

/**
 * Three projects, each with one request, all of them made at the same moment: `opened` and `told`
 * give the second a project's own record has, and the second the news gives.
 */
function tied(
  guessed: readonly string[] = [],
  opened: Record<string, number> = {},
  told: Record<string, number> = {},
) {
  const engine = new FakeCityEngine();
  const feed = ["p", "q", "r"].map((project) => {
    const emit = eventLog(project);
    const ids = { agentId: `${project}-asker`, sessionId: `${project}-session` };
    engine.add(project, [
      register(emit, ids.agentId),
      emit("session.started", {}, ids),
      emit(
        "request.opened",
        {
          requestId: `${project}-request`,
          kind: "permission",
          toolName: "Bash",
          inputPreview: JSON.stringify({ command: `echo ${project}` }),
        },
        { ...ids, sourceId: BRIDGE_SOURCE_ID, at: opened[project] ?? 9 },
      ),
    ]);
    return {
      projectId: project,
      name: `Project ${project}`,
      attention: [
        {
          agentId: ids.agentId,
          level: "needs_you",
          reason: "permission",
          requestId: `${project}-request`,
          since: new Date(Date.UTC(2026, 9, 30, 10, 0, told[project] ?? 9)).toISOString(),
          heuristic: guessed.includes(project),
        },
      ],
    };
  });
  return { engine, feed };
}

/** The projects N goes to, one after the other. */
async function visits(times: number) {
  const seen: string[] = [];
  for (let i = 0; i < times; i++) {
    press("n");
    await settle();
    await vi.waitFor(() => {
      const { projectId } = projectSelection.getState();
      expect(selectionStore.getRequest()).toBe(`${projectId}-request`);
      expect(requestRow(`${projectId}-request`)).not.toBeNull();
    }, WAIT);
    seen.push(projectSelection.getState().projectId);
  }
  return seen;
}

it("reaches every one of several requests made at the same moment with N", async () => {
  const { engine, feed } = tied();
  await served(engine, feed);
  await vi.waitFor(() => expect(requestRow("p-request")).not.toBeNull(), WAIT);
  expect(await visits(4)).toEqual(["p", "q", "r", "p"]);
});

it("keeps one order with N where a project's own time for its request is not the news' time", async () => {
  const { engine, feed } = tied([], { p: 8, q: 8, r: 10 }, { p: 9, q: 8, r: 10 });
  await served(engine, feed);
  await vi.waitFor(() => expect(requestRow("p-request")).not.toBeNull(), WAIT);
  expect(await visits(4)).toEqual(["q", "p", "r", "q"]);
});

it("passes over a guessed request elsewhere while strict attribution is on", async () => {
  const { engine, feed } = tied(["q"]);
  getSettingsStore().set("strictAttribution", true);
  await served(engine, feed);
  await vi.waitFor(() => expect(requestRow("p-request")).not.toBeNull(), WAIT);
  expect(await visits(3)).toEqual(["p", "r", "p"]);
  getSettingsStore().set("strictAttribution", false);
  expect(await visits(2)).toEqual(["q", "r"]);
});

it.each([
  "in the live city",
  "in History",
  "and back to its row when closed",
  "in History, and back to its row when closed",
])("goes on with N after the notice on the card became the bridge's request, %s", async (where) => {
  const emit = eventLog("p");
  const asks = (agentId: string, requestId: string, at: number, sourceId?: string) =>
    emit(
      "request.opened",
      {
        requestId,
        kind: "permission",
        toolName: "Bash",
        inputPreview: JSON.stringify({ command: `echo ${agentId}` }),
      },
      {
        agentId,
        sessionId: `session-${agentId}`,
        at,
        ...(sourceId === undefined ? {} : { sourceId }),
      },
    );
  const engine = new FakeCityEngine();
  engine.add("p", [
    ...["asker-1", "asker-2"].flatMap((agentId) => [
      register(emit, agentId),
      emit("session.started", {}, { agentId, sessionId: `session-${agentId}` }),
    ]),
    asks("asker-1", "asker-1-notice", 1),
    asks("asker-2", "asker-2-first", 2, BRIDGE_SOURCE_ID),
  ]);
  await appOn(engine, "p", DESKTOP);
  await vi.waitFor(() => expect(requestRow("asker-2-first")).not.toBeNull(), WAIT);
  if (where.startsWith("in History")) {
    press("h");
    await vi.waitFor(() => expect(button(/^Return live$/u)).toBeDefined(), WAIT);
    await vi.waitFor(() => expect(requestRow("asker-1-notice")).not.toBeNull(), WAIT);
  }
  press("1");
  await shows("asker-1");
  expect(selectionStore.getRequest()).toBe("asker-1-notice");
  engine.publish(asks("asker-1", "asker-1-first", 3, BRIDGE_SOURCE_ID));
  // The recording stays at its moment, where the bridge's request is not known.
  if (where.startsWith("in History")) await settle();
  else await vi.waitFor(() => expect(requestRow("asker-1-first")).not.toBeNull(), WAIT);
  if (where.endsWith("closed")) {
    await escaping();
    await closed();
    const now = requestRow(where.startsWith("in History") ? "asker-1-notice" : "asker-1-first");
    expect(now).not.toBeNull();
    await vi.waitFor(() => expect(document.activeElement).toBe(now), QUICK);
    return;
  }
  press("n");
  await shows("asker-2-first");
});

it("goes back to the request N left History for, which was replaced while it was open", async () => {
  const emit = eventLog("p");
  const asks = (requestId: string, at: number, sourceId?: string) =>
    emit(
      "request.opened",
      { requestId, kind: "permission", toolName: "Bash" },
      { agentId: "asker-1", sessionId: "s", at, ...(sourceId === undefined ? {} : { sourceId }) },
    );
  const engine = new FakeCityEngine();
  engine.add("p", [
    register(emit, "asker-1"),
    emit("session.started", {}, { agentId: "asker-1", sessionId: "s" }),
  ]);
  await appOn(engine, "p", DESKTOP);
  await vi.waitFor(() => expect(one("agent-label")).not.toBeNull(), WAIT);
  press("h");
  await vi.waitFor(() => expect(button(/^Return live$/u)).toBeDefined(), WAIT);
  // Asked after the recorded moment, so only the live city knows it.
  engine.publish(asks("asker-1-notice", 5));
  await vi.waitFor(() => {
    press("n");
    expect(selectionStore.getRequest()).toBe("asker-1-notice");
  }, WAIT);
  await vi.waitFor(() => expect(requestRow("asker-1-notice")).not.toBeNull(), WAIT);
  await vi.waitFor(() => expect(one("action-card")).not.toBeNull(), WAIT);
  engine.publish(asks("asker-1-first", 6, BRIDGE_SOURCE_ID));
  await vi.waitFor(() => expect(requestRow("asker-1-first")).not.toBeNull(), WAIT);
  await userEvent.click(button(/^Close$/u) as HTMLElement);
  await closed();
  const now = requestRow("asker-1-first");
  await vi.waitFor(() => expect(document.activeElement).toBe(now), QUICK);
});

it("goes back to the replaced request of its own project, where another has the same ID", async () => {
  const { engine } = askers(1);
  const emit = eventLog("q");
  const asks = (requestId: string, at: number, sourceId?: string) =>
    emit(
      "request.opened",
      { requestId, kind: "permission", toolName: "Bash" },
      { agentId: "other", sessionId: "s", at, ...(sourceId === undefined ? {} : { sourceId }) },
    );
  engine.add("q", [
    register(emit, "other"),
    emit("session.started", {}, { agentId: "other", sessionId: "s" }),
    asks("other-notice", 5),
  ]);
  await appOn(engine, "p", PHONE);
  await vi.waitFor(() => expect(requestRow("other-notice")).not.toBeNull(), WAIT);
  await userEvent.click(requestRow("other-notice") as HTMLElement);
  await vi.waitFor(() => expect(one("action-card")).not.toBeNull(), WAIT);
  // The hold that takes the notice's place has the ID of a request of the first project.
  engine.publish(asks("asker-1-first", 6, BRIDGE_SOURCE_ID));
  await vi.waitFor(() => expect(requestRow("other-notice")).toBeNull(), WAIT);
  await userEvent.click(button(/^Close$/u) as HTMLElement);
  await closed();
  const own = () => document.querySelector('[data-testid="agent-label"][data-project="q"]');
  await vi.waitFor(() => expect(document.activeElement).toBe(own()), QUICK);
});

it("opens from a row exactly the request whose offer the row shows", async () => {
  const { last } = await app();
  press("3");
  await shows(`${last}-second`);
  press("l");
  await vi.waitFor(() => expect(drawerOpen()).toBe(true), WAIT);
  const row = () => document.querySelector<HTMLElement>(`[role="row"][data-agent-id="${last}"]`);
  // The row of the selected person, pressed again.
  row()?.click();
  await shows(`${last}-first`);
  expect(selectionStore.getRequest()).toBe(`${last}-first`);
});

/** Makes a moment of History of the app at its latest, by the key. */
async function inHistory() {
  press("h");
  await vi.waitFor(() => expect(button(/^Return live$/u)).toBeDefined(), WAIT);
  await vi.waitFor(() => expect(requestRow("asker-1-first")).not.toBeNull(), WAIT);
}

it("opens the read-only record by its number in History, and no key there offers an answer", async () => {
  const asked: string[] = [];
  const { last, engine } = await app();
  const fetching = appFetch(engine);
  vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
    asked.push(String(input));
    return fetching(input, init);
  });
  await inHistory();
  const answers = () => all("button").filter((b) => /^(Allow|Deny)/u.test(b.textContent ?? ""));
  const stillRecorded = () => {
    expect(button(/^Return live$/u), "still in History").toBeDefined();
    expect(answers()).toEqual([]);
  };
  press("3");
  await vi.waitFor(() => expect(one("action-card")?.dataset.readonly).toBe("true"), WAIT);
  expect(selectionStore.getRequest()).toBe(`${last}-second`);
  await settle();
  stillRecorded();
  for (const key of [..."123456789abcdefghijklmopqrstuvwxyz[]", "Enter", " ", "Escape"]) {
    press(key);
    await new Promise((done) => setTimeout(done, 30));
    stillRecorded();
  }
  await settle();
  stillRecorded();
  expect(asked.filter((url) => url.includes("/input"))).toEqual([]);
  // The bridge still holds it: N leaves History and looks it up as it is now.
  press("n");
  await shows("asker-1-first");
  await vi.waitFor(() => expect(button(/^Allow/u)).toBeDefined(), WAIT);
  expect(button(/^Return live$/u)).toBeUndefined();
});

it("leaves History by Escape when the selected person is not in the shown moment", async () => {
  const original = HTMLCanvasElement.prototype.getContext;
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (
    this: HTMLCanvasElement,
    id: string,
    ...rest: unknown[]
  ) {
    return id === "webgl2"
      ? null
      : (original as never as (...a: unknown[]) => never).call(this, id, ...rest);
  } as typeof original);
  await app(PHONE);
  await inHistory();
  selectionStore.select("somebody-later");
  await settle();
  await escaping();
  await vi.waitFor(() => expect(button(/^Return live$/u)).toBeUndefined(), WAIT);
});

it("puts the keyboard on the same request after it was opened by key, or else on Agents", async () => {
  const { engine, last } = await app();
  press("3");
  await shows(`${last}-second`);
  await escaping();
  await closed();
  await vi.waitFor(() => expect(document.activeElement).toBe(requestRow(`${last}-second`)), WAIT);

  (document.activeElement as HTMLElement).blur();
  press("3");
  await shows(`${last}-second`);
  const emit = eventLog("p");
  engine.publish({
    ...emit(
      "request.resolved",
      { requestId: `${last}-second`, resolution: "answered_elsewhere" },
      { agentId: last, sourceId: BRIDGE_SOURCE_ID, at: 20 },
    ),
    ingestSequence: engine.log("p").length + 1,
    sourceEventId: "gone",
  });
  await vi.waitFor(() => expect(requestRow(`${last}-second`)).toBeNull(), WAIT);
  (document.activeElement as HTMLElement | null)?.blur();
  selectionStore.select(null);
  // The same person still asks something else: that is another request, so it is not taken.
  await vi.waitFor(() => expect(document.activeElement).toBe(button(/^Agents/u)), WAIT);
});

const picker = () => document.querySelector<HTMLSelectElement>('select[aria-label="Project"]');
const brand = () => all('[data-slot="header"] span').find((e) => e.textContent === "Taskville");
const seen = (element: Element | null | undefined) => (element?.getClientRects().length ?? 0) > 0;

it.each([
  ["a phone", PHONE],
  ["a short window", { width: 480, height: 360 }],
])(
  "says Taskville, and names a project only for a recording, where all are shown, %s",
  async (_name, size) => {
    const made = askers(2);
    made.engine.add("q", [register(eventLog("q"), "other")]);
    localStorage.setItem("taskville.project", "q");
    await appOn(made.engine, "p", size);
    await vi.waitFor(() => expect(button(/need you$/u)).toBeDefined(), WAIT);
    // The remembered project is still the one chosen.
    await vi.waitFor(() => expect(projectSelection.getState().projectId).toBe("q"), WAIT);
    await settle();
    expect(seen(picker())).toBe(false);
    expect(seen(brand())).toBe(true);
    press("h");
    await vi.waitFor(() => expect(seen(picker())).toBe(true), WAIT);
  },
);
