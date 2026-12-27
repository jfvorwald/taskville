import { describe, expect, it } from "vitest";
import type { Rect } from "../../../src/overlays/miniature/layout.ts";
import { askers, markPlaces } from "../../../src/overlays/miniature/marks.ts";
import type { Person } from "../../../src/overlays/miniature/reserved.ts";

// M11.39: the card's number on the robot that asks. Rectangles in, places out, no DOM.

const session = (x: number, y: number): Person => ({
  body: { left: x - 27, top: y - 84, right: x + 27, bottom: y + 10 },
  palm: { left: x + 14, top: y - 82, right: x + 44, bottom: y - 44 },
});
/** As small as the city draws anybody. */
const tiny = (x: number, y: number): Person => ({
  body: { left: x - 6, top: y - 17, right: x + 6, bottom: y + 2 },
});
const SIZE = { width: 20, height: 20 };
const box = (at: { left: number; top: number }): Rect => ({
  ...at,
  right: at.left + SIZE.width,
  bottom: at.top + SIZE.height,
});
const overlaps = (a: Rect, b: Rect) =>
  a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
const face = ({ body }: Person): Rect => ({
  ...body,
  bottom: body.top + (body.bottom - body.top) * 0.6,
});

const placed = (people: Record<string, Person>, asking: string[]) =>
  markPlaces(
    new Map(Object.entries(people)),
    asking.map((agentId, i) => ({ agentId, number: i + 1 })),
    SIZE,
  );

describe("who asks, and by which number", () => {
  const card = (agentId: string, number?: number) => ({
    agentId,
    ...(number === undefined ? {} : { request: { number } }),
  });

  it("is each person once, with their lowest number", () => {
    const found = askers([card("a", 3), card("b", 2), card("a", 1), card("c")]);
    expect(found).toEqual([
      { agentId: "a", number: 1 },
      { agentId: "b", number: 2 },
    ]);
  });
});

describe("where the number goes", () => {
  it.each([
    ["at its usual size", session],
    ["in the smallest window", tiny],
  ])("is under the feet, on the ring, %s", (_name, make) => {
    const person = make(500, 400);
    const found = placed({ a: person }, ["a"]).get("a") as { left: number; top: number };
    expect(found.left + SIZE.width / 2).toBe(500);
    expect(overlaps(box(found), face(person))).toBe(false);
    expect(found.top).toBeGreaterThanOrEqual(person.body.bottom - 6);
    expect(found.top).toBeLessThanOrEqual(person.body.bottom);
  });

  it("steps aside from a neighbour who stands there", () => {
    const people = { a: session(500, 400), b: session(500, 500) };
    const found = box(placed(people, ["a"]).get("a") as { left: number; top: number });
    expect(overlaps(found, people.b.body)).toBe(false);
    expect(overlaps(found, face(people.a))).toBe(false);
    expect(overlaps(found, people.a.palm as Rect)).toBe(false);
  });

  it("keeps two numbers apart", () => {
    const places = placed({ a: tiny(500, 400), b: tiny(513, 400) }, ["a", "b"]);
    const [a, b] = [...places.values()].map(box) as [Rect, Rect];
    expect(overlaps(a, b)).toBe(false);
  });

  it("is nowhere for somebody who is not drawn", () => {
    expect(placed({}, ["a"]).size).toBe(0);
  });
});
