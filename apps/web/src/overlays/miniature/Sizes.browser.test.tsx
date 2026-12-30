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
import { movementLabels } from "../../city/movement/labels.ts";
import { movementLineCounts } from "../../city/movement/lineCounts.ts";
import { DEFAULT_PROJECT_ID, projectSelection, selectProject } from "../../data/project.ts";
import { getSettingsStore } from "../settings/store.ts";
import "../../styles/tokens.css";

// M11.18: the sizes under the one city, and no city at all. The same requests with the same
// numbers, the same words, and nothing answered from a row. All data is synthetic.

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
/** For what follows at once, so that a failure shows soon. */
const SOON = { timeout: 10_000 };
const WAIT = { timeout: 60_000 };

/**
 * The routes the whole app calls beside the city engine's own. `waiting` is what the news of every
 * project says where one project is shown; in the city of every project it is read from them.
 */
function appFetch(engine: FakeCityEngine) {
  return async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = new URL(String(input), location.origin);
    if (url.pathname === "/v1/attention/events" && !url.searchParams.has("view")) {
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          const first = sse("snapshot", {
            projects: [],
            computedAt: new Date().toISOString(),
          });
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
const rows = (root: ParentNode = document) => all('[data-testid="agent-label"]', root);
/** Each request's number with the request it stands for, in the order drawn. */
const numbered = (root: ParentNode = document) =>
  rows(root)
    .filter((row) => row.dataset.request !== undefined)
    .map((row) => `${row.querySelector("span span")?.textContent} ${row.dataset.request}`);
const button = (name: RegExp) =>
  all("button").find((b) => name.test(b.getAttribute("aria-label") ?? b.textContent ?? ""));

/** Controls on screen that are smaller than a finger. */
const small = () =>
  all('button, select, [role="button"]')
    .filter((el) => {
      const box = el.getBoundingClientRect();
      return box.width > 1 && getComputedStyle(el).visibility !== "hidden";
    })
    .filter((el) => {
      const box = el.getBoundingClientRect();
      return box.width < 43.5 || box.height < 43.5;
    })
    .map((el) => el.getAttribute("aria-label") ?? el.textContent ?? el.tagName);

const viewport = { width: window.innerWidth, height: window.innerHeight };
let view: Awaited<ReturnType<typeof render>> | undefined;

afterEach(async () => {
  await view?.unmount();
  view = undefined;
  document.getElementById("root")?.remove();
  getSettingsStore().set("privacyMode", false);
  selectionStore.select(null);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  movementLineCounts.set([]);
  localStorage.clear();
  sessionStorage.clear();
  document.documentElement.style.fontSize = "";
  selectProject(DEFAULT_PROJECT_ID);
  await page.viewport(viewport.width, viewport.height);
});

const PHONE = { width: 390, height: 844 };
const COMPACT = { width: 480, height: 360 };

/** The mouse stays where the last test left it, and a row under it shows a ring, not its light. */
const awayFromTheRows = () => userEvent.hover(button(/History/u) as HTMLElement);

/** A list that scrolls cuts what passes its edge: the light around each request ends inside it. */
function expectUncutLight(list: HTMLElement) {
  expect(getComputedStyle(list).overflowY).toBe("auto");
  const clip = list.getBoundingClientRect();
  for (const row of rows(list).filter((each) => each.dataset.request !== undefined)) {
    const box = row.getBoundingClientRect();
    const light = getComputedStyle(row).boxShadow;
    const reach = Math.max(
      ...[...light.matchAll(/0px 0px (\d+)px/g)].map((match) => Number(match[1])),
    );
    expect(reach, light).toBeGreaterThanOrEqual(4);
    const room = [box.top - clip.top, box.left - clip.left, clip.right - box.right];
    expect(Math.min(...room), light).toBeGreaterThanOrEqual(reach);
  }
}

it("lists every request first on a phone, and opens its card from the row", async () => {
  const { engine, last } = askers(2);
  await appOn(engine, "p", PHONE);
  const wanted = ["1 asker-1-first", `2 ${last}-first`, `3 ${last}-second`];
  await vi.waitFor(() => expect(numbered()).toEqual(wanted), WAIT);
  const list = one("reading-list") as HTMLElement;
  const drawn = rows(list);
  expect(drawn.slice(0, 3).every((row) => row.dataset.request !== undefined)).toBe(true);
  await awayFromTheRows();
  expectUncutLight(list);
  expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(PHONE.width);
  // The header keeps the count of open decisions and the ways in, as marks with names.
  expect(button(/^3 need you$/u)).toBeDefined();
  expect(button(/^Agents \d+$/u)).toBeDefined();
  expect(button(/History/u)).toBeDefined();
  expect(small()).toEqual([]);
  // A row asks nothing to be answered.
  expect(list.textContent).not.toMatch(/Allow once|Deny/u);

  drawn[1]?.click();
  await vi.waitFor(() => expect(cardText()).toContain(`${last}-first`), WAIT);
  // The sheet leaves the city, and the marked figure, in sight.
  const city = document.querySelector("canvas")?.getBoundingClientRect() as DOMRect;
  const sheet = one("action-card")?.getBoundingClientRect() as DOMRect;
  expect(sheet.top).toBeGreaterThanOrEqual(city.bottom - 1);
  selectionStore.select(null);
  await vi.waitFor(() => expect(document.activeElement).toBe(rows(list)[1]), WAIT);

  getSettingsStore().set("privacyMode", true);
  await vi.waitFor(() => expect(list.textContent).not.toContain("echo "), WAIT);
});

it("holds the two oldest requests in two slots, and counts the rest behind one button", async () => {
  const { engine, last } = askers(2);
  await appOn(engine, "p", COMPACT);
  const slots = () => one("compact-slots") as HTMLElement;
  await vi.waitFor(
    () => expect(numbered(slots())).toEqual(["1 asker-1-first", `2 ${last}-first`]),
    WAIT,
  );
  await awayFromTheRows();
  expectUncutLight(slots());
  // Nothing in a slot is cut off below.
  for (const slot of rows(slots())) {
    const box = slot.getBoundingClientRect();
    for (const part of all("*", slot)) {
      const inner = part.getBoundingClientRect();
      if (inner.height > 0)
        expect(inner.bottom, part.textContent ?? "").toBeLessThanOrEqual(box.bottom + 1);
    }
  }
  expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(COMPACT.width);
  expect(small()).toEqual([]);
  expect(slots().textContent).not.toMatch(/Allow once|Deny/u);
  const more = button(/^1 more request$/u);
  expect(more).toBeDefined();
  more?.click();
  await vi.waitFor(() => expect(numbered(rest())).toEqual([`3 ${last}-second`]), WAIT);
  expectUncutLight(rest());
  rows(rest())[0]?.click();
  await vi.waitFor(() => expect(cardText()).toContain(`${last}-second`), WAIT);
});

/** The opened list of the requests with no slot. */
const rest = () => one("compact-rest") as HTMLElement;

it("opens every request with no slot by touch, also a later one from somebody in a slot", async () => {
  const { engine } = askers(4);
  await appOn(engine, "p", COMPACT);
  const more = () => button(/^3 more requests$/u);
  await vi.waitFor(() => expect(more()).toBeDefined(), WAIT);
  expect(more()?.getAttribute("aria-expanded")).toBe("false");
  expect(one("compact-rest")).toBeNull();
  for (const [at, request] of ["asker-3-first", "asker-4-first", "asker-4-second"].entries()) {
    await userEvent.click(more() as HTMLElement);
    await vi.waitFor(
      () =>
        expect(numbered(rest())).toEqual([
          "3 asker-3-first",
          "4 asker-4-first",
          "5 asker-4-second",
        ]),
      WAIT,
    );
    expect(more()?.getAttribute("aria-expanded")).toBe("true");
    // The popover's own "Dismiss" is for a screen reader and clipped to nothing: no target.
    expect(small().filter((name) => name !== "Dismiss")).toEqual([]);
    // A real click: what lies under the row, or cut off outside the list, is not it.
    await clickRow(() => rows(rest())[at]);
    await vi.waitFor(() => expect(cardText()).toContain(request), WAIT);
    expect(one("compact-rest")).toBeNull();
    selectionStore.select(null);
    await vi.waitFor(() => expect(document.activeElement).toBe(more()), WAIT);
  }
  // Escape closes the list and nothing else.
  await userEvent.click(more() as HTMLElement);
  await vi.waitFor(() => expect(one("compact-rest")).not.toBeNull(), WAIT);
  await userEvent.keyboard("{Escape}");
  await vi.waitFor(() => expect(one("compact-rest")).toBeNull(), WAIT);
  // The popover gives the keyboard back one frame after it is gone.
  await vi.waitFor(() => expect(document.activeElement).toBe(more()), WAIT);
});

it.each([
  ["on a phone", PHONE],
  ["in a compact window", COMPACT],
])(
  'counts every waiting line in one "+N waiting" %s, over nothing, and it opens the list',
  async (_, size) => {
    const { engine } = askers(2);
    // The city writes this store on every frame: the test writes it in its place.
    const write = movementLineCounts.set;
    vi.spyOn(movementLineCounts, "set").mockImplementation(() => {});
    await appOn(engine, "p", size);
    await vi.waitFor(() => expect(document.querySelector("canvas")).not.toBeNull(), WAIT);
    // Two crowds whose lines end at one place on screen.
    write([
      { area: "dispatch", count: 3, ids: ["w1", "w2", "w3"], x: 0, y: 0, z: 0 },
      { area: "archives", count: 2, ids: ["w4", "w5"], x: 0.5, y: 0, z: 0.5 },
    ]);
    const counted = () => all('[data-testid="line-count"]');
    await vi.waitFor(
      () => expect(counted().map((count) => count.textContent)).toEqual(["+5 waiting"]),
      WAIT,
    );
    const [count] = counted() as [HTMLElement];
    const box = count.getBoundingClientRect();
    expect(box.bottom).toBeLessThanOrEqual(size.height);
    const under = all('button, [data-testid="agent-label"]')
      .filter((other) => other !== count && getComputedStyle(other).visibility !== "hidden")
      .filter((other) => {
        const o = other.getBoundingClientRect();
        return (
          o.width > 1 &&
          o.left < box.right - 0.5 &&
          o.right > box.left + 0.5 &&
          o.top < box.bottom - 0.5 &&
          o.bottom > box.top + 0.5
        );
      });
    expect(under.map((other) => other.getAttribute("aria-label") ?? other.textContent)).toEqual([]);
    expect(small()).toEqual([]);
    await userEvent.click(count);
    await vi.waitFor(
      () => expect(one("agent-list")?.getClientRects().length ?? 0).toBeGreaterThan(0),
      WAIT,
    );
    write([]);
    await vi.waitFor(() => expect(counted()).toEqual([]), WAIT);
  },
);

/** One more event of the project `p`, as the engine would send it. */
function publish(engine: FakeCityEngine, ...args: Parameters<ReturnType<typeof eventLog>>) {
  const sequence = engine.log("p").length + 1;
  engine.publish({
    ...eventLog("p")(...args),
    ingestSequence: sequence,
    sourceEventId: `later-${sequence}`,
  });
}

/** The compact app with three requests, and the list of the one without a slot open. */
async function openedRest() {
  const made = askers(2);
  await appOn(made.engine, "p", COMPACT);
  await vi.waitFor(() => expect(button(/^1 more request$/u)).toBeDefined(), WAIT);
  await userEvent.click(button(/^1 more request$/u) as HTMLElement);
  await vi.waitFor(() => expect(rows(rest())).toHaveLength(1), WAIT);
  return made;
}

it("closes the compact list for good when nothing is left for it, and keeps the keyboard", async () => {
  const { engine, last } = await openedRest();
  (rows(rest())[0] as HTMLElement).focus();
  const asked = { agentId: last, sessionId: `session-${last}`, sourceId: BRIDGE_SOURCE_ID, at: 20 };
  publish(
    engine,
    "request.resolved",
    { requestId: `${last}-second`, resolution: "answered_elsewhere" },
    asked,
  );
  await vi.waitFor(() => expect(button(/^1 more request$/u)).toBeUndefined(), WAIT);
  await vi.waitFor(() => expect(one("compact-rest")).toBeNull(), WAIT);
  await vi.waitFor(
    () => expect(one("compact-slots")?.contains(document.activeElement)).toBe(true),
    WAIT,
  );
  // Another request is another occasion: the list waits to be asked for.
  publish(
    engine,
    "request.opened",
    { requestId: `${last}-third`, kind: "permission", toolName: "Bash" },
    { ...asked, at: 21 },
  );
  await vi.waitFor(() => expect(button(/^1 more request$/u)).toBeDefined(), WAIT);
  await new Promise((done) => setTimeout(done, 300));
  expect(one("compact-rest")).toBeNull();
  expect(button(/^1 more request$/u)?.getAttribute("aria-expanded")).toBe("false");
});

it("goes to the slot of the request a key opened, not back to the button of the list", async () => {
  const { last } = await openedRest();
  await clickRow(() => rows(rest())[0]);
  await vi.waitFor(() => expect(cardText()).toContain(`${last}-second`), WAIT);
  await userEvent.keyboard("n");
  await vi.waitFor(() => expect(cardText()).toContain("asker-1-first"), WAIT);
  await userEvent.keyboard("{Escape}");
  const slot = () => all('[data-request="asker-1-first"]')[0];
  await vi.waitFor(() => expect(document.activeElement).toBe(slot()), SOON);
});

it.each([
  [
    "to the button of the list when the request opened from it has closed",
    "asker-3-first",
    "Close",
  ],
  ["to the slot that the request opened from the list has come into", "asker-1-first", "Close"],
  [
    "to the button of the list when the request opened from it has closed",
    "asker-3-first",
    "Escape",
  ],
  ["to the slot that the request opened from the list has come into", "asker-1-first", "Escape"],
])("goes back %s (%s gone, by %s)", async (_name, gone, way) => {
  const { engine } = askers(4);
  await appOn(engine, "p", COMPACT);
  await vi.waitFor(() => expect(button(/^3 more requests$/u)).toBeDefined(), WAIT);
  await userEvent.click(button(/^3 more requests$/u) as HTMLElement);
  await vi.waitFor(() => expect(rows(rest())).toHaveLength(3), WAIT);
  await clickRow(() => rows(rest())[0]);
  await vi.waitFor(() => expect(cardText()).toContain("asker-3-first"), WAIT);
  publish(
    engine,
    "request.resolved",
    { requestId: gone, resolution: "answered_elsewhere" },
    {
      agentId: gone.slice(0, "asker-1".length),
      sessionId: `session-${gone.slice(0, "asker-1".length)}`,
      sourceId: BRIDGE_SOURCE_ID,
      at: 20,
    },
  );
  await vi.waitFor(() => expect(button(/^2 more requests$/u)).toBeDefined(), WAIT);
  if (way === "Escape") await userEvent.keyboard("{Escape}");
  else await userEvent.click(button(/^Close$/u) as HTMLElement);
  const back = () =>
    all('[data-request="asker-3-first"]')[0] ?? button(/^2 more requests$/u) ?? null;
  await vi.waitFor(() => expect(document.activeElement).toBe(back()), SOON);
});

it("keeps the keyboard in the open compact list, so nothing opens behind it", async () => {
  await openedRest();
  for (let press = 0; press < 6; press += 1) {
    await userEvent.tab();
    expect(rest().contains(document.activeElement)).toBe(true);
  }
});

it("closes the compact list when Settings opens, so that Escape then closes Settings", async () => {
  await openedRest();
  const toggle = () => document.querySelector<HTMLElement>("[data-settings-toggle]");
  const settingsOpen = () => document.querySelector("#settings-panel-body") !== null;
  // Pressed without a pointer, as assistive technology presses it.
  toggle()?.click();
  await vi.waitFor(() => expect(settingsOpen()).toBe(true), WAIT);
  await vi.waitFor(() => expect(one("compact-rest")).toBeNull(), WAIT);
  await userEvent.keyboard("{Escape}");
  await vi.waitFor(() => expect(settingsOpen()).toBe(false), WAIT);
  await vi.waitFor(() => expect(document.activeElement).toBe(toggle()), WAIT);
});

it("keeps the requests and the list where there is no WebGL 2, and says so", async () => {
  const real = HTMLCanvasElement.prototype.getContext;
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (
    this: HTMLCanvasElement,
    ...args: Parameters<typeof real>
  ) {
    return args[0] === "webgl2" ? null : real.apply(this, args);
  } as typeof real);
  const { engine, last } = askers(2);
  await appOn(engine, "p", { width: 1440, height: 900 });
  await vi.waitFor(() => expect(numbered()).toHaveLength(3), WAIT);
  expect(document.querySelector("canvas")).toBeNull();
  expect(one("reading-list")?.textContent).toContain("The city cannot be drawn.");
  // Everyone is counted without a city to stand in.
  await vi.waitFor(() => expect(movementLabels.getSnapshot()).toHaveLength(2), WAIT);
  expect(button(/^Agents 2$/u)).toBeDefined();
  rows()[2]?.click();
  await vi.waitFor(() => expect(cardText()).toContain(`${last}-second`), WAIT);
});

it("shows the list while the drawing is lost, and keeps the selection when it returns", async () => {
  const { engine, last } = askers(1);
  await appOn(engine, "p", { width: 1440, height: 900 });
  await vi.waitFor(() => expect(numbered()).toHaveLength(2), WAIT);
  const canvas = document.querySelector("canvas") as HTMLCanvasElement;
  expect(one("reading-list")).toBeNull();
  selectionStore.select(last);

  canvas.dispatchEvent(new Event("webglcontextlost"));
  await vi.waitFor(() => expect(one("reading-list")).not.toBeNull(), WAIT);
  expect(one("reading-list")?.textContent).toContain("The city cannot be drawn.");
  expect(getComputedStyle(canvas).visibility).toBe("hidden");

  canvas.dispatchEvent(new Event("webglcontextrestored"));
  await vi.waitFor(() => expect(one("reading-list")).toBeNull(), WAIT);
  expect(selectionStore.getSnapshot()).toBe(last);
  expect(getComputedStyle(canvas).visibility).toBe("visible");
});

/** A canvas that gives no WebGL 2 context: every one, or only those the page is drawing on. */
function withoutWebgl(only: (canvas: HTMLCanvasElement) => boolean = () => true) {
  const real = HTMLCanvasElement.prototype.getContext;
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (
    this: HTMLCanvasElement,
    ...args: Parameters<typeof real>
  ) {
    return args[0] === "webgl2" && only(this) ? null : real.apply(this, args);
  } as typeof real);
}

const closeSheet = () =>
  all('[data-slot="sidebar"] button').find((b) => b.getAttribute("aria-label") === "Close");

it("bounds the settings panel to a compact window and scrolls it", async () => {
  const { engine } = askers(1);
  await appOn(engine, "p", COMPACT);
  await vi.waitFor(() => expect(button(/^Settings$/u)).toBeDefined(), WAIT);
  button(/^Settings$/u)?.click();
  const inside = () =>
    all('[data-slot="sidebar"] :is(button, input, select)').filter(
      (el) => el.getBoundingClientRect().width > 0,
    );
  await vi.waitFor(() => expect(inside().length).toBeGreaterThan(3), WAIT);
  // The panel itself ends inside the window: what is past its foot is reached by scrolling it.
  for (const panel of all('[data-slot="sidebar"] > *')) {
    expect(panel.getBoundingClientRect().bottom).toBeLessThanOrEqual(COMPACT.height + 1);
  }
  const last = inside().at(-1) as HTMLElement;
  last.scrollIntoView({ block: "nearest" });
  const box = last.getBoundingClientRect();
  expect(box.bottom).toBeLessThanOrEqual(COMPACT.height + 1);
  expect(box.top).toBeGreaterThanOrEqual(0);
  const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
  expect(last.closest("label")?.contains(hit) || last.contains(hit)).toBe(true);
});

it.each([
  ["with the city", false],
  ["without WebGL 2", true],
])("closes a sheet by its own control and by Escape, back to its row, %s", async (_name, bare) => {
  if (bare) withoutWebgl();
  const { engine, last } = askers(1);
  await appOn(engine, "p", PHONE);
  await vi.waitFor(() => expect(numbered()).toHaveLength(2), WAIT);

  for (const how of ["control", "Escape"]) {
    const row = rows()[1] as HTMLElement;
    row.focus();
    row.click();
    await vi.waitFor(() => expect(cardText()).toContain(`${last}-second`), WAIT);
    if (how === "control") {
      const close = closeSheet();
      expect(close, "a close control").toBeDefined();
      const box = close?.getBoundingClientRect() as DOMRect;
      expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(43.5);
      close?.click();
    } else {
      await userEvent.keyboard("{Escape}");
    }
    await vi.waitFor(() => expect(one("action-card")).toBeNull(), WAIT);
    await vi.waitFor(() => expect(document.activeElement, how).toBe(rows()[1]), WAIT);
  }
});

it("keeps the list where the probe finds WebGL 2 and the renderer cannot start", async () => {
  withoutWebgl((canvas) => canvas.isConnected);
  const { engine } = askers(1);
  await appOn(engine, "p", PHONE);
  await vi.waitFor(() => expect(numbered()).toHaveLength(2), WAIT);
  await vi.waitFor(
    () => expect(one("reading-list")?.textContent).toContain("The city cannot be drawn."),
    WAIT,
  );
  expect(document.querySelector("canvas")).toBeNull();
  await vi.waitFor(() => expect(button(/^Agents 1$/u)).toBeDefined(), WAIT);
});

it("chooses a project on a phone, and starts with all of them", async () => {
  const { engine } = askers(1);
  const emit = eventLog("q");
  engine.add("q", [register(emit, "other")]);
  localStorage.setItem("taskville.project", "q");
  await appOn(engine, "p", PHONE);
  const picker = () => document.querySelector<HTMLSelectElement>('select[aria-label="Project"]');
  await vi.waitFor(() => expect(picker()?.options).toHaveLength(3), WAIT);
  // The remembered project is the one read; no filter is on.
  await vi.waitFor(() => expect(projectSelection.getState().projectId).toBe("q"), WAIT);
  expect(picker()?.value).toBe("");
  expect(button(/^All projects$/u)).toBeUndefined();
  await userEvent.selectOptions(picker() as HTMLSelectElement, "p");
  expect(projectSelection.getState().projectId).toBe("p");
  // The list says what is chosen, and its first choice is the way back: no button stands for it.
  await vi.waitFor(() => expect(picker()?.value).toBe("p"), WAIT);
  expect(button(/^All projects$/u)).toBeUndefined();
  expect(picker()?.options[0]?.textContent).toMatch(/^All( projects)?$/u);
  expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(PHONE.width);
  expect(small()).toEqual([]);
});

it("returns the keyboard to the counted button it came from, or to a control", async () => {
  const { engine, last } = askers(2);
  await appOn(engine, "p", COMPACT);
  const more = () => button(/^1 more request$/u);
  await vi.waitFor(() => expect(more()).toBeDefined(), WAIT);
  const open = async () => {
    more()?.focus();
    more()?.click();
    await vi.waitFor(() => expect(rows(rest())).toHaveLength(1), WAIT);
    rows(rest())[0]?.click();
  };
  await open();
  await vi.waitFor(() => expect(cardText()).toContain(`${last}-second`), WAIT);
  selectionStore.select(null);
  await vi.waitFor(() => expect(document.activeElement).toBe(more()), WAIT);

  // The request it opened goes, and the button with it.
  await open();
  await vi.waitFor(() => expect(cardText()).toContain(`${last}-second`), WAIT);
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
  await vi.waitFor(() => expect(more()).toBeUndefined(), WAIT);
  selectionStore.select(null);
  await vi.waitFor(() => {
    expect(document.activeElement).not.toBe(document.body);
    expect(one("compact-slots")?.parentElement?.contains(document.activeElement)).toBe(true);
  }, WAIT);
});

it("draws History's button with the same mark at every size, like its neighbours", async () => {
  const { engine } = askers(1);
  await appOn(engine, "p", { width: 1440, height: 900 });
  await vi.waitFor(() => expect(button(/^Agents \d+$|^Agents/u)).toBeDefined(), WAIT);
  const icon = (name: RegExp) => button(name)?.querySelector("svg") as SVGElement;
  const seen = async () => {
    await vi.waitFor(() => expect(icon(/^History$/u)).not.toBeNull(), WAIT);
    const history = icon(/^History$/u);
    const agents = icon(/^Agents/u);
    const paint = (svg: SVGElement) => [
      svg.getBoundingClientRect().width,
      svg.getBoundingClientRect().height,
      getComputedStyle(svg).color,
    ];
    expect(paint(history)).toEqual(paint(agents));
    expect(history.getBoundingClientRect().width).toBeGreaterThanOrEqual(18);
    return history.querySelector("path")?.getAttribute("d");
  };
  const wide = await seen();
  await page.viewport(PHONE.width, PHONE.height);
  await vi.waitFor(() => expect(one("reading-list")).not.toBeNull(), WAIT);
  expect(await seen()).toBe(wide);
});

it.each([
  { width: 390, height: 844 },
  { width: 320, height: 700 },
  { width: 480, height: 360 },
  { width: 820, height: 1180 },
])("keeps a small header to one row beside a long project name, $width x $height", async (size) => {
  const { engine } = askers(2);
  engine.add("q", [register(eventLog("q"), "other")]);
  for (const project of engine.projects.values()) project.name = "Lantern Shoal harbour works";
  await appOn(engine, "p", size);
  const picker = () => document.querySelector<HTMLSelectElement>('select[aria-label="Project"]');
  await vi.waitFor(() => expect(picker()?.options).toHaveLength(3), WAIT);
  const inHeader = () => [
    picker(),
    button(/^3 need you$/u),
    button(/^Agents \d+$/u),
    button(/^History$/u),
    button(/^Settings$/u),
  ];
  await vi.waitFor(() => expect(inHeader().every((control) => control)).toBe(true), WAIT);

  await vi.waitFor(() => {
    const middles = inHeader().map((control) => {
      const box = (control as HTMLElement).getBoundingClientRect();
      return Math.round((box.top + box.bottom) / 2);
    });
    expect(Math.max(...middles) - Math.min(...middles), `${middles}`).toBeLessThanOrEqual(1);
    // No control of the header stands on another.
    const controls = all("button, select").filter((el) => {
      const box = el.getBoundingClientRect();
      // Where one project is shown, the way back to Unsorted stands over the camera on purpose.
      if (el.closest('[aria-label="Camera"]') !== null) return false;
      return box.width > 1 && box.top < 120 && getComputedStyle(el).visibility !== "hidden";
    });
    const crossed = controls.flatMap((a, i) =>
      controls.slice(i + 1).flatMap((b) => {
        const one = a.getBoundingClientRect();
        const two = b.getBoundingClientRect();
        const over =
          Math.min(one.right, two.right) - Math.max(one.left, two.left) > 1 &&
          Math.min(one.bottom, two.bottom) - Math.max(one.top, two.top) > 1;
        const name = (el: Element) => el.getAttribute("aria-label") ?? el.textContent;
        return over ? [`${name(a)} on ${name(b)}`] : [];
      }),
    );
    expect(crossed).toEqual([]);
  }, WAIT);
  expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(size.width);
});

it.each([
  { width: 1440, height: 900 },
  { width: 1440, height: 720 },
  { width: 390, height: 844 },
  { width: 480, height: 360 },
])(
  "leaves the settings button where it was when the panel opens, $width x $height",
  async (size) => {
    const { engine } = askers(1);
    await appOn(engine, "p", size);
    await vi.waitFor(() => expect(button(/^Settings$/u)).toBeDefined(), WAIT);
    const toggle = button(/^Settings$/u) as HTMLElement;
    const place = () => {
      const { left, top, width, height } = toggle.getBoundingClientRect();
      return [left, top, width, height].map(Math.round);
    };
    const before = place();
    toggle.click();
    await vi.waitFor(
      () => expect(document.querySelector('[data-testid="settings-keys"]')).not.toBeNull(),
      WAIT,
    );
    expect(place()).toEqual(before);
    expect(Math.min(...before.slice(2))).toBeGreaterThanOrEqual(44);
  },
);

it.each([
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
  { width: 480, height: 360 },
])("gives every control of the review card a finger's room, $width x $height", async (size) => {
  const { engine } = askers(1);
  await appOn(engine, "p", size);
  // Its one agent asks twice.
  await vi.waitFor(() => expect(button(/^2 need you$/u)).toBeDefined(), WAIT);
  button(/^2 need you$/u)?.click();
  await vi.waitFor(() => expect(cardText()).toContain("Allow once"), WAIT);
  const card = one("action-card") as HTMLElement;
  const low = all("button", card)
    .filter((el) => {
      const box = el.getBoundingClientRect();
      return box.width > 1 && (box.width < 43.5 || box.height < 43.5);
    })
    .map((el) => el.textContent);
  expect(low).toEqual([]);
});

it.each([
  { width: 1440, height: 900 },
  { width: 2560, height: 1440 },
])("closes the desktop review card and agent panel by their own control, $width", async (size) => {
  const { engine } = askers(2);
  const emit = eventLog("p");
  const idle = { agentId: "idle-1", sessionId: "session-idle-1" };
  const more = [register(emit, "idle-1"), emit("session.started", {}, idle)];
  engine.add("p", [
    ...engine.log("p"),
    ...more.map((event, i) => ({
      ...event,
      ingestSequence: engine.log("p").length + i + 1,
      sourceEventId: `idle-${i}`,
    })),
  ]);
  await appOn(engine, "p", size);
  const card = (selector: string) => () =>
    document.querySelector<HTMLElement>(`[data-testid="agent-label"]${selector}`);
  const asking = card('[data-request="asker-1-first"]');
  const quiet = card('[data-agent-id="idle-1"]');
  await vi.waitFor(() => expect(asking() && quiet()).not.toBeNull(), WAIT);

  for (const [opener, open] of [
    [asking, "action-card"],
    [quiet, "agent-panel"],
  ] as const) {
    opener()?.focus();
    opener()?.click();
    await vi.waitFor(() => expect(one(open)).not.toBeNull(), WAIT);
    await vi.waitFor(() => expect(closeSheet()).toBeDefined(), WAIT);
    const box = closeSheet()?.getBoundingClientRect() as DOMRect;
    expect(Math.min(box.width, box.height), open).toBeGreaterThanOrEqual(43.5);
    // Inside its panel's corner, clear of the rounded edge (M11.59).
    const panel = one(open)?.getBoundingClientRect() as DOMRect;
    expect(box.top - panel.top, `${open} top`).toBeGreaterThanOrEqual(6);
    expect(panel.right - box.right, `${open} right`).toBeGreaterThanOrEqual(6);
    // Seen and pressable, not under the header or the sheet's own content.
    const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
    expect(closeSheet()?.contains(hit), open).toBe(true);
    // The sheet's heading keeps clear of it, however long a name is.
    const heading = one(open)?.querySelector("h2") as HTMLElement;
    const words = heading.getBoundingClientRect();
    const end = words.right - Number.parseFloat(getComputedStyle(heading).paddingInlineEnd);
    expect(words.top >= box.bottom || end <= box.left + 1, `${open} ${end} ${box.left}`).toBe(true);
    closeSheet()?.click();
    await vi.waitFor(() => expect(one(open)).toBeNull(), WAIT);
    await vi.waitFor(() => expect(document.activeElement, open).toBe(opener()), WAIT);
  }
});

it.each([
  ["a phone", PHONE],
  ["a short window", COMPACT],
])("lays a recording's controls and chips clear of each other on %s", async (_name, size) => {
  const made = askers(2);
  const emit = eventLog("q");
  const ids = { agentId: "other", sessionId: "session-other" };
  made.engine.add("q", [
    register(emit, "other"),
    emit("session.started", {}, ids),
    emit(
      "request.opened",
      { requestId: "other-first", kind: "permission", toolName: "Bash" },
      { ...ids, sourceId: BRIDGE_SOURCE_ID, at: 9 },
    ),
  ]);
  await appOn(made.engine, "p", size);
  const asked = () => all('[data-testid="agent-label"][data-request]');
  await vi.waitFor(() => expect(button(/^History$/u)).toBeDefined(), WAIT);
  button(/^History$/u)?.click();
  const chip = () => document.querySelector<HTMLElement>('span[title^="HISTORY"]');
  await vi.waitFor(() => expect(chip()).not.toBeNull(), WAIT);
  await vi.waitFor(() => expect(asked().length).toBeGreaterThan(0), WAIT);
  const back = () => button(/^Back to live/u);
  const shown = () =>
    [...all('[data-slot="header"] :is(button, select)'), chip(), back(), ...asked()].filter(
      (el): el is HTMLElement => (el?.getClientRects().length ?? 0) > 0,
    );
  await vi.waitFor(() => {
    const crossed = shown().flatMap((a, i, list) =>
      list.slice(i + 1).flatMap((b) => {
        const one = a.getBoundingClientRect();
        const two = b.getBoundingClientRect();
        const over =
          Math.min(one.right, two.right) - Math.max(one.left, two.left) > 1 &&
          Math.min(one.bottom, two.bottom) - Math.max(one.top, two.top) > 1;
        const name = (el: Element) => el.getAttribute("aria-label") ?? el.textContent;
        return over ? [`${name(a)} on ${name(b)}`] : [];
      }),
    );
    expect(crossed).toEqual([]);
    // "Back to live" keeps to the top of the screen (M6.09).
    expect(back()?.getBoundingClientRect().bottom).toBeLessThan(size.height / 3);
  }, WAIT);

  // An open recorded request stands over whatever the header holds under its first row.
  asked()[0]?.click();
  await vi.waitFor(() => expect(one("action-card")).not.toBeNull(), WAIT);
  const onTop = (el: Element) => {
    const box = el.getBoundingClientRect();
    return el.contains(document.elementFromPoint(box.left + box.width / 2, box.top + 2));
  };
  await vi.waitFor(() => {
    expect(onTop(one("action-card")?.querySelector("h2") as Element), "heading").toBe(true);
    expect(onTop(closeSheet() as Element), "close").toBe(true);
  }, WAIT);
});

// M11.36: under the desktop size what is opened is one sheet over the reading area, not a box with
// the list around it and its way out somewhere else.
it.each([
  ["a phone", PHONE],
  ["a small window", { width: 1024, height: 768 }],
  ["a short window", COMPACT],
])(
  "covers the reading area with the review card and the agent panel on %s",
  async (_name, size) => {
    const { engine } = askers(2);
    const emit = eventLog("p");
    const idle = { agentId: "idle-1", sessionId: "session-idle-1" };
    const more = [register(emit, "idle-1"), emit("session.started", {}, idle)];
    engine.add("p", [
      ...engine.log("p"),
      ...more.map((event, i) => ({
        ...event,
        ingestSequence: engine.log("p").length + i + 1,
        sourceEventId: `idle-${i}`,
      })),
    ]);
    await appOn(engine, "p", size);
    await vi.waitFor(() => expect(movementLabels.getSnapshot()).toHaveLength(3), WAIT);

    for (const [who, open] of [
      ["asker-1", "action-card"],
      ["idle-1", "agent-panel"],
    ] as const) {
      selectionStore.select(who);
      await vi.waitFor(() => expect(one(open)).not.toBeNull(), WAIT);
      await vi.waitFor(() => expect(closeSheet()).toBeDefined(), WAIT);
      const sheet = one(open)?.getBoundingClientRect() as DOMRect;
      expect([sheet.left, sheet.right, sheet.bottom], open).toEqual([0, size.width, size.height]);
      // Nothing of the list beside it, above it or under it.
      for (const row of rows()) {
        const box = row.getBoundingClientRect();
        if (box.height === 0) continue;
        expect(box.top, `${open} ${row.textContent}`).toBeGreaterThanOrEqual(sheet.top);
      }
      // Its way out stands in its own corner.
      const close = closeSheet()?.getBoundingClientRect() as DOMRect;
      expect(close.top, open).toBeGreaterThanOrEqual(sheet.top);
      expect(close.top - sheet.top, open).toBeLessThanOrEqual(8);
      expect(sheet.right - close.right, open).toBeLessThanOrEqual(8);
      selectionStore.select(null);
      await vi.waitFor(() => expect(one(open)).toBeNull(), WAIT);
    }
  },
);

it.each([
  ["a phone", PHONE],
  ["a small window", { width: 1024, height: 768 }],
  ["a short window", COMPACT],
])("leaves a recording's own controls in sight under an open sheet on %s", async (_name, size) => {
  const { engine } = askers(2);
  await appOn(engine, "p", size);
  await vi.waitFor(() => expect(button(/^History$/u)).toBeDefined(), WAIT);
  button(/^History$/u)?.click();
  const slider = () => document.querySelector<HTMLElement>('input[type="range"]');
  await vi.waitFor(() => expect(slider()).not.toBeNull(), WAIT);
  selectionStore.select("asker-1");
  await vi.waitFor(() => expect(one("action-card")?.dataset.readonly).toBe("true"), WAIT);
  const controls = slider()?.parentElement?.getBoundingClientRect() as DOMRect;
  const sheet = one("action-card")?.getBoundingClientRect() as DOMRect;
  expect(sheet.bottom).toBeLessThanOrEqual(controls.top);
  // It still has room to be read in.
  expect(sheet.height).toBeGreaterThan(100);
});

const wordsOf = (selector: string) => {
  const element = document.querySelector<HTMLElement>(selector);
  return element === null ? undefined : Number.parseFloat(getComputedStyle(element).fontSize);
};
// The foot of the smallest window keeps a change on one line; what to do first is read whole.
it("shows the whole of what to do first in an empty city, 480 x 360 (M11.59)", async () => {
  const engine = new FakeCityEngine();
  engine.add("p", []);
  await appOn(engine, "p", COMPACT);
  const words = () => document.querySelector<HTMLElement>('[data-testid="recent-what"]');
  await vi.waitFor(() => expect(words()?.textContent).toContain("in a project."), WAIT);
  const range = document.createRange();
  range.selectNodeContents(words() as HTMLElement);
  const cut = (words() as HTMLElement).parentElement?.getBoundingClientRect() as DOMRect;
  for (const line of range.getClientRects()) {
    expect(line.right).toBeLessThanOrEqual(Math.min(cut.right, COMPACT.width) + 1);
    expect(line.bottom).toBeLessThanOrEqual(COMPACT.height);
  }
});

const REVIEW = '[data-testid="action-card"]';
const CITY = '[data-testid="agent-label"]';

// M11.59: the review card grows with the screen as the city's labels do, and what is written in
// the city, the header and at the foot grows with the browser's own text.
it("grows the review card with the screen, as the city's cards grow", async () => {
  const { engine } = askers(1);
  await appOn(engine, "p", { width: 3840, height: 1600 });
  await vi.waitFor(() => expect(wordsOf(CITY)).toBeGreaterThan(23), WAIT);
  selectionStore.select("asker-1");
  await vi.waitFor(() => expect(wordsOf(REVIEW)).toBeDefined(), WAIT);
  expect(wordsOf(REVIEW)).toBe(wordsOf(CITY));
});

it.each([
  // [width, height, what the words over the city grow to, as far as the window has room]
  [1440, 900, 21],
  [1920, 1080, 28],
])("grows with the browser's text at 200 percent, %i x %i", async (width, height, grown) => {
  document.documentElement.style.fontSize = "200%";
  const { engine } = askers(1);
  await appOn(engine, "p", { width, height });
  await vi.waitFor(() => expect(wordsOf(CITY)).toBeGreaterThanOrEqual(grown), WAIT);
  await vi.waitFor(
    () => expect(wordsOf('[data-testid="recent-line"]')).toBeGreaterThanOrEqual(grown),
    WAIT,
  );
  const header = button(/^2 need you$/u) as HTMLElement;
  expect(Number.parseFloat(getComputedStyle(header).fontSize)).toBeGreaterThanOrEqual(grown);
  // A card's number grows with its words, so it stays inside its mark.
  const number = document.querySelector<HTMLElement>(`${CITY} [class*="number"]`) as HTMLElement;
  expect(number.getBoundingClientRect().height).toBeGreaterThanOrEqual(grown);
  selectionStore.select("asker-1");
  await vi.waitFor(() => expect(wordsOf(REVIEW)).toBe(28), WAIT);
  expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(width);
});

it("gives each camera button a ground over the city at 320 px (M11.59)", async () => {
  const { engine } = askers(1);
  await appOn(engine, "p", { width: 320, height: 640 });
  await vi.waitFor(() => expect(one("camera-controls")).not.toBeNull(), WAIT);
  const buttons = all("button", one("camera-controls") as HTMLElement);
  expect(buttons).toHaveLength(5);
  for (const control of buttons) {
    const ground = getComputedStyle(control).backgroundColor;
    expect(ground, control.getAttribute("aria-label") ?? "Reset").not.toBe("rgba(0, 0, 0, 0)");
  }
});
