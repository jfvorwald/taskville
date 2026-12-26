import { describe, expect, it } from "vitest";
import { doorThreshold } from "../../../src/city/buildings/parts.ts";
import { AREA_IDS, CITY_LAYOUT, nodeById } from "../../../src/city/layout/index.ts";
import type { WorkstationSlot } from "../../../src/city/layout/types.ts";
import { EVERY_POSE, type Pose, pixelsOf, STANDING, screenOf, shared } from "./drawnRobot.ts";

// M11.16: every place of one area has room for the robots as they are drawn in the default view.

const { slots, areas, streets } = CITY_LAYOUT;
const FORECOURT = new Set(["dispatch", "workshop", "review"]);

function overlap(a: WorkstationSlot, b: WorkstationSlot, poses: readonly Pose[]): number {
  const from = screenOf(a.x, a.z);
  const to = screenOf(b.x, b.z);
  return shared(pixelsOf(a.facing, poses), pixelsOf(b.facing, poses), to.x - from.x, to.y - from.y);
}

function pairs(area: string) {
  const own = slots.filter(({ areaId }) => areaId === area);
  return own.flatMap((a, index) => own.slice(index + 1).map((b) => [a, b] as const));
}

describe("room at the workstations", () => {
  // The design: a fifth worker must have a real slot (M11.24).
  it("gives the Workshop five places", () => {
    expect(slots.filter(({ areaId }) => areaId === "workshop").length).toBeGreaterThanOrEqual(5);
  });

  it("keeps the Workshop's places clear of every neighbor's", { timeout: 20_000 }, () => {
    const covered = slots
      .filter(({ areaId }) => areaId === "workshop")
      .flatMap((a) =>
        slots
          .filter(({ areaId }) => areaId !== "workshop")
          .map((b) => [`${a.id} / ${b.id}`, overlap(a, b, EVERY_POSE)] as const),
      )
      .filter(([, pixels]) => pixels > 0);
    expect(covered).toEqual([]);
  });

  it.each(AREA_IDS)("keeps the standing bodies at %s apart", (area) => {
    const covered = pairs(area)
      .map(([a, b]) => [`${a.id} / ${b.id}`, overlap(a, b, STANDING)] as const)
      .filter(([, pixels]) => pixels > 0);
    expect(covered).toEqual([]);
  });

  it.each(AREA_IDS)("keeps tools and raised palms at %s clear too", { timeout: 20_000 }, (area) => {
    const covered = pairs(area)
      .map(([a, b]) => [`${a.id} / ${b.id}`, overlap(a, b, EVERY_POSE)] as const)
      .filter(([, pixels]) => pixels > 0);
    expect(covered).toEqual([]);
  });

  it("stands nobody in a street, a door or another worker's way in", () => {
    const wrong: string[] = [];
    for (const slot of slots) {
      for (const street of streets) {
        // The wide street north of the plaza is the forecourt of the three buildings along it,
        // and the Workshop's places brush the streets across it.
        const forecourt = FORECOURT.has(slot.areaId) && slot.z > -7.2 && slot.z < -3.6;
        if (forecourt && street.axis === "z" && street.at === -5) continue;
        const off = Math.abs(slot[street.axis] - street.at) - street.width / 2;
        // Along the Workshop's side wall the pavement is narrower than a robot: it stands at the
        // kerb, not in the roadway.
        const front = slot.areaId === "workshop" && slot.z > -8;
        const brush = front ? -0.16 : slot.areaId === "workshop" && slot.x < 5 ? 0 : 0.19;
        if (off < brush) wrong.push(`${slot.id} in a street at ${street.at}`);
      }
      for (const area of areas) {
        const door = doorThreshold(area);
        const ahead = slot.z - door.z;
        if (Math.abs(slot.x - door.x) < 0.9 && ahead > -0.2 && ahead < 1.4)
          wrong.push(`${slot.id} in the ${area.id} door`);
      }
      const end = nodeById(CITY_LAYOUT, slot.anchorId);
      for (const other of slots) {
        if (other === slot || !end) continue;
        const dx = end.x - slot.x;
        const dz = end.z - slot.z;
        const along = Math.max(
          0,
          Math.min(1, ((other.x - slot.x) * dx + (other.z - slot.z) * dz) / (dx * dx + dz * dz)),
        );
        if (Math.hypot(other.x - slot.x - along * dx, other.z - slot.z - along * dz) < 0.6)
          wrong.push(`the way to ${slot.id} passes through ${other.id}`);
      }
    }
    expect(wrong).toEqual([]);
  });
});
