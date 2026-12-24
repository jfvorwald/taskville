import { describe, expect, it } from "vitest";
import { subagentScale } from "../../../../src/city/crew/subagents/generation.ts";
import {
  doorRadius,
  markerSpot,
  reachOf,
  workSpot,
} from "../../../../src/city/crew/subagents/spots.ts";

// Where a family stands around its parent (ARCHITECTURE 2.9: the bots stand in front of the
// parent, a "+N crew" marker stands by them). In the parent's frame, +z is the front.

interface Point {
  x: number;
  z: number;
}

const at = (angle: number, radius: number): Point => ({
  x: Math.sin(angle) * radius,
  z: Math.cos(angle) * radius,
});
const gap = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.z - b.z);
const row = (start: number) => Array.from({ length: 7 }, (_, i) => workSpot(start + i, 1));

describe("workSpot (the arc)", () => {
  it("reserves places ahead of the parent and on both sides", () => {
    const places = row(0).map(({ angle, radius }) => at(angle, radius));
    expect(places.every(({ z }) => z >= 0)).toBe(true);
    expect(places.some(({ x }) => x < 0)).toBe(true);
    expect(places.some(({ x }) => x > 0)).toBe(true);
    expect(places.some(({ x, z }) => Math.abs(x) < z)).toBe(true);
  });

  it("gives the first seven bots repeatable places and preserves the first helper's radius", () => {
    const spots = row(0);
    expect(new Set(spots.map(({ angle, radius }) => `${angle}/${radius}`)).size).toBe(7);
    expect(row(0)).toEqual(spots);
    expect(workSpot(0, 1).radius).toBe(1.5);
  });

  it("keeps every bot of the first two rows apart from the others", () => {
    const places = Array.from({ length: 14 }, (_, i) => {
      const s = workSpot(i, 1);
      return at(s.angle, s.radius);
    });
    for (let i = 0; i < places.length; i++) {
      for (let j = i + 1; j < places.length; j++) {
        expect(gap(places[i] as Point, places[j] as Point), `${i} and ${j}`).toBeGreaterThan(0.5);
      }
    }
  });

  it("starts a second row behind the first when the arc is full, on the same angles", () => {
    const byDirection = (a: ReturnType<typeof workSpot>, b: ReturnType<typeof workSpot>) =>
      a.angle - b.angle || a.radius - b.radius;
    const first = row(0).sort(byDirection);
    const second = row(7).sort(byDirection);
    expect(second.map(({ angle }) => angle)).toEqual(first.map(({ angle }) => angle));
    for (const [i, spot] of second.entries()) {
      expect(spot.radius, `direction ${spot.angle}`).toBeGreaterThan(first[i].radius);
    }
    const next = workSpot(14, 1);
    const sameDirection = second.filter(({ angle }) => angle === next.angle);
    expect(sameDirection.length).toBeGreaterThan(0);
    expect(next.radius).toBeGreaterThan(Math.max(...sameDirection.map(({ radius }) => radius)));
  });

  it("scales every distance with the reach of the parent", () => {
    for (let i = 0; i < 14; i++) {
      expect(workSpot(i, 0.5).radius).toBeCloseTo(workSpot(i, 1).radius * 0.5, 10);
      expect(workSpot(i, 0.5).angle).toBe(workSpot(i, 1).angle);
    }
  });
});

describe("markerSpot", () => {
  it("stands clear of the three bots a parent shows beside it", () => {
    const marker = markerSpot(1);
    for (let i = 0; i < 3; i++) {
      const s = workSpot(i, 1);
      expect(
        gap(at(marker.angle, marker.radius), at(s.angle, s.radius)),
        `bot ${i}`,
      ).toBeGreaterThan(0.5);
    }
  });

  it("scales with the reach of the parent", () => {
    expect(markerSpot(0.5).radius).toBeCloseTo(markerSpot(1).radius * 0.5, 10);
    expect(markerSpot(0.5).angle).toBe(markerSpot(1).angle);
  });
});

describe("reachOf", () => {
  it("is full for a parent that is not a subagent", () => {
    expect(reachOf(0)).toBe(1);
  });

  it("is the size of a subagent of that generation, so smaller parents keep their crew close", () => {
    expect(reachOf(1)).toBe(subagentScale(1));
    expect(reachOf(2)).toBe(subagentScale(2));
    expect(reachOf(1)).toBeLessThan(1);
    expect(reachOf(2)).toBeLessThan(reachOf(1));
    expect(reachOf(2)).toBeGreaterThan(0);
  });
});

describe("doorRadius", () => {
  it("is inside the first row of bots, so a bot walks out from the door to its spot", () => {
    expect(doorRadius(1)).toBeGreaterThan(0);
    expect(doorRadius(1)).toBeLessThan(Math.min(...row(0).map(({ radius }) => radius)));
  });

  it("scales with the reach of the parent", () => {
    expect(doorRadius(0.5)).toBeCloseTo(doorRadius(1) * 0.5, 10);
    expect(doorRadius(reachOf(1))).toBeLessThan(workSpot(0, reachOf(1)).radius);
  });
});
