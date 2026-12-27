import { describe, expect, it } from "vitest";
import { CITY_LAYOUT } from "../../../src/city/layout/index.ts";
import { agentAnchorId } from "../../../src/city/movement/anchorId.ts";
import { drawnWays } from "../../../src/city/movement/ways.ts";
import { createAnchorSource } from "../../../src/overlays/host/anchors.ts";
import { doors, person, ways } from "../../../src/overlays/miniature/reserved.ts";

// M11.18: what a card must keep clear of. All data is synthetic.

/** A flat view, 1440 by 900: 20 px to the meter, the origin mid screen, +z down the screen. */
const VIEW = { width: 1440, height: 900 };
const ACROSS = 40 / VIEW.width;
const UP = 40 / VIEW.height;
const MATRIX = [ACROSS, 0, 0, 0, 0, UP, 0, 0, 0, -UP, 0.001, 0, 0, 0, 0, 1];

/** A session agent whose feet are `below` pixels under the bottom edge. */
function standing(below: number) {
  const anchors = createAnchorSource();
  anchors.setProjection(MATRIX, VIEW);
  anchors.setAnchor(agentAnchorId("a"), [0, 4.4, (VIEW.height / 2 + below) / 20]);
  return anchors;
}

describe("person", () => {
  it("keeps the body and hand of someone who asks, though their feet are below the view", () => {
    const found = person(standing(20), "a", true);
    expect(found?.body.top).toBeLessThan(VIEW.height);
    expect(found?.palm?.top).toBeLessThan(VIEW.height);
  });

  it("keeps what shows of anyone clear, and marks one who does not ask as out of view", () => {
    const found = person(standing(20), "a", false);
    expect(found?.body.top).toBeLessThan(VIEW.height);
    expect(found?.out).toBe(true);
    expect(person(standing(20), "a", true)?.out).toBeUndefined();
  });

  it("has nothing of someone who is wholly out of view", () => {
    expect(person(standing(400), "a", true)).toBeUndefined();
    expect(person(standing(400), "a", false)).toBeUndefined();
  });
});

describe("what a card leaves in view", () => {
  it("is the path of whoever walks, leg by leg from their feet, as high as its marks lie", () => {
    const anchors = standing(-550);
    drawnWays(anchors).set("a", [
      { x: 5, z: 0 },
      { x: 5, z: 10 },
    ]);
    // Somebody whose body is gone has no path either.
    drawnWays(anchors).set("gone", [{ x: 1, z: 1 }]);
    const found = ways(anchors).map((leg) =>
      Object.fromEntries(Object.entries(leg).map(([key, value]) => [key, Math.round(value)])),
    );
    expect(found).toEqual([
      { x1: 720, y1: 348, x2: 820, y2: 448, reach: 11 },
      { x1: 820, y1: 448, x2: 820, y2: 648, reach: 11 },
    ]);
  });

  it("is each place's door, which takes less than the place itself", () => {
    const found = doors(standing(0));
    expect(found).toHaveLength(CITY_LAYOUT.areas.length);
    for (const { left, right } of found) {
      expect(right - left).toBeGreaterThan(0);
      expect(right - left).toBeLessThan(6 * 20);
    }
  });
});
