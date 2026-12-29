import { describe, expect, it } from "vitest";
import type { Rect } from "../../../src/overlays/miniature/layout.ts";
import { askers, chosenCards, markPlaces } from "../../../src/overlays/miniature/marks.ts";
import { requestRef } from "../../../src/overlays/miniature/model.ts";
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

const VIEW = { width: 1000, height: 700 };
const placed = (people: Record<string, Person>, asking: string[]) =>
  markPlaces(
    new Map(Object.entries(people)),
    asking.map((agentId, i) => ({ agentId, number: i + 1 })),
    SIZE,
    VIEW,
  );

describe("who asks, and by which number", () => {
  const card = (agentId: string, number?: number) => ({
    agentId,
    ...(number === undefined ? {} : { request: { number } }),
  });

  it("is each person once, with their lowest number and how many they ask", () => {
    const found = askers([card("a", 3), card("b", 2), card("a", 1), card("c")]);
    expect(found).toEqual([
      { agentId: "a", number: 1, many: 2 },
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

  const whole = (at: Rect) =>
    at.left >= 0 && at.top >= 0 && at.right <= VIEW.width && at.bottom <= VIEW.height;

  it.each([
    ["the feet in the last pixels at the bottom", session(500, VIEW.height - 13)],
    ["the feet in the last pixels, in the smallest window", tiny(500, VIEW.height - 5)],
    ["half past the left side", session(2, 400)],
    ["half past the right side", session(VIEW.width - 2, 400)],
    ["at the bottom left corner", session(10, VIEW.height - 13)],
    ["at the bottom right corner", session(VIEW.width - 10, VIEW.height - 13)],
    ["taller than the view", { body: { left: 470, top: -10, right: 530, bottom: 705 } }],
    // Mostly in view, and yet none of the places beside it is.
    ["cornered", { body: { left: -8, top: 637, right: 22, bottom: 697 } }],
    ["cornered, in the smallest window", tiny(VIEW.width - 4, VIEW.height - 3)],
  ])("is whole inside the view and off the face, %s", (_name, person) => {
    const found = box(placed({ a: person }, ["a"]).get("a") as { left: number; top: number });
    expect(whole(found)).toBe(true);
    // A robot that fills the view has its face over most of it.
    if (person.body.top > 0) expect(overlaps(found, face(person))).toBe(false);
  });

  it("moves up from the edge rather than onto a neighbour", () => {
    const y = VIEW.height - 13;
    const near = [session(446, y), session(554, y), session(500, 600)];
    const people = { a: session(500, y), b: near[0], c: near[1], d: near[2] };
    const found = box(
      placed(people as Record<string, Person>, ["a"]).get("a") as { left: number; top: number },
    );
    expect(whole(found)).toBe(true);
    expect(near.filter(({ body }) => overlaps(found, body))).toEqual([]);
  });

  it("stays by a robot that is mostly out of view, not dragged into it", () => {
    const person = session(-60, 400);
    const found = placed({ a: person }, ["a"]).get("a") as { left: number; top: number };
    expect(found.left + SIZE.width / 2).toBe(-60);
  });

  it("is nowhere for somebody who is not drawn", () => {
    expect(placed({}, ["a"]).size).toBe(0);
  });
});

// M11.42: aside of the feet and low, the number stood by the head of a robot walking past.
it("is over the head, not down by whoever walks past in front", () => {
  const helper: Person = { body: { left: 415, top: 364, right: 450, bottom: 430 } };
  const people = { a: session(465, 436), helper, passing: session(480, 520) };
  const found = box(placed(people, ["a"]).get("a") as { left: number; top: number });
  expect(found.bottom).toBeLessThanOrEqual(people.a.body.top);
});

describe("which cards the chosen person lights (M11.59)", () => {
  const own = { key: "agent:a", agentId: "a" };
  const asks = (number: number) => ({
    key: `r${number}`,
    agentId: "a",
    projectId: "p",
    request: { number, id: `id-${number}`, refs: `${requestRef("p", `id-${number}`)}` },
  });
  // The longest wait first, as the cards come. A new request takes the lowest free number, so the
  // third here is newer than the second.
  const all = [asks(2), asks(3), asks(1), { key: "agent:b", agentId: "b" }];

  it("is the request that was opened, and no other of theirs", () => {
    expect([...chosenCards(all, "a", "id-3")]).toEqual(["r3"]);
  });

  it("is their longest wait where only the person was chosen, as in the panel", () => {
    expect([...chosenCards(all, "a", undefined)]).toEqual(["r2"]);
  });

  it("is nothing once the opened request has no card", () => {
    expect([...chosenCards(all, "a", "id-9")]).toEqual([]);
  });

  it("is the person's own card where they ask nothing", () => {
    expect([...chosenCards([own, { key: "agent:b", agentId: "b" }], "a", undefined)]).toEqual([
      "agent:a",
    ]);
    expect([...chosenCards(all, null, undefined)]).toEqual([]);
  });
});
