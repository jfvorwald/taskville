import { describe, expect, it } from "vitest";
import {
  type LayoutCard,
  type LayoutRequest,
  type LayoutResult,
  layoutCards,
  type PlacedCard,
  type Rect,
} from "../../../src/overlays/miniature/layout.ts";

// M11.18: the cards beside the city. Rectangles in, positions out, no DOM.

const VIEW = { width: 1440, height: 900 };
/** Header, foot line. */
const CHROME: Rect[] = [
  { left: 0, top: 0, right: 1440, bottom: 64 },
  { left: 0, top: 850, right: 1440, bottom: 900 },
];

const body = (x: number, y: number, helper = false): Rect =>
  helper
    ? { left: x - 17, top: y - 58, right: x + 17, bottom: y + 7 }
    : { left: x - 27, top: y - 84, right: x + 27, bottom: y + 10 };

/** A small generator, so that a crowd is the same on every run. */
function seeded(seed: number) {
  let state = seed;
  return () => {
    state = (state * 48271) % 2147483647;
    return state / 2147483647;
  };
}

interface Crowd {
  readonly request: LayoutRequest;
  readonly bodies: ReadonlyMap<string, Rect>;
  readonly reserved: readonly Rect[];
}

/** People standing in the middle of the view, apart from one another, decisions first. */
function crowd(count: number, seed: number, options: { sidebar?: boolean; long?: boolean } = {}) {
  const random = seeded(seed);
  // The places of a loose grid, shuffled and jittered: 4 rows of 9 (6 beside a sidebar).
  const columns = options.sidebar ? 6 : 9;
  const places = Array.from({ length: columns * 4 }, (_, i) => ({ i, at: random() }))
    .sort((a, b) => a.at - b.at)
    .slice(0, count);
  const feet = places.map(({ i }) => ({
    x: Math.round(370 + (i % columns) * 86 + random() * 16),
    y: Math.round(300 + Math.floor(i / columns) * 118 + random() * 12),
  }));
  const bodies = new Map(feet.map((f, i) => [`p${i}`, body(f.x, f.y)]));
  const decisions = Math.min(3, Math.ceil(count / 4));
  const cards: LayoutCard[] = feet.map((_, i) => {
    const decision = i < decisions;
    const width = decision ? 330 : options.long ? 300 : 250;
    const height = decision ? 108 : options.long ? 98 : 74;
    return { id: `p${i}`, width, height, decision, body: bodies.get(`p${i}`) as Rect };
  });
  const sidebar: Rect[] = options.sidebar ? [{ left: 968, top: 64, right: 1424, bottom: 884 }] : [];
  const reserved = [...CHROME, ...sidebar, ...bodies.values()];
  return {
    request: {
      viewport: VIEW,
      reserved,
      cards,
      row: { width: 360, height: 48 },
    },
    bodies,
    reserved,
  } satisfies Crowd;
}

const rect = (c: PlacedCard): Rect => ({
  left: c.left,
  top: c.top,
  right: c.left + c.width,
  bottom: c.top + c.height,
});

const overlaps = (a: Rect, b: Rect) =>
  a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;

/** Whether a line runs inside a rectangle, by walking along it. */
function runsThrough(
  { x1, y1, x2, y2 }: { x1: number; y1: number; x2: number; y2: number },
  r: Rect,
): boolean {
  const steps = Math.ceil(Math.hypot(x2 - x1, y2 - y1) / 2) || 1;
  for (let i = 0; i <= steps; i++) {
    const x = x1 + ((x2 - x1) * i) / steps;
    const y = y1 + ((y2 - y1) * i) / steps;
    if (x > r.left + 1 && x < r.right - 1 && y > r.top + 1 && y < r.bottom - 1) return true;
  }
  return false;
}

/** Everything a finished layout must hold, whatever the crowd. */
function faults(request: LayoutRequest, result: LayoutResult): string[] {
  const found: string[] = [];
  const all = result.row === undefined ? request.reserved : [...request.reserved, result.row];
  const shown = new Set(result.placed.map((c) => c.id));
  for (const card of request.cards) {
    const listed = result.overflow.includes(card.id);
    if (shown.has(card.id) === listed) found.push(`${card.id} is shown and listed, or neither`);
  }
  if (result.overflow.length > 0 && result.row === undefined) found.push("no row for the rest");
  for (const [i, card] of result.placed.entries()) {
    const box = rect(card);
    const { width, height } = request.viewport;
    if (box.left < 0 || box.top < 0 || box.right > width || box.bottom > height) {
      found.push(`${card.id} leaves the view`);
    }
    if (all.some((r) => overlaps(box, r))) found.push(`${card.id} covers something reserved`);
    for (const other of result.placed.slice(i + 1)) {
      if (overlaps(box, rect(other))) found.push(`${card.id} covers ${other.id}`);
    }
    for (const other of result.placed) {
      if (other !== card && card.line && runsThrough(card.line, rect(other))) {
        found.push(`the line of ${card.id} crosses ${other.id}`);
      }
    }
  }
  return found;
}

describe("layoutCards", () => {
  it.each([1, 6, 12, 20])("never overlaps and never drops anyone: %i people", (count) => {
    for (let seed = 1; seed <= 15; seed++) {
      const { request } = crowd(count, seed);
      expect(faults(request, layoutCards(request)), `seed ${seed}`).toEqual([]);
    }
  });

  it.each([1, 6, 12])("shows all %i at desktop size", (count) => {
    for (let seed = 1; seed <= 15; seed++) {
      const { request } = crowd(count, seed);
      expect(layoutCards(request).overflow, `seed ${seed}`).toEqual([]);
    }
  });

  it("keeps clear of an open sidebar and long cards, and lists what does not fit", () => {
    for (let seed = 1; seed <= 15; seed++) {
      const { request } = crowd(20, seed, { sidebar: true, long: true });
      const result = layoutCards(request);
      expect(faults(request, result), `seed ${seed}`).toEqual([]);
      expect(result.overflow.length).toBeGreaterThan(0);
      // Requests are placed first: the three of them are all on screen.
      expect(result.overflow.filter((id) => ["p0", "p1", "p2"].includes(id))).toEqual([]);
    }
  });

  it("puts a card by its person, with no line, when there is room", () => {
    const person = body(700, 450);
    const request: LayoutRequest = {
      viewport: VIEW,
      reserved: [...CHROME, person],
      cards: [{ id: "a", width: 250, height: 74, body: person }],
    };
    const [card] = layoutCards(request).placed;
    expect(card?.line).toBeUndefined();
    const gapX = Math.max(
      person.left - (card?.left ?? 0) - 250,
      (card?.left ?? 0) - person.right,
      0,
    );
    const gapY = Math.max(person.top - (card?.top ?? 0) - 74, (card?.top ?? 0) - person.bottom, 0);
    expect(Math.hypot(gapX, gapY)).toBeLessThanOrEqual(16);
  });

  it("joins a card it had to set apart to its person, ending at the card's edge", () => {
    const person = body(720, 450);
    // Nothing near is free.
    const block: Rect = { left: 380, top: 100, right: 1060, bottom: 800 };
    const request: LayoutRequest = {
      viewport: VIEW,
      reserved: [...CHROME, block, person],
      cards: [{ id: "a", width: 250, height: 74, body: person }],
    };
    const [card] = layoutCards(request).placed;
    const box = rect(card as PlacedCard);
    const line = card?.line;
    expect(line).toBeDefined();
    expect(line && runsThrough(line, box)).toBe(false);
    const onEdge =
      line !== undefined &&
      ([box.left, box.right].includes(line.x2) || [box.top, box.bottom].includes(line.y2));
    expect(onEdge).toBe(true);
    // It starts on the figure: it may leave the person's box, never cross their torso.
    const torso = { left: 710, top: 402, right: 730, bottom: 440 };
    expect(line && runsThrough(line, torso)).toBe(false);
  });

  it("keeps a card where it was while the place is still good, though its person walks", () => {
    const first = body(700, 450);
    const at = (person: Rect, previous?: LayoutResult): LayoutResult =>
      layoutCards({
        viewport: VIEW,
        reserved: [...CHROME, person],
        cards: [{ id: "a", width: 250, height: 74, body: person }],
        ...(previous === undefined
          ? {}
          : { previous: new Map(previous.placed.map((c) => [c.id, c])) }),
      });
    let held = at(first);
    const start = held.placed[0];
    for (let step = 1; step <= 10; step++) {
      held = at(body(700 + step * 6, 450), held);
    }
    expect(held.placed[0]).toMatchObject({ left: start?.left, top: start?.top });
    // Walked into its place: it has to move.
    const under = body((start?.left ?? 0) + 125, (start?.top ?? 0) + 80);
    const moved = at(under, held);
    expect(
      faults(
        {
          viewport: VIEW,
          reserved: [...CHROME, under],
          cards: [{ id: "a", width: 250, height: 74, body: under }],
        },
        moved,
      ),
    ).toEqual([]);
    expect(moved.placed[0]).not.toMatchObject({ left: start?.left, top: start?.top });
  });

  it("does not shuffle a settled crowd", () => {
    const { request } = crowd(12, 3);
    const first = layoutCards(request);
    const again = layoutCards({
      ...request,
      previous: new Map(first.placed.map((c) => [c.id, c])),
    });
    expect(again).toEqual(first);
  });

  it("places a card of someone with no body, with no line", () => {
    const request: LayoutRequest = {
      viewport: VIEW,
      reserved: CHROME,
      cards: [{ id: "closed", width: 330, height: 108, decision: true }],
    };
    const result = layoutCards(request);
    expect(faults(request, result)).toEqual([]);
    expect(result.placed[0]?.line).toBeUndefined();
    expect(result.overflow).toEqual([]);
  });

  it("lists everyone when nothing fits", () => {
    const { request } = crowd(6, 5);
    const full: LayoutRequest = {
      ...request,
      reserved: [{ left: 0, top: 0, right: 1440, bottom: 900 }],
    };
    const result = layoutCards(full);
    expect(result.placed).toEqual([]);
    expect(result.overflow).toEqual(full.cards.map((c) => c.id));
  });

  it("keeps the row's place when somebody is to be named in it from the start", () => {
    for (let seed = 1; seed <= 15; seed++) {
      const { request } = crowd(12, seed);
      const result = layoutCards({ ...request, listed: true });
      expect(result.row, `seed ${seed}`).toBeDefined();
      // Everyone who has a card has one clear of the row.
      expect(faults(request, result), `seed ${seed}`).toEqual([]);
    }
  });
});

describe("where a card set apart goes", () => {
  const card = { id: "a", width: 250, height: 74 };
  const length = (c: PlacedCard | undefined) =>
    c?.line === undefined ? 0 : Math.hypot(c.line.x2 - c.line.x1, c.line.y2 - c.line.y1);
  const centre = (c: PlacedCard) => ({ x: c.left + c.width / 2, y: c.top + c.height / 2 });
  /** Everything within `reach` of the person is taken. */
  const around = (person: Rect, reach: number): Rect => ({
    left: person.left - reach,
    top: person.top - reach,
    right: person.right + reach,
    bottom: person.bottom + reach,
  });
  const place = (
    person: Rect,
    blocked: readonly Rect[],
    over: Partial<LayoutCard> = {},
    previous?: ReadonlyMap<string, { left: number; top: number }>,
  ) =>
    layoutCards({
      viewport: VIEW,
      reserved: [...CHROME, person, ...blocked],
      cards: [{ ...card, body: person, ...over }],
      ...(previous === undefined ? {} : { previous }),
    }).placed[0];

  it("stays near its person, not out in a margin", () => {
    const person = body(720, 450);
    const found = place(person, [around(person, 90)]);
    expect(length(found)).toBeGreaterThan(0);
    expect(length(found)).toBeLessThanOrEqual(270);
  });

  it("stays on its person's side of the view", () => {
    for (const x of [500, 940]) {
      const person = body(x, 450);
      const found = place(person, [around(person, 60)]) as PlacedCard;
      expect(Math.sign(centre(found).x - VIEW.width / 2), `${x}`).toBe(Math.sign(x - 720));
    }
  });

  it("puts a request below its person rather than above", () => {
    const person = body(720, 450);
    const found = place(person, [around(person, 40)], { decision: true }) as PlacedCard;
    expect(centre(found).y).toBeGreaterThan(person.bottom);
  });

  it("moves a long line's card once its person has settled, and not before", () => {
    const person = body(1000, 450);
    // Too long a line for a new place, short enough to stay while its person walks.
    const previous = new Map([["a", { left: 360, top: 400 }]]);
    expect(place(person, [], {}, previous)).toMatchObject({ left: 360, top: 400 });
    const settled = place(person, [], { settle: true }, previous);
    expect(settled).not.toMatchObject({ left: 360, top: 400 });
    expect(length(settled)).toBeLessThanOrEqual(270);
  });

  it("goes to the margin rather than across the plaza, where its line stays short", () => {
    const person = body(400, 450);
    const placed = (x: Rect) => place(x, [around(x, 60)]) as PlacedCard;
    expect(placed(person).left).toBe(24);
    expect(length(placed(person))).toBeLessThanOrEqual(270);
    // Too far from either edge for that, it stays near its person.
    const middle = placed(body(720, 450));
    expect(middle.left).toBeGreaterThan(24);
    expect(middle.left + middle.width).toBeLessThan(1416);
    expect(length(middle)).toBeLessThanOrEqual(270);
  });

  it("keeps a request close to its robot rather than in the margin", () => {
    const person = body(400, 450);
    const found = place(person, [around(person, 20)], { decision: true }) as PlacedCard;
    const gap = Math.max(
      person.left - found.left - found.width,
      found.left - person.right,
      person.top - found.top - found.height,
      found.top - person.bottom,
    );
    expect(gap).toBeLessThanOrEqual(48);
    // With nothing that close, the margin is as good for it as for anybody.
    expect(place(person, [around(person, 60)], { decision: true })?.left).toBe(24);
  });

  it("leaves a short line's card alone when its person settles", () => {
    const person = body(1000, 450);
    const first = place(person, [around(person, 60)]) as PlacedCard;
    const again = place(person, [], { settle: true }, new Map([["a", first]]));
    expect(again).toMatchObject({ left: first.left, top: first.top });
  });

  it("starts the line on the figure, not in the street beside it", () => {
    const person = body(720, 450);
    for (const blocked of [around(person, 90), around(person, 200)]) {
      const line = place(person, [blocked])?.line;
      // The middle of the figure: its torso and the ring at its feet are drawn there.
      expect(Math.abs((line?.x1 ?? 0) - 720)).toBeLessThanOrEqual(14);
    }
  });

  it.each([
    ["no previous places", undefined],
    ["an empty map of them, as the page first gives", new Map()],
    ["places for nothing but a count", new Map([["count", { left: 1340, top: 40 }]])],
  ])("lets whoever would be left with a long line choose first, with %s", (_what, previous) => {
    // Two places for a card: one near both, one near the middle person only.
    const reserved: Rect[] = [
      // Room at the far right for a count alone: too narrow for a card.
      { left: 0, top: 0, right: 1300, bottom: 296 },
      { left: 0, top: 384, right: 1440, bottom: 900 },
      { left: 0, top: 296, right: 296, bottom: 384 },
      { left: 524, top: 296, right: 716, bottom: 384 },
      { left: 944, top: 296, right: 1440, bottom: 384 },
    ];
    const card = (id: string, left: number): LayoutCard => ({
      id,
      width: 200,
      height: 60,
      body: { left, top: 440, right: left + 54, bottom: 534 },
    });
    const { placed, overflow } = layoutCards({
      viewport: VIEW,
      reserved,
      cards: [
        card("middle", 560),
        card("outer", 100),
        ...(previous?.has("count") ? [{ id: "count", width: 44, height: 44, pinned: true }] : []),
      ],
      ...(previous === undefined ? {} : { previous }),
    });
    expect(overflow).toEqual([]);
    for (const each of placed) expect(length(each)).toBeLessThanOrEqual(270);
  });
});

// A moment of the Busy minute: held in the one order, somebody's line crossed most of the view.
describe("a card stranded far from its person", () => {
  const person = (left: number, top: number): Rect => ({
    left,
    top,
    right: left + 55,
    bottom: top + 95,
  });
  const held = new Map([["glass", { left: 258, top: 153 }]]);
  const cards: LayoutCard[] = [
    { id: "request", width: 288, height: 104, decision: true, body: person(622, 340) },
    { id: "six", width: 274, height: 60, body: person(476, 345) },
    { id: "eight", width: 320, height: 79, body: person(408, 302) },
    { id: "seven", width: 318, height: 78, body: person(692, 396) },
    { id: "glass", width: 232, height: 78, body: { left: 610, top: 249, right: 645, bottom: 315 } },
  ];

  it("lets everybody choose again rather than leave one past the length a card is kept at", () => {
    const { placed, overflow } = layoutCards({
      viewport: VIEW,
      reserved: [{ left: 800, top: 193, right: 996, bottom: 355 }, person(692, 396)],
      cards,
      previous: held,
    });
    expect(overflow).toEqual([]);
    for (const { line } of placed) {
      if (line === undefined) continue;
      expect(Math.hypot(line.x2 - line.x1, line.y2 - line.y1)).toBeLessThanOrEqual(300);
    }
  });
});

// M11.39: a card belongs to its own person. A place nearer to somebody else costs, and is taken
// only where there is no other good one.
describe("a card beside somebody else", () => {
  const apart = (a: Rect, b: Rect) =>
    Math.hypot(
      Math.max(a.left - b.right, b.left - a.right, 0),
      Math.max(a.top - b.bottom, b.top - a.bottom, 0),
    );
  const request = { id: "a", width: 330, height: 108, decision: true };
  const own = body(500, 400);
  // Just past the end of the place below, which a request takes first.
  const neighbour = body(700, 480);
  const lay = (blocked: readonly Rect[], people: readonly Rect[]) =>
    layoutCards({
      viewport: VIEW,
      reserved: [...CHROME, own, neighbour, ...blocked],
      people,
      cards: [{ ...request, body: own }],
    });

  it("goes to another good place instead", () => {
    const [card] = lay([], [own, neighbour]).placed;
    const box = rect(card as PlacedCard);
    expect(apart(box, own)).toBeLessThan(apart(box, neighbour));
    expect(card?.line).toBeUndefined();
  });

  it("goes there all the same where nothing else is free", () => {
    const only = rect(lay([], [own]).placed[0] as PlacedCard);
    const fill: Rect[] = [
      { left: 0, top: 0, right: 1440, bottom: only.top - 5 },
      { left: 0, top: only.bottom + 5, right: 1440, bottom: 900 },
      { left: 0, top: 0, right: only.left - 5, bottom: 900 },
      { left: only.right + 5, top: 0, right: 1440, bottom: 900 },
    ];
    const found = lay(fill, [own, neighbour]);
    expect(found.overflow).toEqual([]);
    expect(rect(found.placed[0] as PlacedCard)).toEqual(only);
  });

  it("drops nobody of twelve, and leaves fewer cards beside somebody else", () => {
    let before = 0;
    let after = 0;
    for (let seed = 1; seed <= 15; seed++) {
      const made = crowd(12, seed);
      const people = [...made.bodies.values()];
      const count = (result: LayoutResult) =>
        result.placed.filter((card) => {
          const mine = made.bodies.get(card.id) as Rect;
          const box = rect(card);
          return people.some((other) => other !== mine && apart(box, other) < apart(box, mine));
        }).length;
      const without = layoutCards(made.request);
      const with_ = layoutCards({ ...made.request, people });
      expect(with_.overflow, `seed ${seed}`).toEqual([]);
      expect(faults(made.request, with_), `seed ${seed}`).toEqual([]);
      before += count(without);
      after += count(with_);
    }
    // In so tight a grid most of those left have no other place at all.
    expect(after).toBeLessThan(before * 0.75);
  });

  it("leaves a held card for another once somebody has come to stand beside it", () => {
    const first = lay([], [own]).placed[0] as PlacedCard;
    const held = new Map([["a", first]]);
    // Somebody is now just past the card's end, nearer to it than its own person.
    const newcomer = body(first.left + first.width + 27 + 6, first.top + 60);
    const again = (arrival: boolean) =>
      layoutCards({
        viewport: VIEW,
        reserved: [...CHROME, own, newcomer],
        people: [own, newcomer],
        cards: [{ ...request, body: own, arrival }],
        previous: held,
      }).placed[0] as PlacedCard;
    // Not while they walk by: only once they stand.
    expect(rect(again(false))).toEqual(rect(first));
    expect(apart(rect(again(true)), own)).toBeLessThan(apart(rect(again(true)), newcomer));
  });
});

describe("the card the viewer holds", () => {
  const places = (result: LayoutResult) => new Map(result.placed.map((c) => [c.id, c]));

  it("stays where it is when a panel takes the places of others", () => {
    const panel = { left: 1064, top: 68, right: 1424, bottom: 700 };
    const clear = (c: PlacedCard) => !overlaps(rect(c), { ...panel, left: panel.left - 5 });
    const moved: string[] = [];
    let asked = 0;
    for (let seed = 1; seed <= 15; seed++) {
      const { request } = crowd(12, seed);
      const before = layoutCards(request);
      for (const card of before.placed.filter(clear)) {
        asked += 1;
        const after = layoutCards({
          ...request,
          reserved: [...request.reserved, panel],
          cards: request.cards.map((c) => (c.id === card.id ? { ...c, held: true } : c)),
          previous: places(before),
        });
        const now = places(after).get(card.id);
        if (now?.left !== card.left || now.top !== card.top) moved.push(`${seed}: ${card.id}`);
      }
    }
    expect(asked).toBeGreaterThan(100);
    expect(moved).toEqual([]);
  });

  it("stays however far its robot walks, and moves nobody else for it", () => {
    const own = body(1300, 700);
    const size = { width: 250, height: 74 };
    const other = body(700, 400);
    const cards: LayoutCard[] = [
      { id: "held", ...size, body: own, held: true },
      { id: "b", ...size, body: other },
    ];
    const previous = new Map([
      ["held", { left: 24, top: 80, ...size }],
      ["b", { left: 575, top: 232, ...size }],
    ]);
    const found = layoutCards({
      viewport: VIEW,
      reserved: [...CHROME, own, other],
      cards,
      previous,
    });
    expect(found.placed).toMatchObject([
      { left: 24, top: 80 },
      { left: 575, top: 232 },
    ]);
  });

  it("gives way to a request that would have no card at all", () => {
    const size = { width: 250, height: 74 };
    const found = layoutCards({
      viewport: { width: 330, height: 140 },
      reserved: [],
      cards: [
        { id: "asks", ...size, decision: true },
        { id: "held", ...size, held: true },
      ],
      previous: new Map([["held", { left: 40, top: 30, ...size }]]),
    });
    expect(found.placed.map((c) => c.id)).toEqual(["asks"]);
    expect(found.overflow).toEqual(["held"]);
  });

  it("gives way to such a request also where the row for the rest is in its place", () => {
    // Two slots: the request fits only the upper one, and the row fits both.
    const found = layoutCards({
      viewport: { width: 420, height: 200 },
      reserved: [
        { left: 0, top: 96, right: 420, bottom: 106 },
        { left: 0, top: 106, right: 20, bottom: 200 },
        { left: 384, top: 106, right: 420, bottom: 200 },
      ],
      cards: [
        { id: "asks", width: 360, height: 70, decision: true },
        { id: "held", width: 250, height: 70, held: true },
        { id: "rest", width: 250, height: 70 },
      ],
      previous: new Map([["held", { left: 40, top: 112, width: 250, height: 70 }]]),
      row: { width: 340, height: 48 },
    });
    expect(found.placed.map((c) => c.id)).toEqual(["asks"]);
  });

  it("has room to grow the other way, which the row leaves free", () => {
    const found = layoutCards({
      viewport: { width: 600, height: 400 },
      reserved: [{ left: 505, top: 0, right: 600, bottom: 400 }],
      cards: [{ id: "held", width: 300, height: 74, held: true }],
      previous: new Map([["held", { left: 300, top: 300, width: 200, height: 74 }]]),
      row: { width: 240, height: 48 },
      listed: true,
    });
    expect(found.placed[0]).toMatchObject({ left: 200, top: 300 });
  });
});

describe("the row beside a held card", () => {
  it("takes the place left of a card that can grow to the right", () => {
    // The row fits only at the left edge, low down, just short of the card.
    const found = layoutCards({
      viewport: { width: 900, height: 120 },
      reserved: [],
      cards: [{ id: "held", width: 320, height: 74, held: true }],
      previous: new Map([["held", { left: 280, top: 24, width: 200, height: 74 }]]),
      row: { width: 240, height: 48 },
      listed: true,
    });
    expect(found.placed[0]).toMatchObject({ left: 280, top: 24 });
    expect(found.row).toMatchObject({ left: 636 });
    const squeezed = layoutCards({
      viewport: { width: 640, height: 120 },
      reserved: [],
      cards: [{ id: "held", width: 320, height: 74, held: true }],
      previous: new Map([["held", { left: 280, top: 24, width: 200, height: 74 }]]),
      row: { width: 240, height: 48 },
      listed: true,
    });
    expect(squeezed.placed[0]).toMatchObject({ left: 280, top: 24 });
    expect(squeezed.row).toMatchObject({ left: 24 });
  });
});

it("keeps the row off two held cards of which one has to grow round the other", () => {
  const size = { width: 200, height: 74 };
  const found = layoutCards({
    viewport: { width: 800, height: 170 },
    reserved: [],
    cards: [
      { id: "focused", ...size, held: true },
      { id: "hovered", width: 260, height: 74, held: true },
    ],
    previous: new Map([
      ["focused", { left: 520, top: 84, ...size }],
      ["hovered", { left: 300, top: 84, ...size }],
    ]),
    row: { width: 226, height: 48 },
    listed: true,
  });
  expect(found.placed).toMatchObject([{ left: 520 }, { left: 240, top: 84 }]);
});

describe("one place near two robots, and room for only one of them further off", () => {
  const size = { width: 200, height: 74 };
  const left = body(640, 385);
  const right = body(1060, 385);
  // A street between two walls: the place between the robots is the only one near the right one.
  const reserved: Rect[] = [
    ...CHROME,
    left,
    right,
    { left: 590, top: 64, right: 1440, bottom: 300 },
    { left: 590, top: 396, right: 1440, bottom: 850 },
    { left: 1100, top: 300, right: 1440, bottom: 396 },
  ];
  const near = (found: LayoutResult) =>
    expect(found.placed.find((card) => card.id === "right")?.left).toBeGreaterThan(660);

  it("is for the card just clicked, when the panel has taken its own place", () => {
    near(
      layoutCards({
        viewport: VIEW,
        reserved,
        cards: [
          { id: "left", ...size, body: left },
          { id: "right", ...size, body: right, held: true },
        ],
        previous: new Map([
          ["left", { left: 740, top: 312, ...size }],
          ["right", { left: 1150, top: 312, ...size }],
        ]),
      }),
    );
  });

  it("is for the one that needs it, whatever the line of a held card is", () => {
    near(
      layoutCards({
        viewport: VIEW,
        reserved,
        cards: [
          { id: "held", ...size, body: body(1300, 830), held: true },
          { id: "left", ...size, body: left },
          { id: "right", ...size, body: right },
        ],
        previous: new Map([["held", { left: 24, top: 760, ...size }]]),
      }),
    );
  });
});

describe("a request that had to open away from its robot", () => {
  const own = body(500, 400);
  const size = { width: 288, height: 104 };
  const far = { left: 24, top: 80, ...size };
  const lay = (options: Partial<LayoutCard>, blocked: readonly Rect[] = []) =>
    layoutCards({
      viewport: VIEW,
      reserved: [...CHROME, own, ...blocked],
      cards: [{ id: "a", ...size, decision: true, body: own, ...options }],
      previous: new Map([["a", far]]),
    }).placed[0] as PlacedCard;

  it("goes back beside it once there is room, and not before it is asked to", () => {
    expect(lay({})).toMatchObject({ left: 24, top: 80 });
    expect(lay({ back: true }).line).toBeUndefined();
  });

  it("goes back close to it where there is none right beside it", () => {
    const around = { left: 460, top: 296, right: 540, bottom: 430 };
    const found = lay({ back: true }, [around]);
    expect(found.left + found.width).toBeGreaterThan(400);
  });

  it("goes back above it too, from below", () => {
    // Walls round it, 50 px deep below and 20 above: the free place above it needs a short line.
    const below = { left: 356, top: own.bottom + 60, ...size };
    const walls: Rect[] = [
      { left: 0, top: own.top - 20, right: own.left - 8, bottom: own.bottom + 50 },
      { left: own.right + 8, top: own.top - 20, right: 1440, bottom: own.bottom + 50 },
      { left: own.left - 8, top: own.bottom + 4, right: own.right + 8, bottom: own.bottom + 50 },
      { left: own.left - 8, top: own.top - 20, right: own.right + 8, bottom: own.top - 4 },
    ];
    const found = layoutCards({
      viewport: VIEW,
      reserved: [...CHROME, own, ...walls],
      cards: [{ id: "a", ...size, decision: true, body: own, back: true }],
      previous: new Map([["a", below]]),
    }).placed[0] as PlacedCard;
    expect(found.top + found.height).toBeLessThanOrEqual(own.top);
    expect(own.top - found.top - found.height).toBeLessThanOrEqual(48);
  });

  it("stays where it is while there is none", () => {
    const around = { left: 180, top: 192, right: 820, bottom: 560 };
    expect(lay({ back: true }, [around])).toMatchObject({ left: 24, top: 80 });
  });
});

describe("a card whose words grow", () => {
  const own = body(500, 400);
  const lay = (was: Rect, width: number, height: number) =>
    layoutCards({
      viewport: VIEW,
      reserved: [...CHROME, own],
      cards: [{ id: "a", width, height, decision: true, body: own }],
      previous: new Map([
        [
          "a",
          {
            left: was.left,
            top: was.top,
            width: was.right - was.left,
            height: was.bottom - was.top,
          },
        ],
      ]),
    }).placed[0] as PlacedCard;

  it("grows away from its robot when the robot is in the way", () => {
    // Beside the robot's left, and above it, each with a few pixels to spare.
    const left = { left: own.left - 8 - 288, top: 320, right: own.left - 8, bottom: 424 };
    expect(rect(lay(left, 302, 104))).toEqual({ ...left, left: left.left - 14 });
    const above = { left: 380, top: own.top - 8 - 104, right: 668, bottom: own.top - 8 };
    expect(rect(lay(above, 288, 126))).toEqual({ ...above, top: above.top - 22 });
  });

  it("grows the other way rather than up to somebody who stands at its end", () => {
    const mine = body(500, 400);
    // Above its robot, 14 px short of the other's side. Fifty more would end beside them.
    const was = { left: 420, top: own.top - 10 - 74, width: 160, height: 74 };
    const other = body(420 + 210 + 5 + 27, was.top + 80);
    const found = layoutCards({
      viewport: VIEW,
      reserved: [...CHROME, mine, other],
      people: [mine, other],
      cards: [{ id: "a", width: 210, height: 74, body: mine }],
      previous: new Map([["a", was]]),
    }).placed[0] as PlacedCard;
    expect(found).toMatchObject({ left: 370, top: was.top });
  });

  it("does not grow up to somebody else", () => {
    const mine = body(700, 400);
    const other = body(398, 400);
    const found = layoutCards({
      viewport: VIEW,
      reserved: [...CHROME, mine, other],
      people: [mine, other],
      cards: [{ id: "a", width: 230, height: 74, body: mine }],
      previous: new Map([["a", { left: 500, top: 340, width: 160, height: 74 }]]),
    }).placed[0] as PlacedCard;
    const gap = (to: Rect) =>
      Math.hypot(
        Math.max(found.left - to.right, to.left - found.left - found.width, 0),
        Math.max(found.top - to.bottom, to.top - found.top - found.height, 0),
      );
    expect(gap(mine)).toBeLessThan(gap(other));
  });

  it("keeps its first corner while there is room, and when it shrinks", () => {
    const free = { left: 600, top: 320, right: 888, bottom: 424 };
    expect(rect(lay(free, 302, 104))).toEqual({ ...free, right: free.right + 14 });
    expect(rect(lay(free, 250, 80))).toEqual({ ...free, right: 850, bottom: 400 });
  });
});
