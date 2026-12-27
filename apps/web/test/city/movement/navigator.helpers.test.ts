import { describe, expect, it } from "vitest";
import { CITY_LAYOUT } from "../../../src/city/layout/index.ts";
import { createNavigator, type NavIntent } from "../../../src/city/movement/navigator.ts";

// M11.29: a helper with no body holds no standing place. The crew layer draws helpers, so the
// navigator is told where each one is drawn: a point, `null` for no body (behind the crew marker),
// or `undefined` when it has not drawn a frame yet.

const L = CITY_LAYOUT;
type Point = { x: number; z: number };

const dist = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.z - b.z);
const INDEX = 1;
const NODE = L.graph.nodes.filter((n) => n.kind === "plaza")[INDEX] as Point;
const breakSpot = { kind: "plaza", index: INDEX } as const;

const work = (id: string, area: NavIntent["area"], extra: Partial<NavIntent> = {}): NavIntent => ({
  id,
  area,
  rest: "working",
  ...extra,
});

/** A helper whose lead has left, and somebody else who wants the same plaza point for a break. */
function onePoint(confirmMs = 0) {
  let drawn: Point | null | undefined;
  const nav = createNavigator({
    confirmMs,
    drawnAt: (id) => (id === "l:h" ? drawn : undefined),
  });
  const helper = work("l:h", null, { parentId: "l", breakSpot });
  const other = work("q", "review", { rest: "waiting", breakSpot });
  let now = 0;
  const run = (ms: number) => {
    const end = now + ms;
    while (now < end) {
      now += 50;
      nav.tick(now);
    }
  };
  const at = (id: string) => {
    const a = nav.get(id);
    if (!a) throw new Error(`no agent ${id}`);
    return a;
  };
  return {
    nav,
    run,
    at,
    helper,
    other,
    draw: (body: Point | null | undefined) => {
      drawn = body;
    },
  };
}

describe("a plaza point held by a helper whose lead has left", () => {
  it("is free while the helper has no body", () => {
    const { nav, run, at, helper, other, draw } = onePoint();
    draw(null);
    nav.sync([helper, other], { place: true });
    run(1_000);
    expect(dist(at("q"), NODE)).toBeLessThan(0.01);
  });

  it("is its own while it has a body", () => {
    const { nav, run, at, helper, other, draw } = onePoint();
    draw({ x: 0, z: 0 });
    nav.sync([helper, other], { place: true });
    run(1_000);
    expect(dist(at("q"), NODE)).toBeGreaterThan(1);
  });

  it("is its own while it is still on its way there", () => {
    const { nav, run, at, helper, other, draw } = onePoint();
    draw({ x: 0, z: 0 });
    const desk = work("q", "review", { rest: "waiting" });
    const elsewhere = work("l:h", null, { parentId: "l" });
    nav.sync([elsewhere, desk], { place: true });
    run(1_000);
    expect(dist(at("l:h"), NODE)).toBeGreaterThan(1);
    nav.sync([helper, desk]);
    run(100);
    expect(at("l:h").state).toBe("walking");
    nav.sync([helper, other]);
    run(30_000);
    expect(dist(at("q"), NODE)).toBeGreaterThan(1);
  });

  it("goes to whoever was denied it once the helper is out of sight, with no new intent", () => {
    const { nav, run, at, helper, other, draw } = onePoint();
    draw({ x: 0, z: 0 });
    nav.sync([helper, other], { place: true });
    run(1_000);
    draw(null);
    run(30_000);
    expect(dist(at("q"), NODE)).toBeLessThan(0.01);
  });
});

// The crew layer folds its helpers behind the marker and fans them out again.
describe("a helper whose lead has left, out of sight and back again", () => {
  const next = work("r", "review", { rest: "waiting", breakSpot });
  const away = work("q", "review", { rest: "waiting" });

  it("leaves the point to the one who took it meanwhile, who frees it on leaving", () => {
    const { nav, run, at, helper, other, draw } = onePoint();
    draw({ x: 0, z: 0 });
    nav.sync([helper, other], { place: true });
    run(1_000);
    draw(null);
    run(30_000);
    expect(dist(at("q"), NODE)).toBeLessThan(0.01);
    draw({ x: 0, z: 0 });
    run(1_000);
    expect(dist(at("q"), NODE)).toBeLessThan(0.01);
    nav.sync([helper, away, next]);
    run(30_000);
    expect(dist(at("r"), NODE)).toBeLessThan(0.01);
  });

  // The crew layer may draw its first frame before the navigator's first tick.
  it("leaves it to the one placed there on a fresh load, once first drawn", () => {
    const { nav, run, at, helper, other, draw } = onePoint();
    nav.sync([helper, other], { place: true, crew: new Set(["l:h"]) });
    draw({ x: 0, z: 0 });
    run(1_000);
    expect(dist(at("q"), NODE)).toBeLessThan(0.01);
    nav.sync([helper, away, next]);
    run(30_000);
    expect(dist(at("r"), NODE)).toBeLessThan(0.01);
  });

  // The crew layer draws in its own frame, and what is new may come before the next tick.
  it("has the point back before anybody new is given one", () => {
    const { nav, run, at, helper, draw } = onePoint();
    draw({ x: 0, z: 0 });
    nav.sync([helper, away], { place: true });
    run(1_000);
    draw(null);
    run(1_000);
    draw({ x: 0, z: 0 });
    nav.sync([helper, away, next]);
    run(30_000);
    expect(dist(at("r"), NODE)).toBeGreaterThan(1);
  });

  it("has the point back before a break that comes due in the same frame", () => {
    const { nav, run, at, helper, other, draw } = onePoint(350);
    draw({ x: 0, z: 0 });
    nav.sync([helper, away], { place: true, nowMs: 0 });
    run(1_000);
    draw(null);
    run(1_000);
    nav.sync([helper, other], { nowMs: 2_000 });
    run(300);
    draw({ x: 0, z: 0 });
    nav.sync([helper, other], { nowMs: 2_400 });
    nav.tick(2_400);
    run(30_000);
    expect(dist(at("q"), NODE)).toBeGreaterThan(1);
  });

  it("gives the point to somebody new, not to the one who waited for it and is leaving", () => {
    const { nav, run, at, draw } = onePoint();
    const center = { kind: "plaza", index: 0 } as const;
    const helper = work("l:h", null, { parentId: "l", breakSpot: center });
    draw({ x: 0, z: 0 });
    nav.sync([helper, work("q", "review", { rest: "waiting", breakSpot: center })], {
      place: true,
    });
    run(1_000);
    draw(null);
    nav.sync([helper, work("n", null)]);
    expect(dist(at("n"), L.graph.nodes.find((n) => n.kind === "plaza") as Point)).toBeLessThan(
      0.01,
    );
  });

  it("has the point back where nobody took it", () => {
    const { nav, run, at, helper, draw } = onePoint();
    draw({ x: 0, z: 0 });
    nav.sync([helper], { place: true });
    run(1_000);
    draw(null);
    run(1_000);
    draw({ x: 0, z: 0 });
    run(1_000);
    nav.sync([helper, next]);
    run(30_000);
    expect(dist(at("r"), NODE)).toBeGreaterThan(1);
  });
});

// The navigator places people before the crew layer has drawn a frame, so it is told who belongs
// to the crew with the snapshot.
describe("a fresh page load with a lead that has left", () => {
  const helpers = Array.from({ length: 4 }, (_, i) =>
    work(`l:h${i}`, "test_lab", { parentId: "l" }),
  );
  const asker = work("a", "test_lab", { hold: true });

  const load = (present: NavIntent[]) => {
    const nav = createNavigator({ drawnAt: () => undefined });
    const intents = [...present, ...helpers, asker];
    nav.sync(intents, { place: true, crew: new Set(helpers.map(({ id }) => id)) });
    nav.tick(0);
    const a = nav.get("a");
    if (!a) throw new Error("no asker");
    return { x: a.x, z: a.z };
  };

  it("does not move an asker aside for helpers nobody has drawn", () => {
    // With their lead still there they were always the crew's: the asker stands as it does then.
    const withLead = load([work("l", "security")]);
    expect(load([])).toEqual(withLead);
  });
});

// With no area a walker waits on the plaza, where the points are few.
describe("a fresh page load on the plaza, a helper's lead having left", () => {
  const load = (before: NavIntent[], others: NavIntent[] = []) => {
    const nav = createNavigator({ drawnAt: () => undefined });
    nav.sync([...before, work("a", null, { hold: true }), ...others], {
      place: true,
      crew: new Set(before.map(({ id }) => id)),
    });
    nav.tick(0);
    const a = nav.get("a");
    if (!a) throw new Error("no asker");
    return { x: a.x, z: a.z };
  };
  const helper = work("l:h", null, { parentId: "l" });

  it("gives the asker the point a helper nobody draws would have taken", () => {
    expect(load([helper])).toEqual(load([]));
  });

  it("does so for a helper that asks, too", () => {
    expect(load([{ ...helper, hold: true }])).toEqual(load([]));
  });

  // The crew layer draws the first few beside their lead and the rest only as its marker.
  it("does so for the helpers of a lead that is there", () => {
    const helpers = Array.from({ length: 4 }, (_, i) => work(`l:h${i}`, null, { parentId: "l" }));
    const lead = work("l", "test_lab");
    expect(load(helpers, [lead])).toEqual(load([], [lead]));
  });
});

// Its own helpers are planned around it and step out of the way of its request, so they have no
// say in where it stops. One that asks itself stays where it is, and does.
describe("a walker that asks, and its own helpers", () => {
  /** Where the lead comes to rest for a request made on its way, with `others` drawn at `at`. */
  function stopped(others: NavIntent[] = [], at: Record<string, Point> = {}) {
    const nav = createNavigator({ drawnAt: (id) => at[id] });
    const crew = new Set(others.map(({ id }) => id));
    let now = 0;
    const run = (ms: number) => {
      const end = now + ms;
      while (now < end) {
        now += 50;
        nav.tick(now);
      }
    };
    nav.sync([work("l", "workshop"), ...others], { place: true, crew });
    nav.tick(now);
    nav.sync([work("l", "archives"), ...others], { nowMs: now, crew });
    run(1_500);
    nav.sync([work("l", "archives", { hold: true }), ...others], { nowMs: now, crew });
    run(20_000);
    const lead = nav.get("l");
    if (!lead) throw new Error("no lead");
    return { x: lead.x, z: lead.z };
  }
  const helper = work("l:h", null, { parentId: "l" });
  const free = stopped();

  it("stops where it would without one standing there", () => {
    expect(stopped([helper], { "l:h": free })).toEqual(free);
  });

  it("stops where it would without a helper's helper standing there", () => {
    const deeper = work("l:h:g", null, { parentId: "l:h" });
    const away = { x: free.x + 8, z: free.z };
    expect(stopped([helper, deeper], { "l:h": away, "l:h:g": free })).toEqual(free);
  });

  it("keeps off one that asks itself", () => {
    const asking = work("l:h", null, { parentId: "l", hold: true });
    expect(dist(stopped([asking], { "l:h": free }), free)).toBeGreaterThan(0.5);
  });
});
