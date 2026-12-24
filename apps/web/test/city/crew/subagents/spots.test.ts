import { describe, expect, it } from "vitest";
import { subagentScale } from "../../../../src/city/crew/subagents/generation.ts";
import { crewGeometries } from "../../../../src/city/crew/subagents/resources.ts";
import {
  doorRadius,
  markerSpot,
  reachOf,
  workSpot,
} from "../../../../src/city/crew/subagents/spots.ts";
import { buildCityLayout } from "../../../../src/city/layout/index.ts";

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

  it("pairs the first row's angles on either side of one direct-forward slot", () => {
    const angles = row(0).map(({ angle }) => angle);
    expect(angles.filter((angle) => angle === 0)).toHaveLength(1);
    const left = angles
      .filter((angle) => angle < 0)
      .map((angle) => -angle)
      .sort((a, b) => a - b);
    const right = angles.filter((angle) => angle > 0).sort((a, b) => a - b);
    expect(left).toHaveLength(right.length);
    for (const [index, angle] of left.entries()) {
      expect.soft(angle, `angle pair ${index + 1} from the center`).toBeCloseTo(right[index], 10);
    }
  });

  it("gives the first seven bots repeatable places and preserves the first helper's radius", () => {
    const spots = row(0);
    expect(new Set(spots.map(({ angle, radius }) => `${angle}/${radius}`)).size).toBe(7);
    expect(row(0)).toEqual(spots);
    expect(workSpot(0, 1).radius).toBe(1.5);
  });

  it("keeps every bot of the first three rows apart in the expanded crew", () => {
    const places = Array.from({ length: 21 }, (_, i) => {
      const { angle, radius } = workSpot(i, 1);
      return at(angle, radius);
    });
    for (const [i, place] of places.entries()) {
      for (const [j, other] of places.entries()) {
        if (j <= i) continue;
        expect.soft(gap(place, other), `helpers ${i} and ${j}`).toBeGreaterThan(0.5);
      }
    }
  });

  it.each([
    ["default crew", 0, 3],
    ["remaining helpers in the first expanded row", 3, 7],
    ["second and third expanded rows", 7, 21],
  ] as const)("keeps the %s on the ground and clear of plaza stops", (_label, first, end) => {
    const { bounds, slots, graph } = buildCityLayout();
    const plaza = graph.nodes.filter(({ kind }) => kind === "plaza");
    const { body } = crewGeometries();
    body.computeBoundingBox();
    const bodyBounds = body.boundingBox;
    if (!bodyBounds) throw new Error("Missing helper body bounds");
    const halfWidth = ((bodyBounds.max.x - bodyBounds.min.x) * subagentScale(1)) / 2;
    const outside: string[] = [];
    const nearPlaza: string[] = [];
    for (let index = first; index < end; index++) {
      const { angle, radius } = workSpot(index, reachOf(0));
      const offset = at(angle, radius);
      for (const parent of slots) {
        const helper = { x: parent.x + offset.x, z: parent.z + offset.z };
        const label = `${parent.id} helper ${index}`;
        const edge = Math.min(
          helper.x - bounds.minX,
          bounds.maxX - helper.x,
          helper.z - bounds.minZ,
          bounds.maxZ - helper.z,
        );
        if (edge < halfWidth) {
          outside.push(
            `${label} (${helper.x.toFixed(3)}, ${helper.z.toFixed(3)}): ${edge.toFixed(3)} m to edge`,
          );
        }
        for (const stop of plaza) {
          const distance = gap(helper, stop);
          if (distance < 0.7) nearPlaza.push(`${label} / ${stop.id}: ${distance.toFixed(3)} m`);
        }
      }
    }
    expect.soft(outside, `ground edge clearance of at least ${halfWidth.toFixed(3)} m`).toEqual([]);
    expect.soft(nearPlaza, "plaza stop clearance of at least 0.7 m").toEqual([]);
  });

  it("keeps the first three helpers clear of the other occupied Workshop slots", () => {
    const slots = buildCityLayout().slots.filter(({ areaId }) => areaId === "workshop");
    expect(slots.length).toBeGreaterThan(1);
    const offsets = row(0)
      .slice(0, 3)
      .map(({ angle, radius }) => at(angle, radius));
    for (const parent of slots) {
      for (const [index, offset] of offsets.entries()) {
        const helper = { x: parent.x + offset.x, z: parent.z + offset.z };
        for (const worker of slots) {
          if (worker === parent) continue;
          expect
            .soft(gap(helper, worker), `${parent.id} helper ${index} to worker at ${worker.id}`)
            .toBeGreaterThanOrEqual(0.7);
        }
      }
    }
  });

  it("keeps the first seven helpers clear of helpers at every other Workshop slot", () => {
    const offsets = row(0).map(({ angle, radius }) => at(angle, radius));
    const crews = buildCityLayout()
      .slots.filter(({ areaId }) => areaId === "workshop")
      .map(({ id, x, z }) => ({
        id,
        helpers: offsets.map((offset) => ({ x: x + offset.x, z: z + offset.z })),
      }));
    expect(crews.length).toBeGreaterThan(1);
    const conflicts: string[] = [];
    for (const [index, a] of crews.entries()) {
      for (const b of crews.slice(index + 1)) {
        for (const [i, first] of a.helpers.entries()) {
          for (const [j, second] of b.helpers.entries()) {
            const distance = gap(first, second);
            if (distance <= 0.5) {
              conflicts.push(`${a.id} helper ${i} / ${b.id} helper ${j}: ${distance.toFixed(3)} m`);
            }
          }
        }
      }
    }
    expect(conflicts).toEqual([]);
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
