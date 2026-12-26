import { Canvas, type RootState } from "@react-three/fiber";
import { StrictMode } from "react";
import { Vector3 } from "three";
import { afterEach, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";
import { loadMoment } from "../../../../../fixtures/moments/index.ts";
import { BRIDGE_SOURCE_ID } from "../../../../../packages/domain/src/reducer/attention/index.ts";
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
import { selectionStore } from "../../city/interaction/selection.ts";
import { CITY_LAYOUT } from "../../city/layout/index.ts";
import { AgentLabels, agentAnchorId } from "../../city/movement/AgentLabels.tsx";
import { movementLabels } from "../../city/movement/labels.ts";
import { projectNumber } from "../../data/identity.ts";
import { DEFAULT_PROJECT_ID, selectProject } from "../../data/project.ts";
import { cityPaletteFromTokens, resolveTokens, themeController } from "../../themes/core/index.ts";
import { createAnchorSource } from "../host/anchors.ts";
import { worldAnchors } from "../host/index.ts";
import type { OverlayProps } from "../host/types.ts";
import { getSettingsStore } from "../settings/store.ts";
import "../../styles/tokens.css";

// M11.18: the Busy recording in the real app at 1440 by 900. After every beat, nothing may lie
// over anything else, every request must be reachable and every person named. The engine is
// scripted; all data is synthetic.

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

/** Each person on screen, measured here from their own anchor, not by the code under test. */
function bodies(): Map<string, Box> {
  const found = new Map<string, Box>();
  const root = document.querySelector('[data-testid="scene-root"]') as HTMLElement;
  const origin = root.getBoundingClientRect();
  for (const { id } of movementLabels.getSnapshot()) {
    const head = worldAnchors.getAnchor(`agent:${id}`);
    if (head === undefined) continue;
    worldAnchors.setAnchor(`test:${id}`, [head[0], 0, head[2]]);
    const feet = worldAnchors.project(`test:${id}`);
    worldAnchors.removeAnchor(`test:${id}`);
    if (feet === null || !feet.visible) continue;
    // Drawn sizes in the default view (M11.16): a session 84 px tall, a helper 58.
    const helper = head[1] < 3.5;
    const x = feet.x + origin.left;
    const y = feet.y + origin.top;
    found.set(id, {
      left: x - (helper ? 15 : 24),
      top: y - (helper ? 54 : 80),
      right: x + (helper ? 15 : 24),
      bottom: y + 4,
    });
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

/** What is wrong with the screen now. */
function faults(openRequests: number) {
  const conflicts: string[] = [];
  const coveredRequests: string[] = [];
  const clippedControls: string[] = [];
  const shownCards = cards();
  const rects = shownCards.map((card) => ({
    id: card.dataset.agentId ?? "",
    card,
    box: card.getBoundingClientRect(),
  }));
  const people = bodies();
  const overflow = all("[data-overflow-id]").map((e) => e.dataset.overflowId ?? "");
  for (const [i, { id, card, box }] of rects.entries()) {
    for (const other of rects.slice(i + 1)) {
      if (overlap(box, other.box)) conflicts.push(`card ${id} over card ${other.id}`);
    }
    for (const [person, body] of people) {
      if (overlap(box, body)) conflicts.push(`card ${id} over person ${person}`);
    }
    for (const sign of signs()) {
      if (overlap(box, sign.getBoundingClientRect())) {
        conflicts.push(`card ${id} over sign ${sign.textContent}`);
      }
    }
    for (const piece of chrome()) {
      if (overlap(box, piece.getBoundingClientRect())) {
        conflicts.push(`card ${id} over ${piece.textContent?.slice(0, 30)}`);
      }
    }
    if (box.left < 0 || box.top < 0 || box.right > WIDTH || box.bottom > HEIGHT) {
      clippedControls.push(`${id} leaves the view`);
    }
    if (box.width < 44 || box.height < 44) clippedControls.push(`${id} is under 44 px`);
    // A name, a time and a project of everyday length share the card's first line.
    const head = card.querySelector("bdi");
    const project = card.querySelectorAll("bdi")[1];
    if (head && project && !head.textContent?.includes(" ")) {
      const a = head.getBoundingClientRect();
      const b = project.getBoundingClientRect();
      if (b.top >= a.bottom - 1) clippedControls.push(`${id}: the project wraps under the name`);
    }
    // Nobody in the recording has a name or a project too long for a card: all are read whole.
    for (const part of card.querySelectorAll("bdi")) {
      if (textWidth(part) > part.getBoundingClientRect().width + 0.1) {
        clippedControls.push(`${id}: "${part.textContent}" is cut off`);
      }
    }
    for (const part of card.querySelectorAll<HTMLElement>("*")) {
      const inner = part.getBoundingClientRect();
      if (inner.width > 0 && (inner.right > box.right + 1 || inner.bottom > box.bottom + 1)) {
        clippedControls.push(`${id}: ${part.textContent} runs out of its card`);
      }
    }
  }
  const requests = shownCards.filter((c) => c.dataset.request !== undefined);
  if (requests.length !== openRequests) {
    coveredRequests.push(`${requests.length} of ${openRequests} requests have a card`);
  }
  for (const card of requests) {
    const box = card.getBoundingClientRect();
    const hit = document.elementFromPoint((box.left + box.right) / 2, (box.top + box.bottom) / 2);
    if (!card.contains(hit)) coveredRequests.push(`${card.textContent} cannot be reached`);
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
  for (const bubble of all('[data-testid="quip-bubble"]').filter(shown)) {
    const box = bubble.getBoundingClientRect();
    for (const [person, body] of people) {
      if (overlap(box, body)) conflicts.push(`bubble of ${bubble.dataset.agentId} over ${person}`);
    }
  }
  const named = new Set([...rects.map((r) => r.id), ...overflow]);
  for (const row of movementLabels.getSnapshot()) {
    if (!named.has(row.id)) conflicts.push(`${row.id} is missing`);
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
  localStorage.clear();
  sessionStorage.clear();
  selectProject(DEFAULT_PROJECT_ID);
  await page.viewport(viewport.width, viewport.height);
});

it("keeps every request and person readable through the Busy minute", async () => {
  const moment = loadMoment("busy");
  const starts = Date.parse(moment.startsAt);
  // The app's clock is the recording's, moving on from the last beat.
  const real = Date.now.bind(Date);
  let beat = 0;
  let since = real();
  vi.spyOn(Date, "now").mockImplementation(() => starts + beat + (real() - since));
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
  await page.viewport(WIDTH, HEIGHT);
  const container = document.body.appendChild(document.createElement("div"));
  container.id = "root";
  view = await render(
    <StrictMode>
      <App />
    </StrictMode>,
    { container },
  );
  await vi.waitFor(() => expect(cards().length).toBeGreaterThan(3), WAIT);
  await document.fonts.ready;

  const beats = [...new Set(moment.events.map((e) => e.atMs).filter((at) => at > 0))];
  const found: string[] = [];
  let open = 0;
  let seenOpen = 0;
  for (const at of beats) {
    beat = at;
    since = real();
    const events = moment.events.filter((e) => e.atMs === at).map((e) => e.stored);
    engine.publish(...events);
    open += events.filter((e) => e.type === "request.opened").length;
    open -= events.filter(
      (e) => e.type === "request.resolved" || e.type === "request.expired",
    ).length;
    seenOpen = Math.max(seenOpen, open);
    // Sampled twice: as the news lands and once walking has begun.
    for (const wait of [250, 650]) {
      await pause(wait);
      await frame();
      await frame();
      for (const list of faults(open)) found.push(...list.map((fault) => `${at}: ${fault}`));
    }
  }
  expect(seenOpen).toBe(3);
  expect(found).toEqual([]);
});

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

it("shows the folder that tells two long namesakes apart", async () => {
  const emit = eventLog("p");
  const name = "Release preparation and regression sweep agent";
  const events = ["harbour-lights", "harbour-masts"].flatMap((folder, i) => {
    const ids = { agentId: `a${i + 1}`, sessionId: `s${i + 1}` };
    return [
      emit(
        "agent.registered",
        { sourceAgentId: ids.agentId, displayName: name, role: "dev", kind: "session" },
        ids,
      ),
      emit("session.started", { workingDirectory: `/synthetic/worktrees/${folder}` }, ids),
    ];
  });
  const engine = new FakeCityEngine();
  engine.add("p", events);
  await appOn(engine, "p");
  await vi.waitFor(() => expect(cards()).toHaveLength(2), WAIT);
  await frame();
  for (const card of cards()) {
    const part = card.querySelector("bdi") as HTMLElement;
    expect(part.textContent).toMatch(/harbour-(lights|masts)$/u);
    // All of it is on screen: nothing is clipped or swapped for an ellipsis.
    expect(part.scrollWidth, part.textContent ?? "").toBeLessThanOrEqual(part.clientWidth + 1);
    expect(part.getBoundingClientRect().right).toBeLessThanOrEqual(
      card.getBoundingClientRect().right,
    );
  }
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
  const names = [/need you$/u, /^Agents/u, /^History$/u, /^Sound$/u, /^Settings$/u];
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
  button(/need you$/u)?.click();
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
