import { Box3, Ray, Vector3 } from "three";
import { describe, expect, it } from "vitest";
import { buildingParts } from "../../../src/city/buildings/parts.ts";
import { CITY_CAMERA, CITY_LAYOUT, cameraPosition } from "../../../src/city/layout/index.ts";
import { eachTriangle } from "./drawnRobot.ts";

// M11.16: no workstation is behind a building in the default view.

const { slots, areas } = CITY_LAYOUT;
const eye = cameraPosition(CITY_CAMERA);
const { target } = CITY_CAMERA;
// The camera is orthographic: every line of sight runs the same way.
const TOWARD_EYE = new Vector3(eye.x - target.x, eye.y - target.y, eye.z - target.z).normalize();
const BUILDINGS = areas.flatMap((area) =>
  buildingParts(area).map(({ position, size }) => ({
    id: area.id,
    box: new Box3().setFromCenterAndSize(
      new Vector3(position.x, position.y, position.z),
      new Vector3(size.x, size.y, size.z),
    ),
  })),
);

describe("a clear view of the workstations", () => {
  it.each(slots)("shows the whole robot at $id, its raised palm too", (slot) => {
    const behind = new Set<string>();
    const ray = new Ray(new Vector3(), TOWARD_EYE);
    const hit = new Vector3();
    eachTriangle(slot.facing, [{}, { asking: true }], "courier", 1, (...corners) => {
      for (const corner of corners) {
        ray.origin.set(slot.x + corner.x, corner.y, slot.z + corner.z);
        for (const { id, box } of BUILDINGS) {
          if (ray.intersectBox(box, hit)) behind.add(id);
        }
      }
    });
    expect([...behind]).toEqual([]);
  });
});
