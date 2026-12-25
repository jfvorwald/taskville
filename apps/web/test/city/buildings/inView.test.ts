// M11.14: a place's sign goes when its building has left the view, corners included.
import { describe, expect, it } from "vitest";
import { hullInView } from "../../../src/city/buildings/inView.ts";

type Point = readonly [x: number, y: number];
const turn = ([x, y]: Point): Point => [-y, x];
const turned = (points: readonly Point[], times: number) =>
  Array.from({ length: times }).reduce<readonly Point[]>((held) => held.map(turn), points);

describe.each([0, 1, 2, 3])("a shape at the viewport edge, turned %i times", (times) => {
  it.each<[string, boolean, readonly Point[]]>([
    [
      "inside",
      true,
      [
        [0, 0],
        [0.1, 0.2],
        [0.2, 0],
      ],
    ],
    [
      "covering the whole view",
      true,
      [
        [-3, -3],
        [3, -3],
        [0, 9],
      ],
    ],
    [
      "crossing it with no vertex inside",
      true,
      [
        [-2, 0],
        [2, 0.1],
        [2, 0],
      ],
    ],
    [
      "cutting the corner",
      true,
      [
        [0.5, 1.05],
        [1.05, 0.5],
        [2, 2],
      ],
    ],
    [
      "past one edge",
      false,
      [
        [1.1, -3],
        [1.1, 3],
        [2, 0],
      ],
    ],
    [
      "past the corner, though each axis still overlaps",
      false,
      [
        [0.98, 1.3],
        [1.3, 0.98],
        [2, 2],
      ],
    ],
    [
      "far past the corner on a shallow line",
      false,
      [
        [-0.5, 2],
        [1.2, 0.9],
        [3, 3],
      ],
    ],
    [
      "on a shallow line that reaches in",
      true,
      [
        [-0.5, 1.1],
        [1.2, 0.9],
        [3, 3],
      ],
    ],
  ])("%s", (_name, expected, points) => {
    expect(hullInView(turned(points, times))).toBe(expected);
  });

  it("agrees with sampling the hull of random triangles", () => {
    let seed = 11 + times;
    const random = () => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return (seed / 0x7fffffff) * 6 - 3;
    };
    const wrong: string[] = [];
    for (let i = 0; i < 400; i++) {
      const points: Point[] = [
        [random(), random()],
        [random(), random()],
        [random(), random()],
      ];
      const [a, b, c] = points as [Point, Point, Point];
      let nearest = Infinity;
      for (let p = 0; p <= 100; p++) {
        for (let q = 0; q <= 100 - p; q++) {
          const at = (axis: 0 | 1) => (a[axis] * p + b[axis] * q + c[axis] * (100 - p - q)) / 100;
          nearest = Math.min(nearest, Math.max(Math.abs(at(0)), Math.abs(at(1))));
        }
      }
      // Samples are up to 0.06 apart, so skip shapes that only graze the edge.
      if (Math.abs(nearest - 1) < 0.08) continue;
      if (hullInView(points) !== nearest < 1) wrong.push(JSON.stringify(points));
    }
    expect(wrong).toEqual([]);
  });
});
