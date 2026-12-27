import type { Rect } from "./layout.ts";
import type { Person } from "./reserved.ts";

// M11.39: the card's number on the robot that asks, so that a card belongs to it at a glance.
// The number stands under its feet, on the request's ring, and steps aside only for a neighbour.

export interface Asker {
  readonly agentId: string;
  readonly number: number;
}

/** Everyone who asks, once each, by the lowest number of theirs. */
export function askers(
  cards: readonly { readonly agentId: string; readonly request?: { readonly number: number } }[],
): Asker[] {
  const lowest = new Map<string, number>();
  for (const { agentId, request } of cards) {
    if (request === undefined) continue;
    lowest.set(agentId, Math.min(lowest.get(agentId) ?? request.number, request.number));
  }
  return [...lowest]
    .map(([agentId, number]) => ({ agentId, number }))
    .sort((a, b) => a.number - b.number);
}

type Size = { readonly width: number; readonly height: number };

const overlap = (a: Rect, b: Rect) =>
  a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;

/** How far up a person's box their feet stand, as a part of its height (`reserved.ts`). */
const UNDER_FEET = 0.1;
/** How much of the box the number under the feet may take: ring and floor, no more. */
const ON_THE_RING = 0.04;

/** Where a number may stand by its person, the best first. None reaches the face. */
function places({ body }: Person, { width, height }: Size): Rect[] {
  const tall = body.bottom - body.top;
  const middle = (body.left + body.right) / 2 - width / 2;
  const under = body.bottom - tall * ON_THE_RING;
  const feet = body.bottom - tall * UNDER_FEET - height / 2;
  return [
    [middle, under],
    [body.left - width, feet],
    [body.right, feet],
    [body.left - width, under],
    [body.right, under],
    // Where a crowd stands round their feet: over the head.
    [middle, body.top - height],
  ].map(([x = 0, y = 0]) => {
    const left = Math.round(x);
    const top = Math.round(y);
    return { left, top, right: left + width, bottom: top + height };
  });
}

/**
 * Each number's place: clear of everybody else, of every raised hand and of the other numbers
 * where one such is by its person, and under its feet where none is.
 */
export function markPlaces(
  people: ReadonlyMap<string, Person>,
  asking: readonly Asker[],
  size: Size,
): Map<string, Rect> {
  const found = new Map<string, Rect>();
  for (const { agentId } of asking) {
    const person = people.get(agentId);
    if (person === undefined || person.out === true) continue;
    const taken = [...found.values()];
    for (const [id, { body, palm }] of people) {
      if (id !== agentId) taken.push(body);
      if (palm !== undefined) taken.push(palm);
    }
    const all = places(person, size);
    const clear = all.find((place) => !taken.some((other) => overlap(place, other)));
    found.set(agentId, clear ?? (all[0] as Rect));
  }
  return found;
}
