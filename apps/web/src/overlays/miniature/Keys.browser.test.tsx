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
  selectionStore.select(null);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  localStorage.clear();
  sessionStorage.clear();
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
