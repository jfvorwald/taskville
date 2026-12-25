import { describe, expect, it } from "vitest";
import { routeDots } from "../../../src/city/movement/routeDots.ts";

// M11.16: the dotted ground route of a walk. The dots are counted from the destination, so they
// stay where they are while the walker comes along them.

const WAY = [
  { x: 0, z: 0 },
  { x: 3, z: 0 },
  { x: 3, z: 2 },
];
const laid = (way: readonly { x: number; z: number }[], capacity = 100) => {
  const dots: [number, number][] = [];
  const [start = { x: 0, z: 0 }, ...rest] = way;
  routeDots(start, rest, 0.5, 0.6, capacity, (x, z) =>
    dots.push([Number(x.toFixed(3)), Number(z.toFixed(3))]),
  );
  return dots;
};

describe("route dots", () => {
  it("lie along the whole way, from the destination to just short of the walker", () => {
    const dots = laid(WAY);
    expect(dots).toHaveLength(9);
    expect(dots[0]).toEqual([3, 2]);
    expect(dots[4]).toEqual([3, 0]);
    expect(dots[5]).toEqual([2.5, 0]);
    expect(dots[8]).toEqual([1, 0]);
  });

  it("stay where they are as the walker comes along", () => {
    const later = laid([{ x: 0.3, z: 0 }, ...WAY.slice(1)]);
    expect(later).toEqual(laid(WAY).slice(0, later.length));
  });

  it("are none without a way, and never more than there is room for", () => {
    expect(laid([])).toEqual([]);
    expect(laid([{ x: 1, z: 1 }])).toEqual([]);
    expect(laid(WAY, 3)).toHaveLength(3);
  });

  it("returns how many it laid", () => {
    const [start = { x: 0, z: 0 }, ...rest] = WAY;
    expect(routeDots(start, rest, 0.5, 0.6, 100, () => {})).toBe(9);
  });
});
