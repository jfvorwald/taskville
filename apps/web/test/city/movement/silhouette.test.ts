import { describe, expect, it } from "vitest";
import { CITY_LAYOUT } from "../../../src/city/layout/index.ts";
import { silhouettes } from "../../../src/city/movement/silhouette.ts";

// M11.16: a robot that stops with its hand raised should cover nobody in the default desktop
// view, where +x runs to the lower right and +z to the lower left.

const covers = silhouettes(CITY_LAYOUT);
const at = { x: 0, z: 0 };

describe("silhouettes on screen", () => {
  it("cover one another where the bodies or the raised hand lie over someone", () => {
    expect(covers(at, at, false)).toBe(true);
    // Far apart on the ground, yet one behind the other on screen.
    expect(covers(at, { x: -1.5, z: -1.5 }, false)).toBe(true);
    // To the screen's right only the raised hand reaches.
    expect(covers(at, { x: 1.2, z: -1.2 }, false)).toBe(true);
  });

  it("leave one another alone when there is room", () => {
    expect(covers(at, { x: 4, z: -4 }, false)).toBe(false);
    expect(covers(at, { x: 4, z: 4 }, false)).toBe(false);
    // The same distance to the screen's left, where no hand is, is clear.
    expect(covers(at, { x: -1.2, z: 1.2 }, false)).toBe(false);
    // Unless the other holds its own hand up toward this one.
    expect(covers(at, { x: -1.2, z: 1.2 }, true)).toBe(true);
  });
});
