import { describe, expect, it } from "vitest";
import { agentScale } from "../../../../src/city/agents/scale.ts";
import {
  CrewFormation,
  clearOfParent,
  groundSpot,
} from "../../../../src/city/crew/subagents/spots.ts";
import { CITY_LAYOUT } from "../../../../src/city/layout/index.ts";
import { type Pose, pixelsOf, screenOf, shared } from "../../layout/drawnRobot.ts";

// M11.24: a session and its three helpers are four separate bodies, at the door, on the way and
// at their places.

const HELPER = agentScale("subagent");
// An edge may brush: under a twentieth of a helper's 1,843 pixels.
const BRUSH = 90;
// What no place found so far keeps apart: raised palms in the back of the Workshop, and at one
// Archives desk the only first place that is off the waiting line and in view (M11.35).
const LIMITS = [
  "workshop:1 at 1: helper 2 and helper 3 share 141 px",
  "archives:2 at 1: the parent and helper 1 share 112 px",
];
const NAMES = ["the parent", "helper 1", "helper 2", "helper 3"];

describe("a family as it is drawn", () => {
  it("is four separate bodies at every workstation", { timeout: 120_000 }, () => {
    const covering: string[] = [];
    for (const slot of CITY_LAYOUT.slots) {
      const spots = new CrewFormation().at(slot, 1, 3);
      for (const outward of [0, 0.25, 0.5, 0.75, 1]) {
        // On the way it faces out or back home; at its place it faces out, and may ask. Working
        // tools swing further and may brush.
        const poses: Pose[] = outward === 1 ? [{}, { asking: true }] : [{}];
        for (const turn of outward === 1 ? [0] : [0, Math.PI]) {
          const bodies = [
            { x: slot.x, z: slot.z, pixels: pixelsOf(slot.turned, poses) },
            ...spots.map((spot) => {
              const way = groundSpot(spot, 1, outward, spot.handAngle);
              const at = clearOfParent(way, 0, spot.radius, undefined, spot.hand);
              return {
                x: slot.x + at.x,
                z: slot.z + at.z,
                pixels: pixelsOf(way.angle + turn, poses, "pip", HELPER),
              };
            }),
          ];
          for (const [i, a] of bodies.entries()) {
            for (const [j, b] of bodies.entries()) {
              if (j <= i) continue;
              const from = screenOf(a.x, a.z);
              const to = screenOf(b.x, b.z);
              const pixels = shared(a.pixels, b.pixels, to.x - from.x, to.y - from.y);
              if (pixels > BRUSH) {
                covering.push(
                  `${slot.id} at ${outward}: ${NAMES[i]} and ${NAMES[j]} share ${pixels} px`,
                );
              }
            }
          }
        }
      }
    }
    expect(covering).toEqual(LIMITS);
  });

  // By the bar the second helper is drawn straight out, not by its door.
  it("keeps every handover clear of one that is drawn straight out", () => {
    const byTheBar = { x: 10.2, z: -1.8 };
    const spots = new CrewFormation().at(byTheBar, 1, 3);
    expect(spots.some(({ handAngle }) => handAngle !== undefined)).toBe(true);
    const handovers = spots.map((spot) => {
      const way = groundSpot(spot, 1, 0, spot.handAngle);
      const at = clearOfParent(way, 0, spot.radius, undefined, spot.hand);
      return screenOf(byTheBar.x + at.x, byTheBar.z + at.z);
    });
    const onTop = handovers.flatMap((a, i) =>
      handovers.flatMap((b, j) =>
        j > i && Math.abs(a.x - b.x) < 28 && Math.abs(a.y - b.y) < 46 ? [`${i} and ${j}`] : [],
      ),
    );
    expect(onTop).toEqual([]);
  });
});
