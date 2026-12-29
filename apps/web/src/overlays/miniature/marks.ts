import type { Rect } from "./layout.ts";
import { requestRef } from "./model.ts";
import type { Person } from "./reserved.ts";

// M11.39: the card's number on the robot that asks, so that a card belongs to it at a glance.
// The number stands under its feet, on the request's ring, and steps aside only for a neighbour.

export interface Asker {
  readonly agentId: string;
  readonly number: number;
  /** How many they ask, where more than one (M11.59). */
  readonly many?: number;
}

/**
 * The cards the chosen person lights: their own, but of several requests only the one the panel is
 * of. It is the one asked for, or, where only the person was chosen, their longest wait: `cards`
 * hold the requests in that order, and their numbers do not follow it (M11.59).
 */
export function chosenCards(
  cards: readonly {
    readonly key: string;
    readonly agentId: string;
    readonly projectId?: string;
    readonly request?: { readonly number: number; readonly id: string; readonly refs: string };
  }[],
  agentId: string | null,
  asked: string | undefined,
): ReadonlySet<string> {
  const theirs = cards.filter((card) => card.agentId === agentId);
  const requests = theirs.filter((card) => card.request !== undefined);
  if (requests.length === 0) return new Set(theirs.map((card) => card.key));
  const one =
    asked === undefined
      ? requests[0]
      : requests.find(
          ({ projectId = "", request }) =>
            request?.id === asked ||
            request?.refs.split(" ").includes(requestRef(projectId, asked)),
        );
  return new Set(one === undefined ? [] : [one.key]);
}

/** Everyone who asks, once each, by the lowest number of theirs. */
export function askers(
  cards: readonly { readonly agentId: string; readonly request?: { readonly number: number } }[],
): Asker[] {
  const found = new Map<string, number[]>();
  for (const { agentId, request } of cards) {
    if (request === undefined) continue;
    found.set(agentId, [...(found.get(agentId) ?? []), request.number]);
  }
  return [...found]
    .map(([agentId, numbers]) => ({
      agentId,
      number: Math.min(...numbers),
      ...(numbers.length > 1 ? { many: numbers.length } : {}),
    }))
    .sort((a, b) => a.number - b.number);
}

type Size = { readonly width: number; readonly height: number };

const overlap = (a: Rect, b: Rect) =>
  a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;

/** How far up a person's box their feet stand, as a part of its height (`reserved.ts`). */
const UNDER_FEET = 0.1;
/** How much of the box the number under the feet may take: ring and floor, no more. */
const ON_THE_RING = 0.04;
/** How far down a person's box their face reaches. */
const FACE = 0.6;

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
    // Where a crowd stands round their feet: over the head. Lower, it is over somebody in front.
    [middle, body.top - height],
    [body.left - width, under],
    [body.right, under],
  ].map(([x = 0, y = 0]) => {
    const left = Math.round(x);
    const top = Math.round(y);
    return { left, top, right: left + width, bottom: top + height };
  });
}

const whole = (at: Rect, view: Size) =>
  at.left >= 0 && at.top >= 0 && at.right <= view.width && at.bottom <= view.height;

/** Whether at least half of a person is in view. */
function mostlySeen({ body }: Person, view: Size): boolean {
  const across = Math.min(body.right, view.width) - Math.max(body.left, 0);
  const down = Math.min(body.bottom, view.height) - Math.max(body.top, 0);
  const seen = Math.max(across, 0) * Math.max(down, 0);
  return seen * 2 >= (body.right - body.left) * (body.bottom - body.top);
}

/** The place moved just far enough to be whole in view. */
function within({ left, top, right, bottom }: Rect, view: Size): Rect {
  const x = Math.max(0, Math.min(left, view.width - (right - left))) - left;
  const y = Math.max(0, Math.min(top, view.height - (bottom - top))) - top;
  return { left: left + x, top: top + y, right: right + x, bottom: bottom + y };
}

/**
 * Where a number may be by its person: the places that are whole in view, then the others brought
 * in for a person who is mostly seen. With no whole place it stays by one who is not.
 */
function inView(person: Person, size: Size, view: Size): Rect[] {
  const all = places(person, size);
  const seen = all.filter((place) => whole(place, view));
  if (!mostlySeen(person, view)) return seen.length > 0 ? seen : all;
  const cut = all.filter((place) => !whole(place, view));
  return [...seen, ...cut.map((place) => within(place, view))];
}

/** The part of a person no number covers: a place brought in from the edge could. */
const face = ({ body }: Person): Rect => ({
  ...body,
  bottom: body.top + (body.bottom - body.top) * FACE,
});

/**
 * Each number's place: whole in view, and clear of everybody else, of every raised hand, of its own
 * person's face and of the other numbers where one such is by its person.
 */
export function markPlaces(
  people: ReadonlyMap<string, Person>,
  asking: readonly Asker[],
  /** One size for all of them, or each one's own: a number that says how many is wider. */
  size: Size | ReadonlyMap<string, Size>,
  view: Size,
): Map<string, Rect> {
  const found = new Map<string, Rect>();
  for (const { agentId } of asking) {
    const person = people.get(agentId);
    if (person === undefined || person.out === true) continue;
    const taken = [...found.values(), face(person)];
    for (const [id, { body, palm }] of people) {
      if (id !== agentId) taken.push(body);
      if (palm !== undefined) taken.push(palm);
    }
    const own = "get" in size ? size.get(agentId) : size;
    if (own === undefined) continue;
    const open = inView(person, own, view);
    const clear = open.find((place) => !taken.some((other) => overlap(place, other)));
    found.set(agentId, clear ?? (open[0] as Rect));
  }
  return found;
}
