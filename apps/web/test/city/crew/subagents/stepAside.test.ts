import { describe, expect, it } from "vitest";
import { agentScale } from "../../../../src/city/agents/scale.ts";
import { stepAside } from "../../../../src/city/crew/subagents/bodies.ts";
import {
  asideOfSessions,
  CrewFormation,
  drawnAside,
  groundSpot,
} from "../../../../src/city/crew/subagents/spots.ts";
import { CITY_LAYOUT, findPath, nodeById } from "../../../../src/city/layout/index.ts";
import { EVERY_POSE, type Pixels, pixelsOf, screenOf, shared } from "../../layout/drawnRobot.ts";

// M11.29: the head and raised hand of a parent that asks stay in view: a helper that would cover
// them where it is to stand steps aside, to the nearest free place.

const HELPER = agentScale("subagent");

interface Point {
  readonly x: number;
  readonly z: number;
}

/** Head and raised hand, drawn from an asking robot: above its shoulders, the arm under the hand left out. */
const FACE: Pixels = new Set(
  [...pixelsOf(0, [{ asking: true }])].filter((at) => {
    const [x, y] = at.split(",").map(Number) as [number, number];
    return y < -30 && (x <= 20 || y < -44);
  }),
);

function covered(parent: Point, helper: Point, heading: number): number {
  const from = screenOf(parent.x, parent.z);
  const to = screenOf(helper.x, helper.z);
  // Well behind the parent, it is the parent that is drawn over it.
  if (to.y - from.y <= -8) return 0;
  const bot = pixelsOf(heading, EVERY_POSE, "pip", HELPER);
  return shared(FACE, bot, to.x - from.x, to.y - from.y);
}

const inBuilding = ({ x, z }: Point) =>
  CITY_LAYOUT.areas.some(
    ({ footprint: f }) => Math.abs(x - f.cx) < f.halfX && Math.abs(z - f.cz) < f.halfZ,
  );

/** Where the helpers of a parent that walked from `from` to `to` are planned, once it stands. */
function walked(from: Point & { nodeId: string }, to: typeof from, count: number) {
  const nodes = findPath(CITY_LAYOUT, from.nodeId, to.nodeId)?.nodeIds ?? [];
  const way = [from, ...nodes.map((id) => nodeById(CITY_LAYOUT, id) as Point), to];
  const formation = new CrewFormation();
  const ids = Array.from({ length: count }, (_, i) => `h${i}`);
  const at = { x: from.x, z: from.z };
  let nowMs = 0;
  const step = () => {
    nowMs += 50;
    return formation.at(at, 1, count, nowMs, undefined, ids);
  };
  for (let i = 0; i < 20; i++) step();
  for (const next of way) {
    while (Math.hypot(next.x - at.x, next.z - at.z) > 0.08) {
      const left = Math.hypot(next.x - at.x, next.z - at.z);
      at.x += ((next.x - at.x) / left) * 0.08;
      at.z += ((next.z - at.z) / left) * 0.08;
      step();
    }
  }
  at.x = to.x;
  at.z = to.z;
  for (let i = 0; i < 100; i++) step();
  return step().map((spot) => {
    const desired = groundSpot(spot, 1, 1, spot.handAngle);
    const drawn = asideOfSessions(drawnAside(desired, desired, 0, spot), to, [], []);
    return { x: to.x + drawn.x, z: to.z + drawn.z, heading: spot.angle };
  });
}

describe("a helper steps aside for its parent's request", () => {
  const first = CITY_LAYOUT.areas.map(({ slotIds }) => {
    const slot = CITY_LAYOUT.slots.find(({ id }) => id === slotIds[0]);
    if (!slot) throw new Error("No slot");
    return slot;
  });

  it("leaves no head or raised hand covered after any walk between two buildings", {
    timeout: 60_000,
  }, () => {
    const covering: string[] = [];
    let before = 0;
    const kept: string[] = [];
    const moves: number[] = [];
    const changed: Record<number, number> = {};
    for (const from of first) {
      for (const to of first) {
        if (from === to) continue;
        for (const count of [1, 2, 3]) {
          const planned = walked(from, to, count);
          const parent = { x: to.x, z: to.z, size: 1 };
          const stand = planned.map(({ x, z }) => ({ x, z }));
          for (const [i, helper] of planned.entries()) {
            if (covered(parent, helper, helper.heading) > 0) before++;
            const others = stand
              .filter((_, other) => other !== i)
              .map(({ x, z }) => ({ x, z, size: HELPER, asking: false }));
            const at = stepAside(parent, helper, others);
            // With no free place it keeps its own: counted, not judged below.
            if (at === undefined) {
              kept.push(`${from.id} to ${to.id}, helper ${i + 1} of ${count}`);
              continue;
            }
            stand[i] = at;
            const place = stand[i] as Point;
            const moved = Math.hypot(place.x - helper.x, place.z - helper.z);
            if (moved > 0) {
              moves.push(moved);
              changed[count] = (changed[count] ?? 0) + 1;
              expect(inBuilding(place)).toBe(false);
              for (const other of others) {
                expect(Math.hypot(place.x - other.x, place.z - other.z)).toBeGreaterThan(0.5);
              }
              expect(Math.hypot(place.x - to.x, place.z - to.z)).toBeGreaterThan(0.5);
            }
            const pixels = covered(parent, place, helper.heading);
            if (pixels > 0) {
              covering.push(`${from.id} to ${to.id}, helper ${i + 1} of ${count}: ${pixels} px`);
            }
          }
        }
      }
    }
    moves.sort((a, b) => a - b);
    console.log(
      `covered before ${before}, moved ${moves.length}, median ${moves[moves.length >> 1]?.toFixed(2)} m, max ${moves.at(-1)?.toFixed(2)} m, over 2 m ${moves.filter((m) => m > 2).length}, kept own place ${kept.length}, moved by crew size ${JSON.stringify(changed)}`,
    );
    expect(before).toBeGreaterThan(0);
    expect(covering).toEqual([]);
    // Here Dispatch and the other helpers leave no straight way aside: 19 px stay covered.
    expect(kept).toEqual(["workshop:0 to dispatch:0, helper 1 of 3"]);
  });

  it("leaves a helper that hides nothing where it is", () => {
    const planned = { x: 3, z: -3 };
    expect(stepAside({ x: 0, z: 0, size: 1 }, planned, [])).toBe(planned);
  });
});
