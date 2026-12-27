import { describe, expect, it } from "vitest";
import {
  CONFIRM_MS,
  createNavigator,
  type NavIntent,
} from "../../../src/city/movement/navigator.ts";

// M11.29: `sync` brings the walk up to its own time before it reads the new intents, so a
// destination or a request takes effect where the person is then, not where the last frame left it.

const work = (area: NavIntent["area"], hold = false): NavIntent => ({
  id: "a",
  area,
  rest: "working",
  hold,
});

/** One who has walked from the Workshop toward the Archives up to `ms`, frame by frame. */
function walker(ms: number, reducedMotion = false) {
  const nav = createNavigator();
  nav.sync([work("workshop")], { place: true });
  nav.tick(0);
  nav.sync([work("archives")], { nowMs: 0 });
  nav.setReducedMotion(reducedMotion);
  let now = 0;
  const run = (end: number) => {
    while (now < end) {
      now = Math.min(end, now + 16);
      nav.tick(now);
    }
  };
  run(ms);
  const at = () => {
    const a = nav.get("a");
    if (!a) throw new Error("no walker");
    return { x: a.x, z: a.z };
  };
  return { nav, run, at };
}

const gap = (a: { x: number; z: number }, b: { x: number; z: number }) =>
  Math.hypot(a.x - b.x, a.z - b.z);

describe("a sync between two frames", () => {
  /** Where one asking at 2 s comes to rest, its last frame drawn at `frameMs`. */
  const stopped = (frameMs: number) => {
    const { nav, run, at } = walker(frameMs);
    nav.sync([work("archives", true)], { nowMs: 2_000 });
    run(30_000);
    return at();
  };

  it("stops a request where the walker is then, however long ago the last frame was", () => {
    expect(gap(stopped(1_600), stopped(2_000))).toBeLessThan(0.05);
  });

  it("moves it as far as a frame of the same length would", () => {
    const synced = walker(1_600);
    synced.nav.sync([work("archives")], { nowMs: 2_000 });
    const framed = walker(1_600);
    framed.nav.tick(2_000);
    expect(synced.at()).toEqual(framed.at());
    // The frame that follows does not walk that time again.
    synced.nav.tick(2_000);
    expect(synced.at()).toEqual(framed.at());
  });

  it("walks the time once, however many syncs share the frame", () => {
    const synced = walker(1_600);
    for (const nowMs of [1_700, 1_700, 1_850, 2_000]) {
      synced.nav.sync([work("archives")], { nowMs });
    }
    const framed = walker(1_600);
    framed.nav.tick(2_000);
    expect(gap(synced.at(), framed.at())).toBeLessThan(0.01);
  });

  it.each([
    ["without a time", {}],
    ["timed before the last frame", { nowMs: 1_000 }],
    ["after a page was long hidden", { nowMs: 60_000 }],
    ["that places everybody", { nowMs: 2_000, place: true }],
  ])("%s, walks nobody on", (_, options) => {
    const { nav, at } = walker(1_600);
    const before = at();
    nav.sync([work("archives")], options);
    expect(at()).toEqual(before);
  });

  it("walks nobody on with reduced motion", () => {
    const { nav, at } = walker(1_600, true);
    const before = at();
    nav.sync([work("archives")], { nowMs: 2_000 });
    expect(at()).toEqual(before);
  });

  it("does not move the clock back for a time before the last frame", () => {
    const { nav, at } = walker(1_600);
    nav.sync([work("archives")], { nowMs: 1_000 });
    nav.tick(1_600);
    const still = walker(1_600);
    expect(at()).toEqual(still.at());
  });
});

// A new destination counts once it has lasted 350 ms. That wait may end between two frames.
describe("a request after the wait for a destination ran out unseen", () => {
  /** Asked at 400 ms, sent off at 0, with frames drawn up to `frameMs`. */
  function asked(frameMs: number, reducedMotion = false) {
    const nav = createNavigator({ confirmMs: CONFIRM_MS });
    nav.sync([work("workshop")], { place: true });
    nav.tick(0);
    nav.sync([work("archives")], { nowMs: 0 });
    nav.setReducedMotion(reducedMotion);
    for (let now = 16; now <= frameMs; now += 16) nav.tick(now);
    nav.sync([work("archives", true)], { nowMs: 400 });
    for (let now = 400; now <= 30_000; now += 16) nav.tick(now);
    const a = nav.get("a");
    if (!a) throw new Error("no walker");
    return { x: a.x, z: a.z, toward: a.stoppedToward };
  }

  it.each([false, true])(
    "takes the trip up first, so that no frame between is needed (reduced motion: %s)",
    (reducedMotion) => {
      // A frame at 368 ms saw the wait run out; with the last one at 336 ms none did.
      const seen = asked(368, reducedMotion);
      const unseen = asked(336, reducedMotion);
      expect(unseen.toward).toBe(seen.toward);
      expect(gap(unseen, seen)).toBeLessThan(0.1);
    },
  );
});

// The same events at the same times, drawn at four frame lengths. They are not quite the same
// places: between two events a walk starts only on a frame, after its 350 ms wait, so it can start
// up to one frame late, and a request then finds the walker elsewhere.
describe("one recording at four frame lengths", () => {
  const START = ["workshop", "test_lab", "review", "security", "archives", "dispatch"] as const;
  // When, who, where to, and whether it asks there.
  const EVENTS: readonly [number, number, NavIntent["area"], boolean][] = [
    [500, 0, "archives", false],
    [900, 1, "dispatch", false],
    [1_300, 2, "workshop", false],
    [2_730, 0, "archives", true],
    [3_410, 3, "test_lab", false],
    [4_170, 1, "dispatch", true],
    [5_050, 4, "review", false],
    [5_990, 2, "workshop", true],
    [6_610, 5, "security", false],
    [7_330, 3, "test_lab", true],
    [8_870, 5, "security", true],
    [9_490, 4, "review", true],
  ];

  /** Where everybody stands in the end, with frames of these lengths in turn. */
  function play(frames: readonly number[]) {
    const nav = createNavigator({ confirmMs: CONFIRM_MS });
    const intents: NavIntent[] = START.map((area, i) => ({ id: `a${i}`, area, rest: "working" }));
    nav.sync(intents, { place: true });
    nav.tick(0);
    let now = 0;
    let next = 0;
    for (let i = 0; now < 60_000; i++) {
      const frame = now + (frames[i % frames.length] as number);
      for (let event = EVENTS[next]; event && event[0] <= frame; event = EVENTS[++next]) {
        const [at, who, area, hold] = event;
        intents[who] = { id: `a${who}`, area, rest: "working", hold };
        nav.sync([...intents], { nowMs: at });
      }
      now = frame;
      nav.tick(now);
    }
    return intents.map(({ id }) => {
      const a = nav.get(id);
      if (!a) throw new Error(`no walker ${id}`);
      return { x: a.x, z: a.z };
    });
  }

  it.each([
    ["50 ms", [50], 0.1],
    ["uneven", [33, 120, 16, 70], 0.2],
    ["200 ms", [200], 0.25],
  ])("at %s frames stands everybody as near to the 16 ms places as said", (_, frames, limit) => {
    const fine = play([16]);
    const apart = play(frames).map((at, i) => gap(at, fine[i] as { x: number; z: number }));
    expect(Math.max(...apart)).toBeLessThan(limit);
  });
});
