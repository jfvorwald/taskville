import { describe, expect, it } from "vitest";
import {
  createHelperWalk,
  type HelperPlan,
} from "../../../../src/city/crew/subagents/helperWalk.ts";

// M11.16: what a helper is drawn doing between the places the crew layer plans for it. It stands
// where it asked, comes back the way its parent went, and turns on the spot before it sets off.

const FRAME_MS = 50;
const dist = (a: { x: number; z: number }, b: { x: number; z: number }) =>
  Math.hypot(a.x - b.x, a.z - b.z);

function bench(start: Partial<HelperPlan> = {}) {
  const walk = createHelperWalk();
  let plan: HelperPlan = {
    x: 0,
    z: 1,
    parentX: 0,
    parentZ: 0,
    heading: 0,
    asking: false,
    still: false,
    nowMs: 0,
    ...start,
  };
  const step = (change: Partial<HelperPlan> = {}) => {
    plan = { ...plan, nowMs: plan.nowMs + FRAME_MS, ...change };
    const drawn = walk.step(plan);
    return { x: drawn.x, z: drawn.z, turn: drawn.turn };
  };
  const first = walk.step(plan);
  return { walk, step, first: { x: first.x, z: first.z } };
}

describe("a helper that asks", () => {
  it("is drawn at its place when it is first seen", () => {
    expect(bench({ asking: true }).first).toEqual({ x: 0, z: 1 });
  });

  it("stands where it is, wherever its parent walks", () => {
    const { step } = bench();
    step();
    for (let i = 1; i <= 40; i++) {
      expect(step({ asking: true, x: i * 0.1, parentX: i * 0.1 })).toMatchObject({ x: 0, z: 1 });
    }
  });

  it("goes on from there along the way its parent went", () => {
    const { step } = bench();
    step();
    // The parent goes 6 m east and then 6 m north while it waits.
    let x = 0;
    let z = 0;
    for (let i = 1; i <= 120; i++) {
      if (i <= 60) x = i * 0.1;
      else z = -(i - 60) * 0.1;
      step({ asking: true, x, z: z + 1, parentX: x, parentZ: z });
    }
    let previous = { x: 0, z: 1 };
    let atCorner = Number.POSITIVE_INFINITY;
    for (let i = 0; i < 200; i++) {
      const now = step({ asking: false });
      expect(dist(previous, now)).toBeLessThan(0.2);
      atCorner = Math.min(atCorner, dist(now, { x: 6, z: 0 }));
      previous = now;
    }
    // Round the corner, not across the block.
    expect(atCorner).toBeLessThan(0.3);
    expect(dist(previous, { x: 6, z: -5 })).toBeLessThan(1e-6);
  });

  it("stays where it asked through a hidden tab and under reduced motion", () => {
    const hidden = bench();
    hidden.step({ asking: true });
    expect(hidden.step({ x: 8, parentX: 8, nowMs: 60_000 })).toMatchObject({ x: 0, z: 1 });
    const still = bench({ still: true });
    expect(still.step({ asking: true, x: 8, parentX: 8 })).toMatchObject({ x: 0, z: 1 });
    expect(still.step({ asking: false })).toMatchObject({ x: 8, z: 1 });
  });
});

describe("a helper setting off", () => {
  it("owes no catching up for a plain turn, and stands where a request finds it turning", () => {
    const { walk, step } = bench({ x: 5, z: 6, parentX: 5, parentZ: 5 });
    step();
    // It turns to walk back to the door.
    expect(step({ z: 5.98 }).turn).toBeDefined();
    expect(walk.owes).toBe(false);
    for (let i = 1; i <= 20; i++) step({ asking: true, x: 5 + i * 0.1, parentX: 5 + i * 0.1 });
    expect(walk.owes).toBe(true);
    // Answered, it follows its parent, which was never near the middle of the city.
    let nearest = Infinity;
    for (let i = 0; i < 80; i++)
      nearest = Math.min(nearest, dist(step({ asking: false }), { x: 0, z: 0 }));
    expect(nearest).toBeGreaterThan(6);
    expect(walk.owes).toBe(false);
  });

  it("turns on the spot before its first step back", () => {
    const { step } = bench();
    step();
    // It faces away from the door (+z) and is planned to walk back to it.
    let planned = 1;
    let moved: { x: number; z: number; turn: number | undefined } = { x: 0, z: 1, turn: undefined };
    for (let i = 0; i < 17; i++) {
      planned -= 0.02;
      moved = step({ z: planned });
      expect(moved).toMatchObject({ x: 0, z: 1 });
      expect(Math.abs(moved.turn ?? 0)).toBeCloseTo(Math.PI, 6);
    }
    let previous: { x: number; z: number } = moved;
    for (let i = 0; i < 30; i++) {
      planned = Math.max(0.4, planned - 0.02);
      const now = step({ z: planned });
      expect(dist(previous, now)).toBeLessThan(0.2);
      previous = now;
    }
    expect(previous).toMatchObject({ x: 0, z: 0.4 });
  });

  it("sets off at once when it already faces the way", () => {
    const { step } = bench();
    step();
    expect(step({ z: 1.05 })).toMatchObject({ x: 0, z: 1.05, turn: undefined });
  });

  it("is put where it is planned after a gap, a jump or under reduced motion", () => {
    const { step } = bench();
    step();
    expect(step({ z: 0.5, nowMs: 60_000 })).toMatchObject({ z: 0.5, turn: undefined });
    expect(step({ z: -4 })).toMatchObject({ z: -4, turn: undefined });
    const still = bench({ still: true });
    expect(still.step({ z: 0.5 })).toMatchObject({ z: 0.5, turn: undefined });
  });
});
