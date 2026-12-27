import { describe, expect, it } from "vitest";
import { CITY_LAYOUT as L } from "../../../src/city/layout/index.ts";
import { EVERY_POSE, pixelsOf, STANDING, screenOf, shared } from "./drawnRobot.ts";

// M11.35: the raised hand of one who asks does not lie on another robot. A session with no area
// stands at the plaza's center, so that place may not put its hand over a desk or a plaza place.

const WORK = { workshop: "workshop", test_lab: "testLab", archives: "archives" } as const;

// What the asking robot has that the standing one does not, on the side of the raised hand.
const standing = pixelsOf(0, STANDING);
const HAND = new Set(
  [...pixelsOf(0, [{ asking: true }])].filter(
    (p) => !standing.has(p) && Number(p.split(",")[0]) > 14,
  ),
);

describe("the raised hand on the plaza", () => {
  it("lies on no desk and no plaza place when the one who asks stands at the center", () => {
    const center = L.graph.nodes.find(({ id }) => id === L.plazaNodeId);
    if (!center) throw new Error("no plaza center");
    const at = screenOf(center.x, center.z);
    const others = [
      ...L.slots.map((slot) => {
        const work = EVERY_POSE.find(
          (pose) => pose.work === WORK[slot.id.split(":")[0] as keyof typeof WORK],
        );
        return { name: slot.id, ...slot, pixels: pixelsOf(slot.facing, [{}, work ?? {}]) };
      }),
      ...L.graph.nodes
        .filter(({ kind, id }) => kind === "plaza" && id !== L.plazaNodeId)
        .map((node) => ({ name: node.id, x: node.x, z: node.z, pixels: standing })),
    ];
    const covered: string[] = [];
    for (const other of others) {
      const there = screenOf(other.x, other.z);
      // One that stands nearer the viewer is drawn over the hand, not under it.
      if (there.y > at.y) continue;
      const px = shared(HAND, other.pixels, there.x - at.x, there.y - at.y);
      if (px > 0) covered.push(`${other.name}: ${px} px`);
    }
    expect(covered).toEqual([]);
  });
});
