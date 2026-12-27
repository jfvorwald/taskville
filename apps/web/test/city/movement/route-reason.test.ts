import { describe, expect, it } from "vitest";
import { loadMoment } from "../../../../../fixtures/moments/index.ts";
import { planBreaks } from "../../../src/city/breaks/plan.ts";
import { breakSpots, planInputs } from "../../../src/city/breaks/usePlan.ts";
import { createCameraRig } from "../../../src/city/interaction/cameraRig.ts";
import { createSelectionStore } from "../../../src/city/interaction/selection.ts";
import { CITY_LAYOUT } from "../../../src/city/layout/index.ts";
import { DEFAULT_ACTIVITY_AREAS } from "../../../src/city/movement/areas.ts";
import { labelRows } from "../../../src/city/movement/labels.ts";
import { buildModels } from "../../../src/city/movement/models.ts";
import {
  type BreakDestination,
  CONFIRM_MS,
  createNavigator,
  type NavIntent,
  type Navigator,
} from "../../../src/city/movement/navigator.ts";
import { silhouettes } from "../../../src/city/movement/silhouette.ts";
import { rebuildPresentation } from "../../../src/city/runtime/rebuild.ts";
import { createDataStore } from "../../../src/data/store.ts";
import { pixelsOf, screenOf, shared } from "../layout/drawnRobot.ts";

// M11.16: a walk has a visible reason, a new destination must survive 350 ms, a request stops
// the walk where it can safely stand, and nothing moves the camera. The Everyday recording is
// synthetic. Times are the recording's; the navigator is only ever given those clocks.

const L = CITY_LAYOUT;
const moment = loadMoment("everyday");
const PROJECT = moment.projects[0]?.id as string;
const AREAS = L.areas.map(({ id }) => id);
const ID = "claude-code:f1100000-0000-4000-8000-000000000001";
const HELPER = `${ID}:ridge-scout`;
const FRAME_MS = 50;

type Point = { x: number; z: number };

const dist = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.z - b.z);
const at = (nav: Navigator, id: string) => {
  const a = nav.get(id);
  if (!a) throw new Error(`no agent ${id}`);
  const walking = a.state === "walking" || a.state === "arriving" || a.state === "departing";
  return { x: a.x, z: a.z, heading: a.heading, walking, toward: a.toward, state: a.state };
};
const slot = (id: string) => {
  const s = L.slots.find((x) => x.id === id);
  if (!s) throw new Error(`no slot ${id}`);
  return s;
};

/** The breaks the city would have people on at `ms`, over every project it shows. */
function breaksAt(ms: number, from: typeof moment) {
  const now = Date.parse(from.startsAt) + ms;
  const shown = from.projects.map(({ id }) => {
    const state = from.stateAt(ms)[id];
    if (!state) throw new Error("no project");
    const store = createDataStore({ now: () => now });
    store.getState().reset(id);
    store.getState().applySnapshotState(state);
    const { agents, attention } = store.getState();
    return { state, agents, attention };
  });
  const plan = planBreaks(
    planInputs({
      now,
      enabled: true,
      night: false,
      layout: L,
      agents: shown.flatMap(({ agents }) => agents),
      activity: Object.assign({}, ...shown.map(({ state }) => state.activity)),
      attention: shown.flatMap(({ attention }) => attention),
      sessions: Object.assign({}, ...shown.map(({ state }) => state.sessions)),
    }),
  );
  return { breaks: plan.agents, breakSpots: breakSpots(plan, L) };
}

/** What the city would ask of its navigator at `ms` of the recording. */
function intentsAt(
  ms: number,
  project = PROJECT,
  from = moment,
  breaks?: ReturnType<typeof breaksAt>,
): NavIntent[] {
  const state = from.stateAt(ms)[project];
  if (!state) throw new Error("no project");
  const store = createDataStore({ now: () => Date.parse(from.startsAt) + ms });
  store.getState().reset(project);
  store.getState().applySnapshotState(state);
  const { agents, attention } = store.getState();
  return buildModels(
    {
      agents,
      attention,
      activity: state.activity,
      sessions: state.sessions,
      toolCalls: state.toolCalls,
      tasks: state.tasks,
      teams: state.teams,
      ...breaks,
    },
    DEFAULT_ACTIVITY_AREAS,
    () => ({ x: 0, y: 0, z: 0, heading: 0 }),
  ).intents;
}

interface Recording {
  reducedMotion?: boolean;
  intents?: (ms: number) => NavIntent[];
  from?: ReturnType<typeof loadMoment>;
}

/** The city shows every project of the recording at once. */
const everyProject = (ms: number) => moment.projects.flatMap(({ id }) => intentsAt(ms, id));

// The request's ring on the ground, and the pixels of a robot that asks.
const RING_M = [1.24, 1.42] as const;
const ring = (() => {
  const [origin, east, south] = [screenOf(0, 0), screenOf(1, 0), screenOf(0, 1)];
  const [a, b] = [east.x - origin.x, south.x - origin.x];
  const [c, d] = [east.y - origin.y, south.y - origin.y];
  const pixels: string[] = [];
  for (let y = -40; y <= 40; y++) {
    for (let x = -60; x <= 60; x++) {
      const det = a * d - b * c;
      const r = Math.hypot(
        (d * (x + 0.5) - b * (y + 0.5)) / det,
        (a * (y + 0.5) - c * (x + 0.5)) / det,
      );
      if (r >= RING_M[0] && r <= RING_M[1]) pixels.push(`${x},${y}`);
    }
  }
  return pixels;
})();
const WORK = { workshop: "workshop", test_lab: "testLab", archives: "archives" } as const;

/** Plays the recording into a fresh navigator, in 50 ms frames. */
function recording({ intents = intentsAt, from = moment, ...options }: Recording = {}) {
  const nav = createNavigator({ confirmMs: CONFIRM_MS, ...options });
  nav.sync(intents(0), { place: true });
  nav.tick(0);
  let now = 0;
  const changes = [...new Set(from.events.map((e) => e.atMs))].filter((t) => t > 0);
  const to = (ms: number) => {
    while (now < ms) {
      const next = Math.min(ms, now + FRAME_MS, ...changes.filter((t) => t > now));
      now = next;
      // The frame draws the walk up to now, then the events of this moment arrive.
      nav.tick(now);
      if (changes.includes(now)) nav.sync(intents(now));
    }
  };
  return { nav, to, clock: () => now };
}

/** The workstation the walker holds, which must be in `area`. */
function own(nav: Navigator, area: string): string {
  const id = nav.get(ID)?.slotId ?? "none";
  expect(id.split(":")[0]).toBe(area);
  return id;
}

/** Distance from `p` to the polyline through `points`. */
function offLine(p: Point, points: readonly Point[]): number {
  let best = Number.POSITIVE_INFINITY;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1] as Point;
    const b = points[i] as Point;
    const length = (b.x - a.x) ** 2 + (b.z - a.z) ** 2;
    const t = length === 0 ? 0 : ((p.x - a.x) * (b.x - a.x) + (p.z - a.z) * (b.z - a.z)) / length;
    const k = Math.max(0, Math.min(1, t));
    best = Math.min(best, Math.hypot(a.x + (b.x - a.x) * k - p.x, a.z + (b.z - a.z) * k - p.z));
  }
  return best;
}

const inBuilding = (p: Point) =>
  L.areas.some(
    ({ footprint: f }) => Math.abs(p.x - f.cx) < f.halfX && Math.abs(p.z - f.cz) < f.halfZ,
  );

const work = (id: string, area: NavIntent["area"], extra: Partial<NavIntent> = {}): NavIntent => ({
  id,
  area,
  rest: "working",
  ...extra,
});

/** A navigator on its own clock, for the cases the recording does not hold. */
function bench(intents: NavIntent[]) {
  const nav = createNavigator({ confirmMs: CONFIRM_MS });
  nav.sync(intents, { place: true });
  nav.tick(0);
  let now = 0;
  const run = (ms: number, each?: () => void) => {
    const end = now + ms;
    while (now < end) {
      now = Math.min(end, now + FRAME_MS);
      nav.tick(now);
      each?.();
    }
  };
  return { nav, run, clock: () => now };
}

describe("the Everyday walk", () => {
  it("a new request stops the trip without panning the camera", () => {
    const camera = createCameraRig();
    const selection = createSelectionStore();
    const viewBefore = camera.getSnapshot();
    const { nav, to } = recording();

    // 00:02: leaving Dispatch for Archives, with the reason on show.
    to(2_000);
    expect(at(nav, ID)).toMatchObject({ walking: true, toward: "archives" });
    expect(nav.route(ID)?.at(-1)).toMatchObject({ x: slot(own(nav, "archives")).x });
    // A Read was recorded; the test run is inferred from a command.
    expect(nav.get(ID)?.guessed).toBe(false);
    // 00:19: there, reading; the line is gone.
    to(19_000);
    expect(at(nav, ID)).toMatchObject({ walking: false, toward: null, state: "working" });
    expect(nav.route(ID)).toBeNull();
    // 00:21: the guess of a test run has not yet lasted 350 ms.
    to(21_000);
    expect(dist(at(nav, ID), slot(own(nav, "archives")))).toBeLessThan(1e-6);
    // 00:24: well on the way to Test Lab when the request arrives.
    to(23_999);
    expect(at(nav, ID)).toMatchObject({ walking: true, toward: "test_lab" });
    expect(nav.get(ID)?.guessed).toBe(true);
    const planned = [at(nav, ID), ...(nav.route(ID) ?? [])];
    to(24_000);
    const at24 = at(nav, ID);
    expect(at24.toward).not.toBe("test_lab");
    expect(nav.route(ID)).toBeNull();
    // Nobody stands on this edge, so the nearest safe point is where it is.
    const safePoint = { x: at24.x, z: at24.z };
    expect(offLine(safePoint, planned)).toBeLessThan(0.35);
    expect(inBuilding(safePoint)).toBe(false);

    selection.select(HELPER);
    to(29_500);
    const at29500 = at(nav, ID);
    expect([at29500.walking, { x: at29500.x, z: at29500.z }, camera.getSnapshot()]).toEqual([
      false,
      safePoint,
      viewBefore,
    ]);
  });

  // Legs and ring included. Its helper is drawn by the crew layer, not from these positions.
  it("has no standing robot over the one that asks, as drawn", () => {
    const { nav, to } = recording({ intents: everyProject });
    const covered: string[] = [];
    for (let ms = 24_000; ms <= 29_500; ms += 100) {
      to(ms);
      const me = nav.get(ID);
      if (!me) throw new Error("no walker");
      const mine = new Set([...pixelsOf(me.heading, [{ asking: true }]), ...ring]);
      const at = screenOf(me.x, me.z);
      for (const other of nav.list()) {
        if (other.id === ID || other.id === HELPER || other.onTheWay || other.gone) continue;
        const work = WORK[other.slotId?.split(":")[0] as keyof typeof WORK];
        const theirs = pixelsOf(other.heading, work ? [{}, { work }] : [{}]);
        const to_ = screenOf(other.x, other.z);
        const pixels = shared(mine, theirs, to_.x - at.x, to_.y - at.y);
        if (pixels > 0) covered.push(`${ms} ${other.slotId ?? other.id} ${pixels}px`);
      }
    }
    expect(covered).toEqual([]);
  });

  it("goes on from where it stands once the request is answered", () => {
    const { nav, to, clock } = recording();
    to(29_500);
    const held = at(nav, ID);
    const answered = intentsAt(29_500).map((i) => (i.id === ID ? { ...i, hold: false } : i));
    nav.sync(answered);
    let previous: Point = held;
    let worst = 0;
    for (let t = clock() + FRAME_MS; t <= 60_000; t += FRAME_MS) {
      nav.tick(t);
      const now = at(nav, ID);
      worst = Math.max(worst, dist(previous, now));
      expect(inBuilding(now)).toBe(false);
      previous = now;
    }
    expect(worst).toBeLessThan((1.6 * FRAME_MS) / 1000 + 0.05);
    expect(dist(previous, slot(own(nav, "test_lab")))).toBeLessThan(1e-6);
  });

  it("gives the same positions when the same clocks are replayed", () => {
    const play = () => {
      const { nav, to } = recording();
      const seen: unknown[] = [];
      for (const t of [2_000, 19_000, 21_000, 24_000, 29_500, 60_000]) {
        to(t);
        seen.push(nav.list().map((a) => ({ ...a })));
      }
      return seen;
    };
    expect(play()).toEqual(play());
  });

  it("with reduced motion stands still at the request, without a trip", () => {
    const { nav, to } = recording({ reducedMotion: true });
    to(19_000);
    expect(dist(at(nav, ID), slot(own(nav, "archives")))).toBeLessThan(1e-6);
    to(29_500);
    expect(at(nav, ID)).toMatchObject({ walking: false, toward: null, state: "stuck" });
    expect(nav.route(ID)).toBeNull();
  });
});

// Requests are the one thing that must never cover each other (M11.24). The page may hear of
// either project first, and that decides who stands where.
describe.each([
  ["everyday", "as recorded"],
  ["everyday", "the other project first"],
  ["busy", "as recorded"],
  ["busy", "the other project first"],
] as const)("everyone who asks in the %s minute, %s", (name, order) => {
  it("shows its head, raised hand and ring, as drawn", { timeout: 60_000 }, () => {
    const from = loadMoment(name);
    const projects = order === "as recorded" ? from.projects : [...from.projects].reverse();
    // With the breaks the app plans: the Busy minute opens with one of its askers at the bar.
    const intents = (ms: number) => {
      const breaks = breaksAt(ms, from);
      return projects.flatMap(({ id }) => intentsAt(ms, id, from, breaks));
    };
    const { nav, to } = recording({ intents, from });
    const covered = new Map<string, number>();
    for (let ms = 0; ms <= 60_000; ms += 250) {
      to(ms);
      const holds = new Set(intents(ms).flatMap(({ id, hold }) => (hold ? [id] : [])));
      for (const [pair, px] of askersCovered(nav, holds)) {
        covered.set(`${pair}: from ${ms}`, covered.get(`${pair}: from ${ms}`) ?? px);
      }
    }
    expect(firstOfEach(covered)).toEqual([]);
  });
});

// Whoever has no workstation waits on the plaza, and any of them may ask next.
it.each([2, 5])("%i who ask from the plaza never cover each other", (n) => {
  const intents = Array.from({ length: n }, (_, i): NavIntent => ({ id: `p${i}`, area: null }));
  const { nav, run } = bench(intents);
  nav.sync(intents.map((intent) => ({ ...intent, hold: true })));
  run(8_000);
  expect([...askersCovered(nav, new Set(intents.map(({ id }) => id)))]).toEqual([]);
});

// A break names a plaza point, and whoever takes it may be asked for there.
it.each([0, 1, 2, 3, 4, 5, 6, 7, 8])(
  "a break at plaza point %i puts nobody over or under another who waits there",
  (index) => {
    const intents: NavIntent[] = [
      { id: "p0", area: null },
      { id: "p1", area: null },
      { id: "p2", area: null },
      { id: "q", area: null, breakSpot: { kind: "plaza", index } },
    ];
    const { nav, run } = bench(intents);
    run(20_000);
    nav.sync(intents.map((intent) => ({ ...intent, hold: true })));
    run(8_000);
    expect([...askersCovered(nav, new Set(intents.map(({ id }) => id)))]).toEqual([]);
  },
);

// The request may come to someone who has long stood: at a desk, or anywhere in a line.
it.each(L.areas.map(({ id }) => id))(
  "any two of eight at %s who ask stay clear of each other",
  (area) => {
    const covered: string[] = [];
    for (let i = 0; i < 8; i++) {
      for (let j = i + 1; j < 8; j++) {
        const intents = Array.from({ length: 8 }, (_, n) => work(`w${n}`, area));
        const { nav, run } = bench(intents);
        const asked = (...who: number[]) =>
          intents.map((intent, n) => ({ ...intent, hold: who.includes(n) }));
        nav.sync(asked(i));
        run(8_000);
        nav.sync(asked(i, j));
        run(8_000);
        const holds = new Set([`w${i}`, `w${j}`]);
        for (const [pair, px] of askersCovered(nav, holds)) {
          if (pair.includes("(asks)")) covered.push(`${i} then ${j}: ${pair}, ${px} px`);
        }
      }
    }
    expect(covered).toEqual([]);
  },
);

// Nor is it left with its head behind a desk, where the line stands.
it.each(L.areas.map(({ id }) => id))("one of eight at %s who asks shows its head", (area) => {
  const hidden: number[] = [];
  for (let i = 0; i < 8; i++) {
    const intents = Array.from({ length: 8 }, (_, n) => work(`w${n}`, area));
    const { nav, run } = bench(intents);
    nav.sync(intents.map((intent, n) => ({ ...intent, hold: n === i })));
    run(8_000);
    const asker = nav.get(`w${i}`);
    if (!asker) throw new Error("no asker");
    const behind = nav
      .list()
      .filter((o) => o !== asker && o.slotId !== null && o.x + o.z > asker.x + asker.z)
      .some((o) => silhouettes(L).hides(asker, o, false).head);
    if (behind) hidden.push(i);
  }
  expect(hidden).toEqual([]);
});

it.each(AREAS)("askers at %s who others walk up to settle, clear of each other", (area) => {
  const all = Array.from({ length: 8 }, (_, n) => work(`w${n}`, area));
  const early = all.map((intent, n) => (n < 4 ? intent : { ...intent, area: null }));
  const { nav, run } = bench(early);
  run(20_000);
  const asked = (from: NavIntent[]) => from.map((intent, n) => ({ ...intent, hold: n < 4 }));
  nav.sync(asked(early));
  run(8_000);
  nav.sync(asked(all));
  run(40_000);
  const place = () => nav.list().map((a) => [a.id, a.x, a.z]);
  const settled = place();
  run(20_000);
  expect(place()).toEqual(settled);
  const holds = new Set(["w0", "w1", "w2", "w3"]);
  expect([...askersCovered(nav, holds)].filter(([pair]) => pair.includes("(asks)"))).toEqual([]);
});

// Stepping out to be seen does not give the place up.
it("goes back to its place in line once it is answered", () => {
  const intents = Array.from({ length: 8 }, (_, n) => work(`w${n}`, "workshop"));
  const { nav, run } = bench(intents);
  const where = () => nav.list().map((a) => [a.id, a.x, a.z, a.queued, a.slotId]);
  const before = where();
  const asked = intents.map((intent, n) => ({ ...intent, hold: n === 5 || n === 6 }));
  nav.sync(asked);
  run(8_000);
  expect(where()).not.toEqual(before);
  nav.sync(intents);
  run(12_000);
  expect(where()).toEqual(before);
});

/** Who standing at a desk hides the head of `id`. */
function overHead(nav: Navigator, id: string): string[] {
  const asker = nav.get(id);
  if (!asker) throw new Error(`no agent ${id}`);
  return nav
    .list()
    .filter((o) => o !== asker && o.slotId !== null && !o.onTheWay)
    .filter((o) => o.x + o.z > asker.x + asker.z && silhouettes(L).hides(asker, o, false).head)
    .map((o) => o.id);
}

/** One at every desk of the city, but for those `skip` leaves empty. */
const everyDesk = (skip?: string) =>
  AREAS.filter((area) => area !== skip).flatMap((area) =>
    Array.from({ length: 3 }, (_, n) => work(`${area}${n}`, area)),
  );

// A break keeps the desk, and it may be asked for on the plaza.
it.each([0, 1, 2, 3, 4, 5, 6, 7, 8])(
  "a break at plaza point %i asks with its head in view, and keeps its desk",
  (index) => {
    const hidden: string[] = [];
    for (const area of AREAS) {
      const others = everyDesk(area);
      const me = work("q", area, { rest: "waiting", breakSpot: { kind: "plaza", index } });
      const { nav, run } = bench([...others, me]);
      run(30_000);
      const desk = nav.get("q")?.slotId;
      nav.sync([...others, { ...me, hold: true }]);
      run(8_000);
      hidden.push(...overHead(nav, "q").map((o) => `${area}: by ${o}`));
      expect(nav.get("q")?.slotId).toBe(desk);
      nav.sync([...others, work("q", area)]);
      run(30_000);
      const back = nav.get("q");
      const seat = slot(back?.slotId ?? "none");
      expect(dist(back as Point, seat)).toBeLessThan(0.01);
    }
    expect(hidden).toEqual([]);
  },
);

// It stepped aside, so the point it left is free to take.
it("does not walk back through one who has taken its plaza point meanwhile", () => {
  const through: string[] = [];
  let taken = 0;
  for (const area of AREAS) {
    for (let index = 0; index < 9; index++) {
      const breakSpot = { kind: "plaza", index } as const;
      const others = everyDesk(area);
      const me = work("q", area, { rest: "waiting", breakSpot });
      const { nav, run } = bench([...others, me]);
      run(30_000);
      const left = at(nav, "q");
      nav.sync([...others, { ...me, hold: true }]);
      run(8_000);
      if (dist(at(nav, "q"), left) < 0.01) continue;
      const next = work("x", "workshop", { rest: "waiting", breakSpot });
      nav.sync([...others, { ...me, hold: true }, next]);
      run(40_000);
      if (dist(at(nav, "x"), left) > 0.01) continue;
      taken++;
      nav.sync([...others, work("q", area), next]);
      let nearest = Number.POSITIVE_INFINITY;
      for (let i = 0; i < 600; i++) {
        run(FRAME_MS);
        nearest = Math.min(nearest, dist(at(nav, "q"), at(nav, "x")));
      }
      if (nearest < 0.3) through.push(`${area} ${index}: ${nearest.toFixed(2)} m`);
    }
  }
  expect(taken).toBeGreaterThan(0);
  expect(through).toEqual([]);
});

// Stepping aside gives a plaza point up: whoever was denied it for a break takes it then, with no
// new intent.
it.each(["asked where it stands", "seen to be hidden on an arrival"])(
  "gives a freed break spot to the one denied it: %s",
  (when) => {
    const index = 1;
    const node = L.graph.nodes.filter((n) => n.kind === "plaza")[index] as Point;
    const late = when !== "asked where it stands";
    const desks = everyDesk("review");
    const before = late ? desks.map((intent) => ({ ...intent, area: null })) : desks;
    const onBreak = (id: string, extra: Partial<NavIntent> = {}) =>
      work(id, "review", { rest: "waiting", breakSpot: { kind: "plaza", index }, ...extra });
    // With the desks still on their way, only two others wait on the plaza.
    const others = late ? before.slice(0, 0) : before;
    const { nav, run } = bench([...others, onBreak("q"), onBreak("r")]);
    run(30_000);
    expect(dist(nav.get("q") as Point, node)).toBeLessThan(0.01);
    expect(dist(nav.get("r") as Point, node)).toBeGreaterThan(1);
    nav.sync([...others, onBreak("q", { hold: true }), onBreak("r")]);
    run(8_000);
    if (late) nav.sync([...desks, onBreak("q", { hold: true }), onBreak("r")]);
    run(60_000);
    expect(dist(nav.get("q") as Point, node)).toBeGreaterThan(0.5);
    expect(dist(nav.get("r") as Point, node)).toBeLessThan(0.01);
  },
);

// The desk in front may still be on its way when the request comes: it arrives afterwards, and
// nothing in the store changes then.
describe.each([false, true])(
  "one who asks before the others arrive, reduced motion %s",
  (still) => {
    it.each(AREAS)("at %s comes to show its head, and then stands still", (area) => {
      const hidden: string[] = [];
      for (let i = 0; i < 4; i++) {
        const all = Array.from({ length: 6 }, (_, n) => work(`w${n}`, area));
        const early = all.map((intent, n) => (n <= i ? intent : { ...intent, area: null }));
        const { nav, run } = bench(early);
        nav.setReducedMotion(still);
        run(20_000);
        const asked = (from: NavIntent[]) =>
          from.map((intent, n) => ({ ...intent, hold: n === i }));
        nav.sync(asked(early));
        run(8_000);
        nav.sync(asked(all));
        run(40_000);
        hidden.push(...overHead(nav, `w${i}`).map((o) => `${i} by ${o}`));
        const place = () => nav.list().map((a) => [a.id, a.x, a.z]);
        const settled = place();
        run(20_000);
        expect(place()).toEqual(settled);
      }
      expect(hidden).toEqual([]);
    });
  },
);

/** What is hidden of each asker's head, raised hand and ring, as drawn, by whom. */
function askersCovered(nav: Navigator, holds: ReadonlySet<string>): Map<string, number> {
  // The head and the raised hand: everything it draws above its shoulders.
  const upper = (heading: number) =>
    [...pixelsOf(heading, [{ asking: true }])].filter((p) => Number(p.split(",")[1]) < -30);
  const covered = new Map<string, number>();
  const here = nav.list().filter((a) => !a.gone);
  for (const asker of here.filter(({ id }) => holds.has(id))) {
    const at = screenOf(asker.x, asker.z);
    for (const other of here) {
      // The crew layer draws a helper beside its parent, not where the navigator has it.
      if (other.id === asker.id || other.id.includes(":h") || other.id.includes("scout")) continue;
      const asks = holds.has(other.id);
      if (!asks && (other.onTheWay || other.queued)) continue;
      const by = screenOf(other.x, other.z);
      const [dx, dy] = [by.x - at.x, by.y - at.y];
      const work = WORK[other.slotId?.split(":")[0] as keyof typeof WORK];
      const theirs = pixelsOf(
        other.heading,
        asks ? [{ asking: true }] : work ? [{}, { work }] : [{}],
      );
      // Whoever stands nearer the viewer is drawn over the other; the ring is on the ground.
      const front = dy > 0 ? shared(new Set(upper(asker.heading)), theirs, dx, dy) : 0;
      const under = asks
        ? shared(new Set(ring.filter((p) => Number(p.split(",")[1]) < dy)), theirs, dx, dy)
        : 0;
      if (front + under === 0) continue;
      covered.set(
        `${asker.id.slice(-4)} under ${other.id.slice(-4)}${asks ? " (asks)" : ""}`,
        front + under,
      );
    }
  }
  return covered;
}

/** The first moment of each pair, with how much is hidden there. */
function firstOfEach(covered: ReadonlyMap<string, number>): string[] {
  const seen = new Set<string>();
  return [...covered].flatMap(([key, px]) => {
    const pair = key.slice(0, key.indexOf(": from"));
    if (seen.has(pair)) return [];
    seen.add(pair);
    return [`${key}, ${px} px`];
  });
}

describe("a request stops clear of the workstations", () => {
  // Nobody stands at any of these places when the request arrives.
  it.each([
    ["workshop", "archives", 6_500],
    ["workshop", "dispatch", 5_000],
    ["dispatch", "review", 15_500],
  ] as const)("on the way from %s to %s leaves every place free on screen", (from, to, ms) => {
    const { nav, run } = bench([work("a", from)]);
    nav.sync([work("a", to)]);
    run(ms);
    expect(at(nav, "a").walking).toBe(true);
    nav.sync([work("a", to, { hold: true })]);
    run(8_000);
    const stopped = nav.get("a");
    if (!stopped) throw new Error("no agent a");
    expect(at(nav, "a").walking).toBe(false);
    const covers = silhouettes(L);
    const covered = L.slots.filter((s) => s.id !== stopped.slotId && covers(stopped, s, true));
    expect(covered.map((s) => s.id)).toEqual([]);
  });

  // Every point still ahead on these streets lies over someone or over a place.
  it.each([
    ["a step back off a free place", "test_lab", "archives", 9_250, null],
    ["a step aside off a free place", "workshop", "archives", 5_000, null],
    ["a step aside off someone standing", "review", "workshop", 19_000, "dispatch"],
  ] as const)("takes %s on its feet, without a jump", (kind, from, to, ms, standing) => {
    const others = standing === null ? [] : [work("b", standing)];
    const { nav, run } = bench([work("a", from), ...others]);
    nav.sync([work("a", to), ...others]);
    run(ms);
    const asked = at(nav, "a");
    expect(asked.walking).toBe(true);
    nav.sync([work("a", to, { hold: true }), ...others]);
    let previous: Point = asked;
    let worst = 0;
    // A pause before it steps would be drawn facing the viewer.
    run(FRAME_MS);
    previous = at(nav, "a");
    expect(dist(asked, previous)).toBeGreaterThan(0.01);
    run(8_000, () => {
      const now = at(nav, "a");
      worst = Math.max(worst, dist(previous, now));
      // The walk cycle has no side step: it backs off as it faces, or turns and walks there.
      const [dx, dz] = [now.x - previous.x, now.z - previous.z];
      const sideways = dx * Math.cos(now.heading) - dz * Math.sin(now.heading);
      expect(Math.abs(sideways)).toBeLessThan(0.02);
      if (kind.includes("back")) expect(now.heading).toBeCloseTo(asked.heading);
      expect(inBuilding(now)).toBe(false);
      previous = now;
    });
    const stopped = nav.get("a");
    if (!stopped) throw new Error("no agent a");
    const covers = silhouettes(L);
    const covered = L.slots.filter((s) => s.id !== stopped.slotId && covers(stopped, s, true));
    expect(covered.map((s) => s.id)).toEqual([]);
    const other = nav.get("b");
    if (other) expect(covers(stopped, other, true)).toBe(false);
    expect(worst).toBeLessThan(0.13);
    expect(dist(asked, previous)).toBeLessThanOrEqual(1.5);
    expect(at(nav, "a").walking).toBe(false);
  });
});

// Every point it can reach is under somebody or on a place: the stop choice does what it can.
describe("a request on a full street", () => {
  // The first point ahead, which it used to take, hid more than 1,000 px above its hips.
  it.each([8_500, 11_250])("asked %i ms into the walk past two testers, stays in view", (ms) => {
    const testers = [work("t0", "test_lab"), work("t1", "test_lab")];
    const { nav, run } = bench([...testers, work("a", "archives")]);
    nav.sync([...testers, work("a", "test_lab")]);
    run(ms);
    expect(at(nav, "a").walking).toBe(true);
    nav.sync([...testers, work("a", "test_lab", { hold: true })]);
    run(8_000);
    const me = at(nav, "a");
    expect(me.walking).toBe(false);
    // Above its hips: head, chest and the raised hand.
    const upper = new Set(
      [...pixelsOf(me.heading, [{ asking: true }])].filter((p) => Number(p.split(",")[1]) < -30),
    );
    const from = screenOf(me.x, me.z);
    const hidden = testers.map(({ id }) => {
      const other = at(nav, id);
      const to = screenOf(other.x, other.z);
      const theirs = pixelsOf(other.heading, [{}, { work: "testLab" }]);
      return shared(upper, theirs, to.x - from.x, to.y - from.y);
    });
    expect(hidden.reduce((sum, px) => sum + px, 0)).toBeLessThan(100);
  });
});

// Clear of another's body is not enough: its own legs and ring have to be seen too.
it("stops where nobody standing hides its head, legs or ring", () => {
  const other = work("b", "workshop");
  const { nav, run } = bench([work("a", "dispatch"), other]);
  nav.sync([work("a", "test_lab"), other]);
  run(6_000);
  expect(at(nav, "a").walking).toBe(true);
  nav.sync([work("a", "test_lab", { hold: true }), other]);
  run(9_000);
  const [a, b] = [nav.get("a"), nav.get("b")];
  if (!a || !b) throw new Error("no agents");
  expect(silhouettes(L).hides(a, b, false)).toEqual({ head: false, area: 0 });
});

// The crew layer draws a helper by its parent, not where the navigator has it.
it.each([
  ["its parent is there", ["b"]],
  ["its parent has left", []],
])("stands clear of a helper where it is drawn, when %s", (_, parents) => {
  const stopOf = (drawn?: { x: number; z: number }) => {
    const nav = createNavigator({
      confirmMs: CONFIRM_MS,
      drawnAt: (id) => (id === "b:h" ? drawn : undefined),
    });
    const others = [
      ...parents.map((id) => work(id, "review")),
      work("b:h", "review", { parentId: "b" }),
    ];
    nav.sync([work("a", "dispatch"), ...others], { place: true });
    nav.tick(0);
    nav.sync([work("a", "test_lab"), ...others]);
    let now = 0;
    for (; now < 3_000; now += FRAME_MS) nav.tick(now);
    nav.sync([work("a", "test_lab", { hold: true }), ...others]);
    for (; now < 12_000; now += FRAME_MS) nav.tick(now);
    const a = nav.get("a");
    if (!a) throw new Error("no agent a");
    return { x: a.x, z: a.z };
  };
  const free = stopOf();
  const stop = stopOf(free);
  expect(dist(stop, free)).toBeGreaterThanOrEqual(0.69);
  expect(silhouettes(L)(stop, free, false)).toBe(false);
});

/** One that asks on the plaza, and a helper drawn where `helperAt` says. */
function askerAndHelper(helperAt: (asker: Point, now: number) => Point) {
  let drawn: Point | undefined;
  const nav = createNavigator({
    confirmMs: CONFIRM_MS,
    drawnAt: (id) => (id === "b:h" ? drawn : undefined),
  });
  const intents = [work("a", null, { hold: true }), work("b:h", "review", { parentId: "b" })];
  nav.sync(intents, { place: true });
  const start = at(nav, "a");
  const states: string[] = [];
  for (let now = 0; now <= 20_000; now += FRAME_MS) {
    drawn = helperAt(start, now);
    // The store says something else now and then, but nothing after the helper has set out.
    if (now === 1_000) nav.sync(intents);
    nav.tick(now);
    if (now > 15_000) states.push(at(nav, "a").state);
  }
  return { start, end: at(nav, "a"), helper: drawn as Point, states: [...new Set(states)] };
}
/** The ground point drawn `dx`, `dy` px from `from`. */
function drawnFrom(from: Point, dx: number, dy: number): Point {
  const [o, e, s] = [screenOf(0, 0), screenOf(1, 0), screenOf(0, 1)];
  const [a, b, c, d] = [e.x - o.x, s.x - o.x, e.y - o.y, s.y - o.y];
  const det = a * d - b * c;
  return { x: from.x + (d * dx - b * dy) / det, z: from.z + (a * dy - c * dx) / det };
}

it("moves off when only its raised hand is hidden, and then stands still", () => {
  // Too far aside to lie over its body, near enough to hide the hand.
  const { start, end, helper, states } = askerAndHelper((asker) => drawnFrom(asker, 45, 40));
  expect(silhouettes(L).hides(start, helper, false).head).toBe(true);
  expect(silhouettes(L).hides(end, helper, false).head).toBe(false);
  expect(states).toEqual(["stuck"]);
});

it("moves off when a helper comes to stand in front of it, with no new intent", () => {
  const { start, end, helper, states } = askerAndHelper((asker, now) =>
    drawnFrom(asker, 0, 30 + Math.max(0, 8_000 - now) / 10),
  );
  expect(silhouettes(L).hides(start, helper, false).head).toBe(true);
  expect(silhouettes(L).hides(end, helper, false).head).toBe(false);
  expect(states).toEqual(["stuck"]);
});

describe("how sure a destination is, across a request", () => {
  // The walk to the Archives is interrupted; the Test Lab arrives with the request or during it.
  it.each([
    ["an inferred Test Lab, with the request", false, true, false],
    ["a recorded Test Lab, with the request", true, false, false],
    ["an inferred Test Lab, during the request", false, true, true],
    ["a recorded Test Lab, during the request", true, false, true],
  ] as const)("keeps each walk's own: %s", (_, walkGuessed, nextGuessed, later) => {
    const { nav, run } = bench([work("a", "workshop")]);
    nav.sync([work("a", "archives", { guessed: walkGuessed })]);
    run(2_000);
    expect(at(nav, "a").walking).toBe(true);
    const next = work("a", "test_lab", { guessed: nextGuessed, hold: true });
    if (later) {
      nav.sync([work("a", "archives", { guessed: walkGuessed, hold: true })]);
      run(1_000);
    }
    nav.sync([next]);
    run(3_000);
    expect(nav.get("a")).toMatchObject({ stoppedToward: "archives", guessed: walkGuessed });
    // Answered, with no activity that names a place.
    nav.sync([work("a", null)]);
    run(2_000);
    expect(nav.get("a")).toMatchObject({ toward: "test_lab", guessed: nextGuessed });
  });
});

describe("a new destination", () => {
  it("waits 350 ms before the trip, and merges quicker changes where the agent is", () => {
    const { nav, run } = bench([work("a", "archives")]);
    const home = slot("archives:0");
    for (const area of ["workshop", "review", "workshop", "test_lab"] as const) {
      nav.sync([work("a", area)]);
      run(300);
      expect(dist(at(nav, "a"), home)).toBeLessThan(1e-6);
    }
    // The destination it stayed on has now lasted: the slot is taken and the trip starts.
    run(100);
    expect(nav.get("a")?.slotId).toBe("test_lab:0");
    expect(at(nav, "a")).toMatchObject({ walking: true, toward: "test_lab" });
  });

  it("moved on the way holds at the street position, then replans from there", () => {
    const { nav, run } = bench([work("a", "archives")]);
    nav.sync([work("a", "workshop")]);
    run(4_000);
    const there = at(nav, "a");
    expect(there.walking).toBe(true);
    nav.sync([work("a", "test_lab")]);
    run(300);
    expect(dist(at(nav, "a"), there)).toBeLessThan(1e-6);
    expect(nav.route("a")).toBeNull();
    let previous: Point = there;
    let worst = 0;
    run(60_000, () => {
      const now = at(nav, "a");
      worst = Math.max(worst, dist(previous, now));
      previous = now;
    });
    expect(worst).toBeLessThan(0.3);
    expect(dist(previous, slot("test_lab:0"))).toBeLessThan(1e-6);
  });

  it("that flaps back at once keeps the workstation and the walk", () => {
    const { nav, run } = bench([work("a", "workshop")]);
    nav.sync([work("a", "archives")]);
    nav.sync([work("a", "workshop")]);
    nav.sync([work("a", "workshop"), work("b", "workshop")]);
    run(1_000);
    expect(nav.get("a")?.slotId).toBe("workshop:0");
    expect(dist(at(nav, "a"), slot("workshop:0"))).toBeLessThan(1e-6);
  });

  it("is not on its way while the new destination is pending", () => {
    const { nav, run } = bench([work("a", "archives")]);
    nav.sync([work("a", "workshop")]);
    run(4_000);
    expect(nav.get("a")).toMatchObject({ state: "walking", onTheWay: true });
    nav.sync([work("a", "test_lab")]);
    run(100);
    expect(nav.get("a")).toMatchObject({ state: "working", onTheWay: false });
  });

  // The robot reads this: at rest it is drawn front to the viewer, on its way it is not (M11.30).
  it("faces its way while it waits in the street for a destination to last", () => {
    const { nav, run } = bench([work("a", "workshop")]);
    expect(nav.get("a")?.facesWay).toBe(false);
    nav.sync([work("a", "archives")]);
    run(4_000);
    expect(nav.get("a")?.facesWay).toBe(true);
    nav.sync([work("a", "test_lab")]);
    run(100);
    expect(at(nav, "a")).toMatchObject({ walking: false });
    expect(nav.get("a")?.facesWay).toBe(true);
    nav.sync([work("a", "archives")]);
    run(40_000);
    expect(dist(at(nav, "a"), slot("archives:0"))).toBeLessThan(1e-6);
    expect(nav.get("a")?.facesWay).toBe(false);
  });

  it("starts with a turn on the spot", () => {
    const { nav, run } = bench([work("a", "workshop")]);
    const home = slot("workshop:0");
    nav.sync([work("a", "archives")]);
    run(600);
    const turned = at(nav, "a");
    expect(dist(turned, home)).toBeLessThan(1e-6);
    // Already facing the way out, away from the Workshop.
    const swung = turned.heading - home.facing;
    expect(Math.abs(Math.atan2(Math.sin(swung), Math.cos(swung)))).toBeGreaterThan(1.6);
    run(1_500);
    expect(dist(at(nav, "a"), home)).toBeGreaterThan(0.5);
    expect(at(nav, "a").heading).toBeCloseTo(turned.heading);
  });

  // The third desk of the Workshop faces its way out, but whoever works there is drawn front to
  // the viewer: a turn of 1.9, which takes two rounds of steps (M11.30).
  it("turns for as long as it takes from the way it is drawn at its desk", () => {
    const others = [work("a", "workshop"), work("b", "workshop")];
    const { nav, run } = bench([...others, work("c", "workshop")]);
    const home = slot("workshop:2");
    expect(nav.get("c")?.slotId).toBe(home.id);
    nav.sync([...others, work("c", "archives")]);
    run(CONFIRM_MS + 800);
    expect(at(nav, "c").state).toBe("walking");
    expect(dist(at(nav, "c"), home)).toBeLessThan(1e-6);
    run(1_000);
    expect(dist(at(nav, "c"), home)).toBeGreaterThan(0.5);
  });
});

describe("a request on other walks", () => {
  it("interrupts a break walk on its street, and holds it there", () => {
    const spot = L.breakSites[0]?.spots[0];
    if (!spot) throw new Error("no break spot");
    const bar: BreakDestination = { kind: "site", nodeId: spot.nodeId };
    const { nav, run } = bench([work("a", "workshop", { rest: "waiting" })]);
    nav.sync([work("a", "workshop", { rest: "waiting", breakSpot: bar })]);
    run(4_000);
    const there = at(nav, "a");
    expect(there.walking).toBe(true);
    nav.sync([work("a", "workshop", { hold: true })]);
    run(5_000);
    expect(at(nav, "a")).toMatchObject({ walking: false, state: "stuck" });
    expect(dist(at(nav, "a"), there)).toBeLessThan(1e-6);
    // The workstation is still its own.
    expect(nav.get("a")?.slotId).toBe("workshop:0");
  });

  it("completes the step past someone already standing there", () => {
    const { nav, run } = bench([work("a", "dispatch"), work("b", "dispatch")]);
    nav.sync([work("a", "workshop"), work("b", "dispatch")]);
    run(5_750);
    const asking = work("a", "workshop", { hold: true });
    nav.sync([asking, work("b", "dispatch")]);
    // b comes along the same way. Its own request arrives as it walks into a.
    nav.sync([asking, work("b", "workshop")]);
    let near = false;
    for (let i = 0; i < 300 && !near; i++) {
      run(FRAME_MS);
      near = dist(at(nav, "a"), at(nav, "b")) < 0.5;
    }
    expect(near).toBe(true);
    const there = at(nav, "b");
    nav.sync([asking, work("b", "workshop", { hold: true })]);
    run(3_000);
    expect(at(nav, "b").walking).toBe(false);
    expect(dist(at(nav, "a"), at(nav, "b"))).toBeGreaterThanOrEqual(0.69);
    // A step, not the trip.
    expect(dist(at(nav, "b"), there)).toBeLessThan(1.5);
  });

  it("survives a hidden tab where it stood", () => {
    const { nav, to } = recording();
    to(24_000);
    const held = at(nav, ID);
    rebuildPresentation(nav, 90_000, false, 66_000);
    expect(at(nav, ID)).toMatchObject({ walking: false, x: held.x, z: held.z });
  });

  it("leaves no walk to replay after a hidden tab", () => {
    const { nav, clock } = bench([work("a", "workshop")]);
    // The destination arrives early in the absence.
    nav.sync([work("a", "archives")], { nowMs: clock() + 100 });
    rebuildPresentation(nav, clock() + 60_000, false, 60_000);
    expect(dist(at(nav, "a"), slot("archives:0"))).toBeLessThan(1e-6);
  });

  it("does not take up a destination that arrives just before the tab is back", () => {
    const { nav, clock } = bench([work("a", "workshop")]);
    const back = clock() + 60_000;
    nav.sync([work("a", "archives")], { nowMs: back - 10 });
    rebuildPresentation(nav, back, false, 60_000);
    expect(dist(at(nav, "a"), slot("workshop:0"))).toBeLessThan(1e-6);
    expect(nav.get("a")?.slotId).toBe("workshop:0");
    // Once it has lasted, it is walked like any other.
    nav.tick(back + 340);
    expect(at(nav, "a")).toMatchObject({ walking: true, toward: "archives" });
  });

  it("never steps onto the robot holding the head of the line", () => {
    const fill = L.slots
      .filter((s) => s.areaId === "workshop")
      .map((_, i) => work(`s${i}`, "workshop"));
    const { nav, run } = bench([...fill, work("q0", "dispatch"), work("q1", "dispatch")]);
    nav.sync([...fill, work("q0", "workshop"), work("q1", "dispatch")]);
    run(6_000);
    // The head of the line stops on its way in, and the next comes up behind it.
    const head = work("q0", "workshop", { hold: true });
    nav.sync([...fill, head, work("q1", "dispatch")]);
    run(3_000);
    nav.sync([...fill, head, work("q1", "workshop")]);
    // Until it has come up to the head, wherever on the way that one stopped.
    for (let ms = 0; ms < 12_000 && dist(at(nav, "q1"), at(nav, "q0")) >= 0.7; ms += FRAME_MS) {
      run(FRAME_MS);
    }
    const before = at(nav, "q1");
    expect(before.walking).toBe(true);
    expect(dist(before, at(nav, "q0"))).toBeLessThan(0.7);
    nav.sync([...fill, head, work("q1", "workshop", { hold: true })]);
    let previous: Point = before;
    run(6_000, () => {
      const now = at(nav, "q1");
      expect(dist(previous, now)).toBeLessThan(0.15);
      expect(inBuilding(now)).toBe(false);
      previous = now;
    });
    expect(at(nav, "q1").walking).toBe(false);
    expect(dist(previous, at(nav, "q0"))).toBeGreaterThanOrEqual(0.69);
    expect(dist(previous, before)).toBeLessThan(2);
    // Neither has left the line.
    expect(nav.get("q0")?.queued).toBe(true);
    expect(nav.get("q1")?.queued).toBe(true);
  });

  it("keeps the plaza node it is turning on when asked there", () => {
    const rest = { rest: "waiting" } as const;
    const plaza: BreakDestination = { kind: "plaza", index: 0 };
    const nav = createNavigator();
    nav.sync([work("a", "workshop", rest), work("b", "workshop", rest)], { place: true });
    nav.tick(0);
    let now = 0;
    const run = (ms: number) => {
      for (const end = now + ms; now < end; ) {
        now += FRAME_MS;
        nav.tick(now);
      }
    };
    nav.sync([work("a", "workshop", { ...rest, breakSpot: plaza }), work("b", "workshop", rest)]);
    run(30_000);
    const node = at(nav, "a");
    // Break over: it turns round on the node, and the request arrives as it does.
    nav.sync([work("a", "workshop", rest), work("b", "workshop", rest)]);
    run(FRAME_MS);
    expect(dist(at(nav, "a"), node)).toBeLessThan(1e-6);
    const asking = work("a", "workshop", { ...rest, hold: true });
    nav.sync([asking, work("b", "workshop", { ...rest, breakSpot: plaza })]);
    run(30_000);
    expect(dist(at(nav, "a"), node)).toBeLessThan(1e-6);
    expect(dist(at(nav, "b"), node)).toBeGreaterThanOrEqual(0.69);
    // It gives the node up by leaving it.
    nav.sync([work("a", "workshop", rest), work("b", "workshop", { ...rest, breakSpot: plaza })]);
    run(30_000);
    expect(dist(at(nav, "b"), node)).toBeLessThan(1e-6);
  });
});

describe("the direction cue of an interrupted walk", () => {
  it("stays while the request is open, and goes once it is answered", () => {
    const { nav, to } = recording();
    to(29_500);
    expect(nav.get(ID)).toMatchObject({ toward: null, stoppedToward: "test_lab", guessed: true });
    expect(nav.route(ID)).toBeNull();
    nav.sync(intentsAt(29_500).map((i) => (i.id === ID ? { ...i, hold: false } : i)));
    expect(nav.get(ID)?.stoppedToward).toBeNull();
  });

  it("says how sure it was of the walk it stopped, not of what arrived with the request", () => {
    const nav = createNavigator({ confirmMs: 2_000 });
    nav.sync([work("a", "workshop")], { place: true });
    nav.tick(0);
    let now = 0;
    const run = (ms: number) => {
      for (const end = now + ms; now < end; ) {
        now += FRAME_MS;
        nav.tick(now);
      }
    };
    nav.sync([work("a", "test_lab", { guessed: true })], { nowMs: now });
    run(3_000);
    expect(nav.get("a")?.toward).toBe("test_lab");
    // A recorded destination is still waiting to last when the request opens.
    nav.sync([work("a", "archives")], { nowMs: now });
    nav.sync([work("a", "archives", { hold: true })], { nowMs: now });
    expect(nav.get("a")).toMatchObject({ stoppedToward: "test_lab", guessed: true });
  });

  it("is absent for a worker first seen while it already asks", () => {
    const { nav, run } = bench([work("b", "archives")]);
    nav.sync([work("b", "archives"), work("a", "test_lab", { hold: true })]);
    expect(nav.get("a")?.stoppedToward).toBeNull();
    run(10_000);
    expect(nav.get("a")?.stoppedToward).toBeNull();
  });

  it("is absent where no walk was interrupted", () => {
    const { nav, run } = bench([work("a", "workshop")]);
    nav.sync([work("a", "workshop", { hold: true })]);
    run(1_000);
    expect(nav.get("a")?.stoppedToward).toBeNull();
  });

  it("is a line of its own, in the past: nobody reads it as a walk still going", () => {
    const entry = { id: "a", name: "a", status: "Needs you", anchor: [0, 0, 0], offsetY: 0 };
    const row = (guessed: boolean, crew = new Set<string>()) =>
      labelRows(
        [entry as never],
        () => ({
          state: "stuck",
          onTheWay: false,
          toward: null,
          stoppedToward: "test_lab",
          guessed,
        }),
        new Set(),
        crew,
      )[0];
    expect(row(false)).toMatchObject({ status: "Needs you", stopped: "Was heading to Test Lab" });
    expect(row(true)?.stopped).toBe("Was possibly heading to Test Lab");
    expect(row(false, new Set(["a"]))?.stopped).toBeUndefined();
  });
});

describe("the label of a walk", () => {
  const entry = { id: "a", name: "a", status: "Researching", anchor: [0, 0, 0], offsetY: 0 };
  const row = (toward: "archives" | null, guessed = false, crew = new Set<string>()) =>
    labelRows(
      [entry as never],
      () => ({ state: "walking", onTheWay: true, toward, guessed }),
      new Set(),
      crew,
    )[0]?.status;

  it("says on the way only where it names no destination", () => {
    const mark = (toward: "archives" | null, crew = new Set<string>(), walking?: Set<string>) =>
      labelRows(
        [entry as never],
        () => ({ state: "walking", onTheWay: true, toward, guessed: false }),
        new Set(),
        crew,
        new Set(),
        undefined,
        walking,
      )[0]?.onTheWay;
    expect(mark("archives")).toBe(false);
    expect(mark(null)).toBe(true);
    // A helper's row does not name the place, and only the crew layer knows that it walks
    // (M11.36): navigation's own route for it is drawn by nobody.
    expect(mark("archives", new Set(["a"]), new Set(["a"]))).toBe(true);
    expect(mark(null, new Set(["a"]))).toBe(false);
  });

  it("says where it is heading, and that it is a guess when it is one", () => {
    expect(row("archives")).toBe("Toward Archives · Researching");
    expect(row("archives", true)).toBe("Possibly toward Archives · Researching");
    expect(row(null)).toBe("Researching");
    // The crew layer draws those where their parent is, not where navigation walks them.
    expect(row("archives", false, new Set(["a"]))).toBe("Researching");
  });
});
