import { describe, expect, it } from "vitest";
import { agentScale } from "../../../../src/city/agents/scale.ts";
import { asideOfSessions, CrewFormation } from "../../../../src/city/crew/subagents/spots.ts";
import { CITY_LAYOUT } from "../../../../src/city/layout/index.ts";
import { EVERY_POSE, pixelsOf, STANDING, screenOf, shared } from "../../layout/drawnRobot.ts";

// M11.16: helpers keep clear of the other sessions as those are drawn.

const HELPER = agentScale("subagent");
// An edge may brush: under a twentieth of a helper's 1,843 pixels, tools and palm counted.
const BRUSH = 90;

interface Stander {
  readonly name: string;
  readonly x: number;
  readonly z: number;
  readonly heading: number;
  readonly kind: "courier" | "pip";
}

function covered(a: Stander, b: Stander, poses = STANDING): number {
  const from = screenOf(a.x, a.z);
  const to = screenOf(b.x, b.z);
  const pixels = (s: Stander) => pixelsOf(s.heading, poses, s.kind, s.kind === "pip" ? HELPER : 1);
  return shared(pixels(a), pixels(b), to.x - from.x, to.y - from.y);
}

describe("room for drawn helpers", () => {
  it("turns the visible helpers clear of another session standing by", { timeout: 120_000 }, () => {
    const covering: string[] = [];
    for (const slot of CITY_LAYOUT.slots) {
      const spots = new CrewFormation().at(slot, 1, 3).map(({ angle, radius }) => ({
        x: Math.sin(angle) * radius,
        z: Math.cos(angle) * radius,
      }));
      const first = spots[0];
      if (!first) throw new Error("No first spot");
      // Someone stopped by a request, hand up, exactly where the first helper would stand.
      const other: Stander = {
        name: "stopped",
        x: slot.x + first.x,
        z: slot.z + first.z,
        heading: slot.facing,
        kind: "courier",
      };
      const placed: { x: number; z: number }[] = [];
      for (const [index, spot] of spots.entries()) {
        const siblings = [...placed, ...spots.slice(index + 1)];
        const at = asideOfSessions(spot, slot, [{ ...other, asking: true }], siblings);
        placed.push({ x: at.x, z: at.z });
        const helper: Stander = {
          name: `${slot.id} helper ${index + 1}`,
          x: slot.x + at.x,
          z: slot.z + at.z,
          heading: Math.atan2(at.x, at.z),
          kind: "pip",
        };
        const pixels = covered(other, helper, EVERY_POSE);
        if (pixels > BRUSH) covering.push(`${helper.name}: ${pixels} px`);
        for (const [sibling, near] of placed.slice(0, -1).entries()) {
          const apart = Math.hypot(near.x - at.x, near.z - at.z);
          if (apart < 0.52) covering.push(`${helper.name}: ${apart} m from ${sibling + 1}`);
        }
      }
    }
    expect(covering).toEqual([]);
  });

  it("also turns one off the raised hand of someone asking", () => {
    const slot = CITY_LAYOUT.slots[0];
    if (!slot) throw new Error("No slot");
    const planned = { x: 0, z: 1.5 };
    // Behind and to the right of the session on screen: beside its body, across its hand.
    const other: Stander = {
      name: "asking",
      x: slot.x + planned.x + 0.05,
      z: slot.z + planned.z + 2.86,
      heading: 0,
      kind: "courier",
    };
    const overlap = (at: { x: number; z: number }) =>
      covered(
        other,
        {
          name: "helper",
          x: slot.x + at.x,
          z: slot.z + at.z,
          heading: Math.atan2(at.x, at.z),
          kind: "pip",
        },
        EVERY_POSE,
      );
    expect(overlap(planned)).toBeGreaterThan(BRUSH);
    expect(asideOfSessions(planned, slot, [other], [])).toBe(planned);
    const turned = asideOfSessions(planned, slot, [{ ...other, asking: true }], []);
    expect(overlap(turned)).toBeLessThanOrEqual(BRUSH);
  });

  it("leaves a helper that covers nobody where it was planned", () => {
    const slot = CITY_LAYOUT.slots[0];
    if (!slot) throw new Error("No slot");
    const planned = { x: 1.2, z: 0.4 };
    expect(asideOfSessions(planned, slot, [], [])).toBe(planned);
  });
});
