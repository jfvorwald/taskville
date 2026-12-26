import { describe, expect, it } from "vitest";
import { agentAnchorId } from "../../../src/city/movement/anchorId.ts";
import { createAnchorSource } from "../../../src/overlays/host/anchors.ts";
import { person } from "../../../src/overlays/miniature/reserved.ts";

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
