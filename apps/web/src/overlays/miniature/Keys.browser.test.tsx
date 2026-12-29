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
import { clickRow } from "../../../test/clickRow.ts";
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
import { stopWriting } from "../header/keys.ts";
import { getSettingsStore } from "../settings/store.ts";
import { work } from "./layout.ts";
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
  usePairing: () => ({
    state: { status: "paired", secret: SECRET },
    retry: () => {},
    end: () => {},
  }),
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

/**
 * `count` agents, the last of them with two requests, the second the newest of all. `guessed` names
 * the request of which the source only guessed the agent.
 */
function askers(count: number, guessed?: string) {
  const emit = eventLog("p");
  const asks = (agentId: string, requestId: string, seconds: number) =>
    emit(
      "request.opened",
      {
        requestId,
        kind: "permission",
        toolName: "Bash",
        inputPreview: JSON.stringify({ command: `echo ${requestId}` }),
        ...(requestId === guessed ? { heuristic: true } : {}),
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
  const closes = (requestId: string) =>
    engine.publish(
      emit(
        "request.resolved",
        { requestId, resolution: "answered_elsewhere" },
        { agentId: last, sessionId: `session-${last}`, sourceId: BRIDGE_SOURCE_ID },
      ),
    );
  /** The first request of the last agent closes, and they ask once more. */
  const next = () => {
    closes(`${last}-first`);
    engine.publish(asks(last, `${last}-third`, count + 2));
  };
  return { engine, last, next, closes };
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
  stopWriting();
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

// M11.59: one agent with several requests is several decisions, everywhere the need is counted.
it("counts every open request, on the robot too, and marks only the opened card", async () => {
  const { last } = await app();
  await vi.waitFor(() => expect(document.title).toContain("(3)"), WAIT);
  expect(button(/^3 need you$/u)).toBeDefined();
  const marks = () => all('[data-testid="need-mark"]').map((mark) => mark.textContent);
  await vi.waitFor(() => expect(marks().sort()).toEqual(["1", "2×2"]), WAIT);
  const lit = () =>
    all('[data-testid="agent-label"][data-lit]').map((card) => card.dataset.request);
  press("3");
  await shows(`${last}-second`);
  await vi.waitFor(() => expect(lit()).toEqual([`${last}-second`]), QUICK);
  press("2");
  await shows(`${last}-first`);
  await vi.waitFor(() => expect(lit()).toEqual([`${last}-first`]), QUICK);
});

// The panel opens the longest wait, and a new request can have taken a lower number than that one's.
it("marks the card of the request that the panel shows, where only the agent was chosen", async () => {
  const { last, next } = await app();
  next();
  await vi.waitFor(() => expect(requestRow(`${last}-third`)).not.toBeNull(), WAIT);
  const number = (id: string) => Number(requestRow(id)?.getAttribute("aria-keyshortcuts"));
  expect(number(`${last}-third`)).toBeLessThan(number(`${last}-second`));
  selectionStore.select(last);
  await shows(`${last}-second`);
  await vi.waitFor(
    () =>
      expect(
        all('[data-testid="agent-label"][data-lit]').map((card) => card.dataset.request),
      ).toEqual([`${last}-second`]),
    QUICK,
  );
});

it("marks the card the panel turns to when strict attribution sets the chosen request aside", async () => {
  await appOn(askers(1, "asker-1-first").engine, "p", DESKTOP);
  await vi.waitFor(() => expect(requestRow("asker-1-first")).not.toBeNull(), WAIT);
  selectionStore.select("asker-1", "asker-1-first");
  await shows("asker-1-first");
  getSettingsStore().set("strictAttribution", true);
  await shows("asker-1-second");
  await vi.waitFor(
    () =>
      expect(
        all('[data-testid="agent-label"][data-lit]').map((card) => card.dataset.request),
      ).toEqual(["asker-1-second"]),
    QUICK,
  );
});

// History's panel shows the latest opening, where the live one shows the longest wait.
it("marks the card of the request that History's panel shows, where only the agent was chosen", async () => {
  const { last } = await app();
  await inHistory();
  selectionStore.select(last);
  await shows(`${last}-second`);
  await vi.waitFor(
    () =>
      expect(
        all('[data-testid="agent-label"][data-lit]').map((card) => card.dataset.request),
      ).toEqual([`${last}-second`]),
    QUICK,
  );
});

it("stays with a request while a note is written on it, also when another was chosen by name", async () => {
  const { engine, last, next, closes } = askers(2, "asker-2-first");
  getSettingsStore().set("strictAttribution", true);
  await appOn(engine, "p", DESKTOP);
  await vi.waitFor(() => expect(requestRow(`${last}-second`)).not.toBeNull(), WAIT);
  // Set aside as a guess: the panel turns to the one that is held.
  selectionStore.select(last, `${last}-first`);
  await shows(`${last}-second`);
  const note = page.getByRole("textbox", { name: /note/i });
  await note.fill("Not on a Friday");
  next();
  await vi.waitFor(() => expect(requestRow(`${last}-third`)).not.toBeNull(), WAIT);
  closes(`${last}-second`);
  await vi.waitFor(() => expect(requestRow(`${last}-second`)).toBeNull(), WAIT);
  await settle();
  expect(cardText()).toContain("Your note was not sent");
  await expect.element(note).toHaveValue("Not on a Friday");
});

// #704: with many more than the view can hold, placing the cards stopped the page for seconds.
it("answers a key with fifty agents who ask, and no look at the places goes on long", async () => {
  await appOn(askers(50).engine, "p", DESKTOP);
  await vi.waitFor(() => expect(requestRow("asker-1-first")).not.toBeNull(), WAIT);
  press("2");
  await shows("asker-2-first");
  // Counted in places looked at, which is the same on every computer: some 50 ms of work.
  expect(work.places).toBeGreaterThan(0);
  expect(work.places).toBeLessThan(500_000);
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
  expect(button(/^\d+ needs? you$/u)?.getAttribute("aria-keyshortcuts")).toBe("N Alt+Shift+N");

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
  // Three were open and one more has come: each is a decision (M11.59).
  button(/^4 need you$/u)?.click();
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
  await clickRow(row);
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
  await clickRow(() => requestRow("asker-1-first"));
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
    await clickRow(() => requestRow(`${last}-first`));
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
  await clickRow(() => requestRow(`${last}-first`));
  await shows(`${last}-first`);
  press("n");
  await shows(`${last}-second`);
  await userEvent.click(button(/^Close$/u) as HTMLElement);
  await closed();
  const more = () => button(/^1 more request$/u);
  await vi.waitFor(() => expect(document.activeElement).toBe(more()), QUICK);
});

it("cycles N through every project's open requests, whichever is read", async () => {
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
  await appOn(made.engine, "p", DESKTOP);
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
 * Three projects, each with one request: `opened` gives a request's second, and `guessed` names
 * the projects whose agent the source only guessed.
 */
function tied(guessed: readonly string[] = [], opened: Record<string, number> = {}) {
  const engine = new FakeCityEngine();
  for (const project of ["p", "q", "r"]) {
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
          ...(guessed.includes(project) ? { heuristic: true } : {}),
        },
        { ...ids, sourceId: BRIDGE_SOURCE_ID, at: opened[project] ?? 9 },
      ),
    ]);
  }
  return engine;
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
  await appOn(tied(), "p", DESKTOP);
  await vi.waitFor(() => expect(requestRow("p-request")).not.toBeNull(), WAIT);
  expect(await visits(4)).toEqual(["p", "q", "r", "p"]);
});

it("goes through every project's requests oldest first with N", async () => {
  await appOn(tied([], { p: 9, q: 8, r: 10 }), "p", DESKTOP);
  await vi.waitFor(() => expect(requestRow("p-request")).not.toBeNull(), WAIT);
  expect(await visits(4)).toEqual(["q", "p", "r", "q"]);
});

it("passes over a guessed request elsewhere while strict attribution is on", async () => {
  getSettingsStore().set("strictAttribution", true);
  await appOn(tied(["q"]), "p", DESKTOP);
  await vi.waitFor(() => expect(requestRow("p-request")).not.toBeNull(), WAIT);
  expect(await visits(3)).toEqual(["p", "r", "p"]);
  getSettingsStore().set("strictAttribution", false);
  await vi.waitFor(() => expect(requestRow("q-request")).not.toBeNull(), WAIT);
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
    await vi.waitFor(() => expect(button(/^Back to live/u)).toBeDefined(), WAIT);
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
  await vi.waitFor(() => expect(button(/^Back to live/u)).toBeDefined(), WAIT);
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
  await clickRow(() => requestRow("other-notice"));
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
  await vi.waitFor(() => expect(button(/^Back to live/u)).toBeDefined(), WAIT);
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
    expect(button(/^Back to live/u), "still in History").toBeDefined();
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
  expect(button(/^Back to live/u)).toBeUndefined();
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
  await vi.waitFor(() => expect(button(/^Back to live/u)).toBeUndefined(), WAIT);
});

it("puts the keyboard on the same request after it was opened by key, or else in the header", async () => {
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
  // The way to whoever still waits is the header's count (M11.36).
  await vi.waitFor(() => expect(document.activeElement).toBe(button(/^\d+ needs? you$/u)), WAIT);

  // With nobody waiting there is no count, and Agents is the nearest thing.
  press("1");
  await shows("asker-1-first");
  for (const [i, [agentId, requestId]] of [
    ["asker-1", "asker-1-first"],
    [last, `${last}-first`],
  ].entries()) {
    engine.publish({
      ...emit(
        "request.resolved",
        { requestId, resolution: "answered_elsewhere" },
        { agentId, sourceId: BRIDGE_SOURCE_ID, at: 21 + i },
      ),
      ingestSequence: engine.log("p").length + 1,
      sourceEventId: `gone-${i}`,
    });
  }
  await vi.waitFor(() => expect(button(/^\d+ needs? you$/u)).toBeUndefined(), WAIT);
  (document.activeElement as HTMLElement | null)?.blur();
  selectionStore.select(null);
  await vi.waitFor(() => expect(document.activeElement).toBe(button(/^Agents/u)), WAIT);
});

it("goes to the header's count when the one whose card was pressed has gone", async () => {
  const { engine } = askers(2);
  const emit = eventLog("p");
  const idle = { agentId: "idle-1", sessionId: "session-idle-1" };
  const next = (event: ReturnType<typeof emit>, id: string) => ({
    ...event,
    ingestSequence: engine.log("p").length + 1,
    sourceEventId: id,
  });
  engine.publish(next(register(emit, "idle-1"), "idle-registered"));
  engine.publish(next(emit("session.started", {}, idle), "idle-started"));
  await appOn(engine, "p", DESKTOP);
  const card = () =>
    document.querySelector<HTMLElement>('[data-testid="agent-label"][data-agent-id="idle-1"]');
  await vi.waitFor(() => expect(card()).not.toBeNull(), WAIT);
  await clickRow(card);
  await vi.waitFor(() => expect(one("agent-panel")).not.toBeNull(), WAIT);
  engine.publish(next(emit("session.ended", {}, { ...idle, at: 20 }), "idle-ended"));
  await vi.waitFor(() => expect(card()).toBeNull(), WAIT);
  (document.activeElement as HTMLElement | null)?.blur();
  selectionStore.select(null);
  await vi.waitFor(() => expect(document.activeElement).toBe(button(/^\d+ needs? you$/u)), WAIT);
});

const picker = () => document.querySelector<HTMLSelectElement>('select[aria-label="Project"]');
const brand = () => all('[data-slot="header"] span').find((e) => e.textContent === "Taskville");
const seen = (element: Element | null | undefined) => (element?.getClientRects().length ?? 0) > 0;

it.each([
  ["a phone", PHONE],
  ["a short window", { width: 480, height: 360 }],
])(
  "lists the projects with none chosen until asked, live and in a recording, %s",
  async (_name, size) => {
    const made = askers(2);
    made.engine.add("q", [register(eventLog("q"), "other")]);
    localStorage.setItem("taskville.project", "q");
    await appOn(made.engine, "p", size);
    await vi.waitFor(() => expect(button(/^\d+ needs? you$/u)).toBeDefined(), WAIT);
    // The remembered project is the one read; no filter is on.
    await vi.waitFor(() => expect(projectSelection.getState().projectId).toBe("q"), WAIT);
    await vi.waitFor(() => expect(picker()?.options).toHaveLength(3), WAIT);
    expect(seen(picker())).toBe(true);
    expect(picker()?.value).toBe("");
    // The mark stays; under 440 px the name beside it gives way to the list.
    expect(seen(brand())).toBe(size.width >= 440);
    press("h");
    await vi.waitFor(() => expect(seen(picker())).toBe(true), WAIT);
  },
);

// M11.36: opened by key, the keyboard goes to what was opened, and never to an answer.

const heading = () => one("action-card")?.querySelector<HTMLElement>("h2") ?? null;
const onHeading = () => vi.waitFor(() => expect(document.activeElement).toBe(heading()), QUICK);
const enterOn = async (element: HTMLElement | null | undefined, key = "{Enter}") => {
  expect(element).toBeTruthy();
  element?.focus();
  await userEvent.keyboard(key);
};

/** The app, and what it sends the engine from here on: nothing, unless somebody answers. */
async function watched(size = DESKTOP) {
  const made = await app(size);
  const sent: string[] = [];
  const fetching = appFetch(made.engine);
  vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method !== undefined && init.method !== "GET") sent.push(String(input));
    return fetching(input, init);
  });
  return { ...made, sent };
}

it.each([
  ["Enter on its card", DESKTOP, () => enterOn(requestRow("asker-1-first"))],
  ["Space on its card", DESKTOP, () => enterOn(requestRow("asker-1-first"), " ")],
  ["its number", DESKTOP, async () => press("1")],
  ["N", DESKTOP, async () => press("n")],
  ["Enter on the header's count", DESKTOP, () => enterOn(button(/^\d+ needs? you$/u))],
  [
    "Enter on its row in the list",
    DESKTOP,
    async () => {
      press("l");
      const row = () =>
        document.querySelector<HTMLElement>('[data-testid="agent-list"] [data-agent-id="asker-1"]');
      await vi.waitFor(() => expect(row()?.textContent).toContain("Review here"), WAIT);
      await enterOn(row());
    },
  ],
  ["Enter on its row on a phone", PHONE, () => enterOn(requestRow("asker-1-first"))],
  ["its number on a phone", PHONE, async () => press("1")],
])("puts the keyboard on the card's heading, opened by %s", async (_name, size, open) => {
  const { sent } = await watched(size);
  await open();
  await shows("asker-1-first");
  await onHeading();
  expect(heading()?.getAttribute("tabindex")).toBe("-1");
  await settle();
  expect(document.activeElement).toBe(heading());
  // Tab goes on to the card's own controls.
  await userEvent.tab();
  expect(one("action-card")?.contains(document.activeElement)).toBe(true);
  expect(sent).toEqual([]);
});

// The list takes the keyboard a frame after it opens, and a frame can be long.
it("leaves the keyboard on what was opened after the list, before the list was drawn", async () => {
  await watched();
  const frames = async () => {
    for (let i = 0; i < 3; i++) await new Promise(requestAnimationFrame);
  };
  const elsewhere = button(/^\d+ needs? you$/u) as HTMLElement;
  press("l");
  elsewhere.focus();
  await frames();
  expect(drawerOpen()).toBe(true);
  expect(document.activeElement).toBe(elsewhere);

  press("l");
  await vi.waitFor(() => expect(drawerOpen()).toBe(false), WAIT);
  press("l");
  press("1");
  await shows("asker-1-first");
  await onHeading();
  await frames();
  expect(document.activeElement).toBe(heading());
});

it("opens another's request by Enter on its row while one is open (M11.38)", async () => {
  const { last, sent } = await watched();
  const row = (id: string) =>
    document.querySelector<HTMLElement>(`[data-testid="agent-list"] [data-agent-id="${id}"]`);
  press("l");
  await vi.waitFor(() => expect(row(last)?.textContent).toContain("Review here"), WAIT);
  for (const id of [last, "asker-1", last]) {
    await enterOn(row(id));
    await shows(`${id}-first`);
    await onHeading();
  }
  expect(sent).toEqual([]);
});

/** The app with a request the session's own notice told of, which the bridge can take over. */
async function noticed() {
  const emit = eventLog("p");
  const asks = (agentId: string, requestId: string, at: number, sourceId?: string) =>
    emit(
      "request.opened",
      { requestId, kind: "permission", toolName: "Bash" },
      { agentId, sessionId: "s", at, ...(sourceId === undefined ? {} : { sourceId }) },
    );
  const engine = new FakeCityEngine();
  engine.add("p", [
    register(emit, "asker-1"),
    emit("session.started", {}, { agentId: "asker-1", sessionId: "s" }),
    asks("asker-1", "asker-1-notice", 1),
  ]);
  await appOn(engine, "p", DESKTOP);
  await vi.waitFor(() => expect(requestRow("asker-1-notice")).not.toBeNull(), WAIT);
  return { engine, asks };
}

it("moves to the heading of the next one as N goes on", async () => {
  const { last } = await app();
  press("n");
  await shows("asker-1-first");
  await onHeading();
  press("n", {}, heading() as HTMLElement);
  await shows(`${last}-first`);
  await onHeading();
});

it("leaves the keyboard where a click leaves it", async () => {
  await app();
  // By its request's words: its whole name also says how long it has waited, which moves on.
  await page.getByRole("button", { name: /echo asker-1-first/u }).click();
  await shows("asker-1-first");
  await settle();
  expect(document.activeElement).toBe(requestRow("asker-1-first"));
});

it.each(["{Escape}", "Close"])(
  "gives the keyboard back to what opened it, from inside the card, by %s",
  async (way) => {
    await app();
    await enterOn(requestRow("asker-1-first"));
    await shows("asker-1-first");
    await onHeading();
    await vi.waitFor(() => expect(button(/^Open session$/u)).toBeDefined(), WAIT);
    if (way === "Close") await enterOn(button(/^Close$/u));
    else {
      button(/^Open session$/u)?.focus();
      await userEvent.keyboard(way);
    }
    await closed();
    await vi.waitFor(() => expect(document.activeElement).toBe(requestRow("asker-1-first")), QUICK);
  },
);

it("never takes the keyboard for a request that only arrives", async () => {
  const made = askers(1);
  const emit = eventLog("p");
  made.engine.publish(
    ...[
      register(emit, "quiet"),
      emit("session.started", {}, { agentId: "quiet", sessionId: "session-quiet" }),
    ].map((event, i) => ({
      ...event,
      ingestSequence: made.engine.log("p").length + i + 1,
      sourceEventId: `quiet-${i}`,
    })),
  );
  await appOn(made.engine, "p", DESKTOP);
  const person = () =>
    document.querySelector<HTMLElement>('[data-testid="agent-label"][data-agent-id="quiet"]');
  await vi.waitFor(() => expect(person()).not.toBeNull(), WAIT);
  // Their panel is open by key when they come to need somebody: the card takes its place.
  await enterOn(person());
  await vi.waitFor(() => expect(one("agent-panel")).not.toBeNull(), WAIT);
  person()?.focus();
  await settle();
  made.engine.publish({
    ...emit(
      "request.opened",
      { requestId: "quiet-asks", kind: "permission", toolName: "Bash" },
      { agentId: "quiet", sessionId: "session-quiet", sourceId: BRIDGE_SOURCE_ID, at: 20 },
    ),
    ingestSequence: made.engine.log("p").length + 1,
    sourceEventId: "quiet-asks",
  });
  await vi.waitFor(() => expect(one("action-card")).not.toBeNull(), WAIT);
  await settle();
  expect(document.activeElement).not.toBe(heading());
  expect(one("action-card")?.contains(document.activeElement)).toBe(false);
});

it("stays on the heading when the notice on the card becomes the bridge's request", async () => {
  const { engine, asks } = await noticed();
  press("1");
  await shows("asker-1");
  await onHeading();
  const before = heading();
  engine.publish(asks("asker-1", "asker-1-first", 3, BRIDGE_SOURCE_ID));
  await vi.waitFor(() => expect(heading()).not.toBe(before), WAIT);
  await onHeading();
});

it("takes the keyboard to a card that is open already, each time its key is pressed", async () => {
  await app();
  // Its person was chosen, and no request of theirs by name.
  selectionStore.select("asker-1");
  await shows("asker-1-first");
  for (const time of ["first", "again"]) {
    button(/^Agents/u)?.focus();
    press("1");
    await vi.waitFor(() => expect(document.activeElement, time).toBe(heading()), QUICK);
  }
  // Nothing is left for a card that comes later: History opened by hand keeps the keyboard.
  button(/^Agents/u)?.focus();
  await userEvent.click(button(/^History$/u) as HTMLElement);
  await vi.waitFor(() => expect(one("action-card")?.dataset.readonly).toBe("true"), WAIT);
  await settle();
  expect(document.activeElement).not.toBe(heading());
});

it("leaves the keyboard where it is for a request asked for from outside the page", async () => {
  await app();
  press("1");
  await shows("asker-1-first");
  await onHeading();
  button(/^Agents/u)?.focus();
  // As a click on a desktop notification asks: the last thing pressed in the page was a key.
  const outside = new EventTarget();
  outside.addEventListener("click", () => selectionStore.select("asker-1", "asker-1-first"));
  outside.dispatchEvent(new Event("click"));
  await settle();
  expect(document.activeElement).toBe(button(/^Agents/u));
});

it("leaves the keyboard elsewhere when the request on the card is replaced", async () => {
  const { engine, asks } = await noticed();
  await clickRow(() => requestRow("asker-1-notice"));
  await shows("asker-1");
  button(/^Agents/u)?.focus();
  const before = heading();
  engine.publish(asks("asker-1", "asker-1-first", 3, BRIDGE_SOURCE_ID));
  await vi.waitFor(() => expect(heading()).not.toBe(before), WAIT);
  await settle();
  expect(document.activeElement).toBe(button(/^Agents/u));
});

it("does not take going into History for opening the request that is open", async () => {
  const { engine } = askers(1);
  // Another project repeats its ID, so one of the two has another ID in the city than in its own
  // recording, and History says the selection again in that one.
  const emit = eventLog("q");
  const ids = { agentId: "asker-1", sessionId: "session-asker-1" };
  engine.add("q", [
    register(emit, "asker-1"),
    emit("session.started", {}, ids),
    emit(
      "request.opened",
      { requestId: "asker-1-first", kind: "permission", toolName: "Bash" },
      { ...ids, sourceId: BRIDGE_SOURCE_ID, at: 9 },
    ),
  ]);
  await appOn(engine, "p", DESKTOP);
  const repeated = () =>
    document.querySelector<HTMLElement>('[data-testid="agent-label"][data-agent-id^="["]');
  await vi.waitFor(() => expect(repeated()?.dataset.request).toBeDefined(), WAIT);
  selectProject(repeated()?.dataset.project as string);
  await clickRow(repeated);
  await vi.waitFor(() => expect(one("action-card")).not.toBeNull(), WAIT);
  const inCity = selectionStore.getSnapshot();
  button(/^Agents/u)?.focus();
  press("h");
  await vi.waitFor(() => expect(one("action-card")?.dataset.readonly).toBe("true"), WAIT);
  expect(selectionStore.getSnapshot()).not.toBe(inCity);
  await settle();
  expect(document.activeElement).toBe(button(/^Agents/u));
});

it.each([
  ["the list", false],
  ["the drawer over it", true],
])("keeps %s out of reach while a sheet covers it, and gives it back", async (_name, drawn) => {
  await app(PHONE);
  if (drawn) {
    button(/^Agents/u)?.click();
    await vi.waitFor(() => expect(drawerOpen()).toBe(true), WAIT);
  }
  const row = () =>
    drawn
      ? document.querySelector<HTMLElement>('[data-testid="agent-list"] [data-agent-id="asker-1"]')
      : requestRow("asker-1-first");
  await vi.waitFor(() => expect(row()?.textContent).toContain("Review here"), WAIT);
  await clickRow(row);
  await shows("asker-1-first");
  // The row pressed is under the sheet now, so the keyboard goes with what covers it.
  await onHeading();
  button(/^Agents/u)?.focus();
  const under = '[data-testid="reading-list"], [data-testid="agent-list"]';
  for (let i = 0; i < 14; i += 1) {
    await userEvent.tab();
    expect(document.activeElement?.closest(under) ?? null, `Tab ${i + 1}`).toBeNull();
  }
  await userEvent.click(button(/^Close$/u) as HTMLElement);
  await closed();
  await vi.waitFor(() => expect(document.activeElement).toBe(row()), QUICK);
});
