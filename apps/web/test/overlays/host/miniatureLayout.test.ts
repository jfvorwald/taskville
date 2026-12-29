import { describe, expect, it } from "vitest";
import {
  type LayoutCard,
  type LayoutRequest,
  type LayoutResult,
  layoutCards,
  misread,
  type PlacedCard,
  type Rect,
  work,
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
          // A request has its robot's number, and may stand nearer to another than the rest may.
          if (made.request.cards.find(({ id }) => id === card.id)?.decision === true) return false;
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
    expect(after).toBeLessThan(before * 0.85);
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

// M11.42: what the last picture review found. Synthetic, in the sizes of the running page.
describe("what a card leaves in view", () => {
  const own = body(720, 450);
  const card: LayoutCard = { id: "a", width: 250, height: 74, body: own };
  const lay = (over: Partial<LayoutRequest>, cards: readonly LayoutCard[] = [card]) =>
    layoutCards({ viewport: VIEW, reserved: [...CHROME, own], people: [own], cards, ...over });
  const only = (result: LayoutResult) => rect(result.placed[0] as PlacedCard);
  const way = { x1: 500, y1: 330, x2: 940, y2: 330, reach: 8 };
  const on = (box: Rect) => runsThrough(way, box);

  it("is the path of whoever walks, for a new card and for one that stands there", () => {
    const usual = lay({});
    expect(on(only(usual))).toBe(true);
    expect(on(only(lay({ ways: [way] })))).toBe(false);
    const previous = new Map(usual.placed.map((c) => [c.id, c]));
    expect(on(only(lay({ ways: [way], previous })))).toBe(false);
  });

  it("is the whole of that path, whose dots are wider than a line", () => {
    const usual = only(lay({}));
    const under = { ...way, y1: usual.bottom + 2, y2: usual.bottom + 2 };
    const box = only(lay({ ways: [under] }));
    expect(box.bottom <= under.y1 - 6 || box.top >= under.y1 + 6, JSON.stringify(box)).toBe(true);
  });

  it("is that path rather than a line that is a little shorter", () => {
    // Nothing is free near the robot but one place on the path; a margin is, 300 px away.
    const wide = { ...card, body: body(580, 450) };
    const robot = wide.body;
    const free = { left: robot.right + 10, top: 376, right: robot.right + 260, bottom: 450 };
    const walls: Rect[] = [
      { left: 280, top: 64, right: 1440, bottom: free.top - 8 },
      { left: 280, top: free.bottom + 8, right: 1440, bottom: 850 },
      { left: free.right + 8, top: 64, right: 1440, bottom: 850 },
      { left: 280, top: 64, right: robot.left - 1, bottom: 440 },
    ];
    const path = { x1: free.left + 20, y1: 0, x2: free.left + 20, y2: 900, reach: 8 };
    const laid = lay({ reserved: [...CHROME, robot, ...walls], people: [robot], ways: [path] }, [
      wide,
    ]);
    const { left } = only(laid);
    expect(left).toBe(24);
    const { line } = laid.placed[0] as PlacedCard;
    expect(line && Math.hypot(line.x2 - line.x1, line.y2 - line.y1)).toBeGreaterThan(270);
  });

  it("is not worth moving the card in the viewer's hand", () => {
    const usual = lay({});
    const previous = new Map(usual.placed.map((c) => [c.id, c]));
    expect(only(lay({ ways: [way], previous }, [{ ...card, held: true }]))).toEqual(only(usual));
  });

  it("is a robot that is nearer than its own, where a good place is only further off", () => {
    const other = body(721, 590);
    const wall = { left: 630, top: 280, right: 770, bottom: 460 };
    const box = only(lay({ reserved: [...CHROME, own, other, wall], people: [own, other] }));
    const far = (r: Rect) =>
      Math.hypot(
        Math.max(box.left - r.right, r.left - box.right, 0),
        Math.max(box.top - r.bottom, r.top - box.bottom, 0),
      );
    expect(far(own)).toBeLessThan(far(other));
  });

  it("is a door, where there is as good a place that covers none", () => {
    const door = { left: 700, top: 300, right: 730, bottom: 340 };
    expect(overlaps(only(lay({})), door)).toBe(true);
    const box = only(lay({ doors: [door] }));
    expect(overlaps(box, door)).toBe(false);
    expect(lay({ doors: [door] }).placed[0]?.line).toBeUndefined();
  });

  it("is a door too for a card that stands there, once a place as near is free again", () => {
    const usual = lay({});
    const door = { left: 700, top: 300, right: 730, bottom: 340 };
    const previous = new Map(usual.placed.map((c) => [c.id, c]));
    const next = lay({ doors: [door], previous });
    expect(overlaps(only(next), door)).toBe(false);
    expect(next.placed[0]?.line).toBeUndefined();
    // Not where the only other places are further off, nor out of the viewer's hand.
    const walls = [
      { left: 100, top: 64, right: own.left - 1, bottom: 850 },
      { left: own.right + 1, top: 64, right: 1340, bottom: 850 },
      { left: 100, top: own.bottom + 1, right: 1340, bottom: 850 },
    ].map((wall) => ({ ...wall, top: Math.max(wall.top, only(usual).bottom + 5) }));
    const tight = { doors: [door], previous, reserved: [...CHROME, own, ...walls] };
    expect(only(lay(tight))).toEqual(only(usual));
    expect(only(lay({ doors: [door], previous }, [{ ...card, held: true }]))).toEqual(only(usual));
  });

  it("is no door for a card whose words grow, which stays on its side of the robot", () => {
    const usual = only(lay({}));
    const door = { left: 700, top: 300, right: 730, bottom: 340 };
    const previous = new Map([["a", { left: usual.left, top: usual.top, width: 250, height: 74 }]]);
    // Somebody stands at its right end, so it grows to the left.
    const other = body(usual.right + 40, usual.bottom);
    const box = only(
      lay({ doors: [door], previous, reserved: [...CHROME, own, other], people: [own, other] }, [
        { ...card, width: 351 },
      ]),
    );
    expect(box).toMatchObject({ right: usual.right, top: usual.top });
    // One line more, of the same width, over a door below it.
    const beside = { left: own.right + 10, top: 376 };
    const low = { left: 800, top: 460, right: 830, bottom: 500 };
    const before = new Map([["a", { ...beside, width: 250, height: 74 }]]);
    const taller = lay({ doors: [low], previous: before }, [{ ...card, height: 98 }]);
    expect(taller.placed).toMatchObject([beside]);
  });
});

describe("a crowd in which somebody is left out whatever is tried", () => {
  /** All of the view but one place. */
  const but = ({ left, top, right, bottom }: Rect): Rect[] => [
    { left: 0, top: 0, right: 1440, bottom: top - 5 },
    { left: 0, top: bottom + 5, right: 1440, bottom: 900 },
    { left: 0, top: 0, right: left - 5, bottom: 900 },
    { left: right + 5, top: 0, right: 1440, bottom: 900 },
  ];
  const one = { left: 600, top: 400, right: 940, bottom: 510 };
  const requests: LayoutCard[] = [
    { id: "older", width: 300, height: 90, decision: true, body: body(300, 300) },
    { id: "newer", width: 330, height: 100, decision: true, body: body(1000, 470) },
  ];
  const people = requests.map((card) => card.body as Rect);

  it("gives the only place to the request that has waited longer, not to the nearer one", () => {
    const usual = { viewport: VIEW, reserved: but(one), people, cards: requests };
    expect(layoutCards(usual)).toMatchObject({ placed: [{ id: "older" }], overflow: ["newer"] });
    const previous = new Map([["older", { left: 620, top: 410 }]]);
    const next = layoutCards({ ...usual, previous });
    expect(next).toMatchObject({ placed: [{ id: "older" }], overflow: ["newer"] });
  });

  it("keeps the oldest of four requests where there is room for two, whoever is nearer", () => {
    // The one place takes the first with the last, or the two between them.
    const four = [
      { id: "1", width: 300, height: 110, body: body(200, 500) },
      { id: "2", width: 300, height: 90, body: body(750, 300) },
      { id: "3", width: 300, height: 90, body: body(750, 760) },
      { id: "4", width: 200, height: 60, body: body(1100, 700) },
    ].map((card): LayoutCard => ({ ...card, decision: true }));
    const found = layoutCards({
      viewport: VIEW,
      reserved: but({ left: 600, top: 396, right: 903, bottom: 600 }),
      people: four.map((card) => card.body as Rect),
      cards: four,
      previous: new Map([["1", { left: 600, top: 396 }]]),
    });
    expect(found).toMatchObject({ placed: [{ id: "1" }, { id: "4" }], overflow: ["2", "3"] });
  });

  it("does not take a place beside a robot from its own card to shorten another's line a little", () => {
    const near = body(725, 468);
    const beside: Rect = { left: 600, top: 300, right: 850, bottom: 374 };
    const far: Rect = { left: 552, top: 756, right: 802, bottom: 830 };
    const between = { left: 0, top: beside.bottom + 5, right: 1440, bottom: far.top - 5 };
    const found = layoutCards({
      viewport: VIEW,
      reserved: [
        ...but(beside).filter((wall) => wall.top === 0 && wall.bottom < 300),
        ...but(far).filter((wall) => wall.top > 0),
        between,
        ...[beside, far].flatMap(({ left, top, right, bottom }) => [
          { left: 0, top: top - 5, right: left - 5, bottom: bottom + 5 },
          { left: right + 5, top: top - 5, right: 1440, bottom: bottom + 5 },
        ]),
      ],
      cards: [
        { id: "near", width: 250, height: 74, body: near },
        { id: "other", width: 250, height: 74, body: body(460, 470) },
      ],
    });
    expect(found.placed).toMatchObject([
      { id: "near", left: 600, top: 300 },
      { id: "other", left: 552, top: 756 },
    ]);
  });

  it("does not take the last place from a card that stands there for one that lost its own", () => {
    const settled: LayoutCard = { id: "settled", width: 300, height: 90, body: body(200, 450) };
    const covered: LayoutCard = { id: "covered", width: 300, height: 90, body: body(1000, 470) };
    const found = layoutCards({
      viewport: VIEW,
      reserved: but(one),
      people: [settled.body as Rect, covered.body as Rect],
      cards: [covered, settled],
      previous: new Map([
        ["settled", { left: 610, top: 410 }],
        ["covered", { left: 1040, top: 410 }],
      ]),
    });
    expect(found).toMatchObject({ placed: [{ id: "settled" }], overflow: ["covered"] });
  });

  it("leaves a card with a long line where it is, when somebody else has lost their place", () => {
    const own = body(700, 450);
    const other = body(1000, 700);
    const far: LayoutCard = { id: "far", width: 250, height: 74, body: own };
    const lost: LayoutCard = { id: "lost", width: 1100, height: 600, body: other };
    const previous = new Map([["far", { left: 60, top: 410 }]]);
    const found = layoutCards({
      viewport: VIEW,
      reserved: [...CHROME, own, other],
      people: [own, other],
      cards: [far, lost],
      previous,
    });
    expect(found.overflow).toEqual(["lost"]);
    expect(found.placed).toMatchObject([{ id: "far", left: 60, top: 410 }]);
  });

  /** Ten people, everybody with a card; then the panel opens over the cards on the right. */
  function panelOpens(seed: number) {
    const usual = crowd(10, seed, { long: true, sidebar: true });
    const people = [...usual.bodies.values()];
    const open = { ...usual.request, people, reserved: [...CHROME, ...people] };
    const first = layoutCards(open);
    const previous = new Map(first.placed.map((c) => [c.id, c]));
    const panel = { ...open, reserved: usual.reserved, previous };
    const next = layoutCards(panel);
    const uncovered = (id: string) => {
      const last = previous.get(id);
      return last !== undefined && last.left + last.width < 960;
    };
    const moved = next.placed.filter((c) => {
      const last = previous.get(c.id) as PlacedCard;
      return uncovered(c.id) && (last.left !== c.left || last.top !== c.top);
    });
    return { first, panel, next, uncovered, moved: moved.map((c) => c.id) };
  }

  // Over many crowds, since which of them the panel leaves somebody out of turns on small things.
  // A move for nothing is one after which no more have a card than had the uncovered ones stayed.
  // The layout does not keep that for every crowd: of these forty it broke it in 7 before M11.44 and
  // in 6 since. Without the last try knowing where everybody was (#676), it is one more.
  it("moves a card the panel does not cover for nothing no more often than before", () => {
    let judged = 0;
    let leftOut = 0;
    let compared = 0;
    const forNothing: number[] = [];
    for (let seed = 281; seed <= 320; seed++) {
      const { first, panel, next, uncovered, moved } = panelOpens(seed);
      if (first.overflow.length > 0) continue;
      judged += 1;
      if (next.overflow.length > 0) leftOut += 1;
      if (moved.length === 0) continue;
      const cards = panel.cards.map((c) => (uncovered(c.id) ? { ...c, held: true } : c));
      const still = layoutCards({ ...panel, cards });
      // `layoutCards` lets go of a held card to seat a request: then there is nothing to compare with.
      const stayed = cards.every((c) => {
        if (!uncovered(c.id)) return true;
        const last = panel.previous.get(c.id) as PlacedCard;
        const at = still.placed.find((one) => one.id === c.id);
        return at?.left === last.left && at.top === last.top;
      });
      if (!stayed) continue;
      compared += 1;
      if (next.placed.length <= still.placed.length) forNothing.push(seed);
    }
    expect(judged).toBeGreaterThanOrEqual(35);
    expect(leftOut).toBeGreaterThanOrEqual(30);
    expect(compared).toBeGreaterThanOrEqual(15);
    expect(forNothing.length, `crowds ${forNothing}`).toBeLessThanOrEqual(6);
  });

  it.each([155, 390])(
    "moves nobody the panel does not cover in crowd %i, where it leaves two out",
    (seed) => {
      const { first, next, moved } = panelOpens(seed);
      expect(first.overflow).toEqual([]);
      expect(next.overflow).toHaveLength(2);
      expect(moved).toEqual([]);
    },
  );
});

describe("a request opened in the Everyday moment", () => {
  // The recorded page: header, foot and signs, the panel, roofs, numbers, people and raised hands.
  const panel: Rect = { left: 1064, top: 68, right: 1424, bottom: 561 };
  const boxes = (all: readonly (readonly [number, number, number, number])[]): Rect[] =>
    all.map(([left, top, right, bottom]) => ({ left, top, right, bottom }));
  const page = boxes([
    [0, 16, 1440, 60],
    [1132, 832, 1424, 884],
    [24, 865, 513, 884],
    [850, 166, 945, 190],
    [324, 352, 405, 376],
    [1039, 305, 1112, 329],
    [500, 212, 584, 236],
    [797, 127, 883, 151],
    [679, 764, 761, 788],
    [647, 76, 793, 170],
    [800, 193, 996, 355],
    [289, 380, 439, 482],
    [999, 332, 1153, 449],
    [644, 583, 796, 690],
    [454, 239, 631, 347],
    [454, 442, 474, 462],
    [704, 497, 724, 517],
    [477, 353, 508, 392],
    [727, 408, 758, 447],
  ]);
  const people = boxes([
    [436, 351, 491, 446],
    [686, 406, 741, 501],
    [412, 368, 447, 434],
    [735, 326, 790, 421],
    [845, 386, 900, 481],
    [405, 466, 460, 561],
  ]);
  const [first, second, helper, editor, writer, tester] = people as [
    Rect,
    Rect,
    Rect,
    Rect,
    Rect,
    Rect,
  ];
  const cards: LayoutCard[] = [
    { id: "first", width: 288, height: 104, decision: true, body: first, held: true },
    { id: "second", width: 353, height: 85, decision: true, body: second },
    { id: "helper", width: 232, height: 78, body: helper },
    { id: "editor", width: 247, height: 60, body: editor },
    { id: "writer", width: 247, height: 60, body: writer },
    { id: "tester", width: 320, height: 99, body: tester },
  ];
  const before = new Map([
    ["first", { left: 144, top: 241 }],
    ["second", { left: 811, top: 495 }],
    ["helper", { left: 24, top: 354 }],
    ["editor", { left: 894, top: 92 }],
    ["writer", { left: 1004, top: 236 }],
    ["tester", { left: 79, top: 538 }],
  ]);
  const opened = (previous: ReadonlyMap<string, { left: number; top: number }>) =>
    layoutCards({
      viewport: VIEW,
      reserved: [...page, panel, ...people],
      people,
      cards,
      previous,
      row: { width: 340, height: 56 },
    });
  const at = (result: LayoutResult, id: string) =>
    result.placed.find((c) => c.id === id) as PlacedCard;

  it("moves only the cards the panel covers, each to a place near its robot", () => {
    const found = opened(before);
    expect(found.overflow).toEqual([]);
    for (const id of ["first", "helper", "tester"]) {
      expect(at(found, id), id).toMatchObject(before.get(id) as object);
    }
    const gap = (box: Rect, own: Rect) =>
      Math.hypot(
        Math.max(box.left - own.right, own.left - box.right, 0),
        Math.max(box.top - own.bottom, own.top - box.bottom, 0),
      );
    expect(gap(rect(at(found, "second")), second)).toBeLessThan(100);
    for (const { id, line } of found.placed) {
      const length = line === undefined ? 0 : Math.hypot(line.x2 - line.x1, line.y2 - line.y1);
      expect(length, id).toBeLessThanOrEqual(270);
    }
  });

  it("leaves them there", () => {
    const found = opened(before);
    const again = opened(new Map(found.placed.map((c) => [c.id, c])));
    expect(again.placed.map(rect)).toEqual(found.placed.map(rect));
  });
});

describe("the same moment on a large screen", () => {
  // The recorded page at 2560 x 1440, where the city and its people are 1.6 times as large.
  const boxes = (all: readonly (readonly [number, number, number, number])[]): Rect[] =>
    all.map(([left, top, right, bottom]) => ({ left, top, right, bottom }));
  const page = boxes([
    [0, 16, 2560, 61],
    [2207, 1372, 2544, 1424],
    [66, 1393, 939, 1423],
    [1492, 267, 1637, 306],
    [650, 565, 772, 604],
    [1795, 489, 1904, 528],
    [932, 341, 1059, 380],
    [1401, 204, 1531, 243],
    [1219, 1220, 1341, 1259],
    [1163, 122, 1397, 272],
    [1408, 309, 1722, 568],
    [591, 608, 831, 771],
    [1726, 532, 1972, 719],
    [1159, 933, 1401, 1104],
    [854, 383, 1137, 555],
    [865, 710, 897, 742],
    [1254, 795, 1286, 827],
    [903, 568, 952, 630],
    [1292, 653, 1341, 715],
  ]);
  const people = boxes([
    [837, 565, 925, 716],
    [1226, 650, 1314, 801],
    [798, 592, 854, 697],
    [1305, 523, 1392, 674],
    [1481, 618, 1568, 769],
    [690, 746, 777, 898],
  ]);
  const sizes = [
    ["first", 461, 163],
    ["second", 562, 133],
    ["helper", 371, 123],
    ["editor", 372, 93],
    ["writer", 372, 93],
    ["tester", 437, 123],
  ] as const;
  const cards = sizes.map(
    ([id, width, height], i): LayoutCard => ({
      id,
      width,
      height,
      decision: i < 2,
      body: people[i],
    }),
  );

  it("sends a card further off rather than under the robot of somebody else", () => {
    const found = layoutCards({
      viewport: { width: 2560, height: 1440 },
      reserved: [...page, ...people],
      people,
      cards,
      row: { width: 544, height: 90 },
    });
    expect(found.overflow).toEqual([]);
    const gap = (box: Rect, own: Rect) =>
      Math.hypot(
        Math.max(box.left - own.right, own.left - box.right, 0),
        Math.max(box.top - own.bottom, own.top - box.bottom, 0),
      );
    for (const id of ["editor", "writer", "tester"]) {
      const own = cards.find((c) => c.id === id)?.body as Rect;
      const box = rect(found.placed.find((c) => c.id === id) as PlacedCard);
      const nearest = Math.min(...people.map((other) => gap(box, other)));
      expect(gap(box, own), id).toBe(nearest);
    }
  });
});

// M11.44: what five viewers found in the pictures of the running city. Each moment is the recorded
// page: what stood where, and where its cards were.

type Box = readonly [number, number, number, number];
const box = ([left, top, right, bottom]: Box): Rect => ({ left, top, right, bottom });

interface Recorded {
  readonly view: { readonly width: number; readonly height: number };
  readonly row: { readonly width: number; readonly height: number };
  /** Header, foot, signs, roofs, numbers and raised hands. */
  readonly page: readonly Box[];
  /** Each card's person, size and place, requests first. */
  readonly cards: Readonly<
    Record<
      string,
      {
        readonly body: Box;
        readonly size: readonly [number, number];
        /** None at the page's first look. */
        readonly was?: readonly [number, number];
        readonly mark?: Box;
        readonly walking?: true;
      }
    >
  >;
}

/**
 * The moment's request as the page sends it once a card has read wrong for a moment: those are
 * offered a move.
 */
function offered({ view, row, page, cards }: Recorded) {
  const all = Object.entries(cards).map(([id, card]) => ({ id, ...card, at: box(card.body) }));
  const people = all.map((card) => card.at);
  const request: LayoutRequest = {
    viewport: view,
    reserved: [...page.map(box), ...people],
    people,
    walking: all.filter((card) => card.walking).map((card) => card.at),
    cards: all.map(({ id, at, size: [width, height], mark }) => ({
      id,
      width,
      height,
      body: at,
      decision: mark !== undefined,
      mark: mark === undefined ? undefined : box(mark),
    })),
    previous: new Map(
      all.flatMap(({ id, was }) =>
        was === undefined ? [] : [[id, { left: was[0], top: was[1] }]],
      ),
    ),
    row,
  };
  const wrong = misread(request);
  const result = layoutCards({
    ...request,
    cards: request.cards.map((card) => ({ ...card, arrival: wrong.has(card.id) })),
  });
  const card = (id: string) => result.placed.find((c) => c.id === id) as PlacedCard;
  const body = (id: string) => box((cards[id] as Recorded["cards"][string]).body);
  return { wrong, result, card, body };
}

/** Whether two lines cross, by where each one's ends lie beside the other. */
function cross(a: PlacedCard, b: PlacedCard): boolean {
  if (a.line === undefined || b.line === undefined) return false;
  type Line = NonNullable<PlacedCard["line"]>;
  const side = (s: Line, x: number, y: number) =>
    Math.sign((s.x2 - s.x1) * (y - s.y1) - (s.y2 - s.y1) * (x - s.x1));
  const [p, q] = [a.line, b.line];
  return (
    side(p, q.x1, q.y1) * side(p, q.x2, q.y2) < 0 && side(q, p.x1, p.y1) * side(q, p.x2, p.y2) < 0
  );
}

const between = (a: Rect, b: Rect) =>
  Math.hypot(
    Math.max(a.left - b.right, b.left - a.right, 0),
    Math.max(a.top - b.bottom, b.top - a.bottom, 0),
  );

const DESK = { view: VIEW, row: { width: 340, height: 56 } };
/** The signs, roofs, header and foot of the recorded page at 1440 x 900. */
const DESK_PAGE: Box[] = [
  [0, 16, 1440, 60],
  [1223, 30, 1237, 45],
  [1132, 832, 1424, 884],
  [1380, 16, 1424, 60],
  [24, 865, 537, 884],
  [850, 165, 946, 190],
  [323, 352, 405, 377],
  [1039, 304, 1113, 329],
  [500, 212, 585, 236],
  [796, 127, 884, 152],
  [679, 764, 761, 789],
  [647, 76, 793, 170],
  [800, 193, 996, 355],
  [289, 380, 439, 482],
  [999, 332, 1153, 449],
  [644, 583, 796, 690],
  [454, 239, 631, 347],
];

describe("a card's line and another robot", () => {
  // The first look of the page: nobody has a place yet, and 11:53's was chosen here to stay.
  it("chooses no line over 11:51 for 11:53, as at 00:02", () => {
    const { card, body } = offered({
      ...DESK,
      page: [
        [0, 16, 1440, 60],
        [1223, 31, 1237, 45],
        [1132, 832, 1424, 884],
        [1380, 16, 1424, 60],
        [24, 865, 370, 884],
        [370, 865, 439, 884],
        [647, 76, 793, 170],
        [800, 193, 996, 355],
        [289, 380, 439, 482],
        [999, 332, 1153, 449],
        [644, 583, 796, 690],
        [454, 239, 631, 347],
      ],
      cards: {
        "11:52": { body: [760, 211, 815, 306], size: [247, 60] },
        helper: { body: [748, 247, 783, 313], size: [232, 78] },
        "11:53": { body: [735, 326, 790, 421], size: [247, 60] },
        "11:55": { body: [845, 386, 900, 481], size: [247, 60] },
        "11:54": { body: [686, 406, 741, 501], size: [287, 60] },
        "11:51": { body: [761, 436, 816, 531], size: [287, 78] },
      },
    });
    const { line } = card("11:53");
    expect(line === undefined ? false : runsThrough(line, body("11:51"))).toBe(false);
  });

  // 00:19: 11:54 and 11:51 stand side by side, and each had the card of the other's side.
  const walked: Recorded = {
    ...DESK,
    page: DESK_PAGE,
    cards: {
      "11:52": { body: [476, 345, 531, 440], size: [247, 60], was: [203, 243] },
      helper: { body: [447, 361, 482, 427], size: [232, 78], was: [24, 312] },
      "11:53": { body: [735, 326, 790, 421], size: [247, 60], was: [846, 524] },
      "11:55": { body: [845, 386, 900, 481], size: [247, 60], was: [1004, 236] },
      "11:51": { body: [621, 464, 676, 559], size: [320, 99], was: [808, 592] },
      "11:54": { body: [686, 406, 741, 501], size: [287, 60], was: [349, 580] },
    },
  };

  it("keeps 11:54's line off 11:51 at 00:19, where it read as 11:51's card", () => {
    const { card, body } = offered(walked);
    const { line } = card("11:54");
    expect(line === undefined ? false : runsThrough(line, body("11:51"))).toBe(false);
  });

  it("does not cross the lines of two who stand side by side", () => {
    const { card } = offered(walked);
    expect(cross(card("11:54"), card("11:51"))).toBe(false);
  });

  it("nor with one request open, at 00:25", () => {
    const { card } = offered({
      ...DESK,
      page: [...DESK_PAGE, [462, 333, 482, 353], [485, 355, 516, 394]],
      cards: {
        "11:52": {
          body: [444, 353, 499, 448],
          size: [288, 104],
          was: [152, 242],
          mark: [462, 333, 482, 353],
        },
        helper: { body: [420, 370, 455, 436], size: [232, 78], was: [24, 354] },
        "11:53": { body: [735, 326, 790, 421], size: [247, 60], was: [846, 524] },
        "11:55": { body: [845, 386, 900, 481], size: [247, 60], was: [1004, 236] },
        "11:51": { body: [446, 442, 501, 537], size: [320, 99], was: [808, 592] },
        "11:54": { body: [686, 406, 741, 501], size: [287, 60], was: [349, 580] },
      },
    });
    expect(cross(card("11:54"), card("11:51"))).toBe(false);
  });

  it("takes the helper's card off 11:51's ring on a large screen", () => {
    const { card, body } = offered({
      view: { width: 2560, height: 1440 },
      row: { width: 544, height: 90 },
      page: [
        [0, 16, 2560, 61],
        [2299, 26, 2321, 49],
        [2206, 1372, 2544, 1424],
        [2500, 16, 2544, 60],
        [66, 1393, 940, 1423],
        [1492, 266, 1637, 306],
        [649, 565, 773, 605],
        [1794, 489, 1904, 529],
        [931, 340, 1059, 380],
        [1400, 203, 1531, 243],
        [1218, 1220, 1342, 1260],
        [1163, 122, 1397, 272],
        [1408, 309, 1722, 568],
        [591, 608, 831, 771],
        [1726, 532, 1972, 719],
        [1159, 933, 1401, 1104],
        [854, 383, 1137, 555],
        [861, 709, 893, 741],
        [1254, 795, 1286, 827],
        [899, 567, 948, 628],
        [1292, 653, 1341, 715],
      ],
      cards: {
        "11:52": {
          body: [833, 563, 921, 715],
          size: [461, 163],
          was: [365, 389],
          mark: [861, 709, 893, 741],
        },
        "11:54": {
          body: [1226, 650, 1314, 801],
          size: [562, 133],
          was: [1351, 794],
          mark: [1254, 795, 1286, 827],
        },
        helper: { body: [794, 591, 850, 696], size: [371, 123], was: [299, 805] },
        "11:53": { body: [1305, 523, 1392, 674], size: [372, 93], was: [1428, 93] },
        "11:55": { body: [1481, 618, 1568, 769], size: [372, 93], was: [1757, 380] },
        "11:51": { body: [690, 746, 777, 898], size: [437, 123], was: [24, 594] },
      },
    });
    const other = body("11:51");
    // The ring at their feet, as wide and as low as the layout takes it.
    const reach = (other.right - other.left) / 5;
    const ring = {
      left: other.left - reach,
      top: other.bottom - 3 * reach,
      right: other.right + reach,
      bottom: other.bottom + reach,
    };
    expect(overlaps(rect(card("helper")), ring)).toBe(false);
    const { line } = card("helper");
    expect(line === undefined ? false : runsThrough(line, other)).toBe(false);
    expect(cross(card("helper"), card("11:51"))).toBe(false);
  });

  // Still open: every place within reach is beside somebody else or under another card's line, and
  // only moving a second card would free one.
  it.fails("keeps the helper's line off 11:55:11 in Busy", () => {
    const { card, body } = offered({
      ...DESK,
      page: [
        ...DESK_PAGE.filter(([left]) => left !== 24),
        [30, 870, 38, 878],
        [54, 864, 600, 884],
        [920, 572, 940, 592],
        [639, 432, 659, 452],
        [779, 527, 799, 547],
        [662, 343, 693, 382],
        [802, 438, 833, 477],
        [943, 483, 974, 522],
      ],
      cards: {
        "11:56:15": {
          body: [902, 481, 957, 576],
          size: [354, 85],
          was: [967, 556],
          mark: [920, 572, 940, 592],
        },
        "11:52": {
          body: [621, 341, 676, 436],
          size: [288, 104],
          was: [343, 583],
          mark: [639, 432, 659, 452],
        },
        "11:54": {
          body: [761, 436, 816, 531],
          size: [353, 85],
          was: [814, 657],
          mark: [779, 527, 799, 547],
        },
        helper: { body: [596, 358, 631, 424], size: [232, 78], was: [24, 402] },
        "11:53": { body: [735, 326, 790, 421], size: [247, 60], was: [894, 92] },
        "11:55": { body: [845, 386, 900, 481], size: [274, 60], was: [1001, 236] },
        "11:55:11": { body: [476, 345, 531, 440], size: [274, 60], was: [24, 312] },
        "11:56:49": { body: [408, 302, 463, 397], size: [320, 79], was: [78, 223] },
        "11:51": { body: [351, 466, 406, 561], size: [287, 78], was: [24, 504] },
        "11:55:29": { body: [686, 406, 741, 501], size: [274, 78], was: [386, 706] },
        "11:55 lantern": { body: [638, 233, 693, 328], size: [314, 78], was: [24, 78] },
        "glass-sc": { body: [608, 243, 643, 309], size: [232, 78], was: [364, 84] },
      },
    });
    const { line } = card("helper");
    expect(line === undefined ? false : runsThrough(line, body("11:55:11"))).toBe(false);
  });

  it("brings a walker's card along from beside those who stay, long before 440 px", () => {
    const { card, body } = offered({
      view: { width: 2560, height: 1440 },
      row: { width: 544, height: 90 },
      page: [
        [0, 16, 2560, 61],
        [2206, 1372, 2544, 1424],
        [24, 1394, 845, 1424],
        [1492, 266, 1637, 306],
        [649, 565, 773, 605],
        [1794, 489, 1904, 529],
        [931, 340, 1059, 380],
        [1400, 203, 1531, 243],
        [1218, 1220, 1342, 1260],
        [1163, 122, 1397, 272],
        [1408, 309, 1722, 568],
        [591, 608, 831, 771],
        [1726, 532, 1972, 719],
        [1159, 933, 1401, 1104],
        [854, 383, 1137, 555],
      ],
      cards: {
        "11:52": {
          body: [905, 617, 993, 769],
          size: [512, 125],
          was: [1429, 69],
          walking: true,
        },
        helper: { body: [863, 669, 919, 774], size: [371, 153], was: [778, 171], walking: true },
        "11:53": { body: [1305, 523, 1392, 674], size: [372, 93], was: [1505, 842] },
        "11:55": { body: [1481, 618, 1568, 769], size: [372, 93], was: [1604, 725] },
        "11:51": { body: [1372, 725, 1460, 877], size: [512, 155], was: [1442, 948] },
        "11:54": { body: [1226, 650, 1314, 801], size: [437, 93], was: [708, 930] },
      },
    });
    const at = rect(card("11:52"));
    for (const other of ["11:53", "11:55", "11:51", "11:54"]) {
      expect(between(at, body("11:52")), other).toBeLessThan(between(at, body(other)));
    }
  });
});

// M11.50: a raised hand is part of the robot that raises it, and an arrival takes the nearer place.
describe("a card's line and another robot's raised hand", () => {
  const palm = (x: number, y: number): Rect => ({
    left: x + 14,
    top: y - 82,
    right: x + 44,
    bottom: y - 44,
  });
  const own = body(355, 640);
  const other = body(320, 500);
  const hand = palm(320, 500);
  // Two places are left for the card: straight above, over the other's hand, and above to one side.
  const signs: Rect[] = [
    { left: 0, top: 0, right: 1440, bottom: 246 },
    { left: 0, top: 350, right: 1440, bottom: 900 },
    { left: 0, top: 246, right: 232, bottom: 350 },
    { left: 484, top: 246, right: 508, bottom: 350 },
    { left: 792, top: 246, right: 1440, bottom: 350 },
  ];
  const request: LayoutRequest = {
    viewport: VIEW,
    reserved: [...signs, own, other, hand],
    people: [own, other],
    hands: new Map([[other, hand]]),
    cards: [{ id: "a", width: 232, height: 78, decision: true, body: own }],
  };

  it("takes the place whose line passes no other robot's hand", () => {
    const { line } = layoutCards(request).placed[0] as PlacedCard;
    expect(line && runsThrough(line, hand)).toBe(false);
  });

  it("counts no hand against the card of whoever raises it", () => {
    const mine = palm(355, 640);
    const asks = { ...request, reserved: [...signs, own, other, mine] };
    const at = (hands: ReadonlyMap<Rect, Rect>) => layoutCards({ ...asks, hands }).placed[0]?.left;
    expect(at(new Map([[own, mine]]))).toBe(at(new Map()));
  });
});

describe("a card whose robot has arrived", () => {
  const robot = body(480, 500);
  // Signs all round it: beside it there is no room, a little further there is, and in the margin.
  const signs: Rect[] = [{ left: 320, top: 360, right: 660, bottom: 620 }];
  const look = (arrived: boolean) =>
    layoutCards({
      viewport: VIEW,
      reserved: [...signs, robot],
      people: [robot],
      cards: [{ id: "a", width: 232, height: 78, body: robot, settle: arrived }],
      previous: new Map([["a", { left: 1184, top: 80 }]]),
    }).placed[0] as PlacedCard;

  it("takes the free place near it, not one far off in the margin", () => {
    expect(between(rect(look(true)), robot)).toBeLessThan(80);
  });

  it("keeps the margin while it walks on, where the card covers none of the city", () => {
    expect(look(false).left).toBe(24);
  });

  it("takes a place whose line is a little longer than the margin's, where it moves less", () => {
    const sign = { left: 220, top: 350, right: 430, bottom: 700 };
    const robot = body(300, 500);
    const { placed } = layoutCards({
      viewport: VIEW,
      reserved: [...CHROME, sign, robot],
      people: [robot],
      cards: [{ id: "a", width: 232, height: 78, body: robot, settle: true }],
      previous: new Map([["a", { left: 900, top: 420 }]]),
    });
    expect(placed[0]?.left).toBeGreaterThan(sign.right);
  });
});

describe("who reads wrong for a moment", () => {
  const own = body(400, 500);
  const request = { id: "a", width: 250, height: 74, body: own };
  // A card far up and right of its robot, on a line across the middle.
  const was = new Map([["a", { left: 700, top: 200 }]]);
  const on = body(560, 380);
  const read = (walking: Rect[]) =>
    misread({
      viewport: VIEW,
      reserved: [own, on],
      people: [own, on],
      walking,
      cards: [request],
      previous: was,
    });

  it("is the card whose line somebody stands on", () => {
    expect([...read([])]).toEqual(["a"]);
  });

  it("is nobody for one who only passes by", () => {
    expect([...read([on])]).toEqual([]);
  });

  it("is nobody for the raised hand of one who only passes by", () => {
    // Below the line, with a hand that reaches into it.
    const by = body(560, 480);
    const hand = { left: 560, top: 330, right: 590, bottom: 398 };
    const wrong = (raised: boolean, walking: Rect[] = []) =>
      misread({
        viewport: VIEW,
        reserved: [own, by, ...(raised ? [hand] : [])],
        people: [own, by],
        hands: new Map(raised ? [[by, hand]] : []),
        walking,
        // A request's card does not read as somebody else's for being nearer to them.
        cards: [{ ...request, decision: true }],
        previous: was,
      });
    expect([...wrong(false)]).toEqual([]);
    expect([...wrong(true)]).toEqual(["a"]);
    expect([...wrong(true, [by])]).toEqual([]);
  });

  const far = body(900, 500);
  const crossed = (walking: Rect[]) =>
    [
      ...misread({
        viewport: VIEW,
        reserved: [own, far],
        people: [own, far],
        walking,
        cards: [request, { id: "b", width: 250, height: 74, body: far }],
        previous: new Map([
          ["a", { left: 800, top: 200 }],
          ["b", { left: 300, top: 200 }],
        ]),
      }),
    ].sort();

  it("is both of two whose lines cross", () => {
    expect(crossed([])).toEqual(["a", "b"]);
  });

  it("is only the walker's, where a walker's line crosses that of one who stands", () => {
    expect(crossed([far])).toEqual(["b"]);
    expect(crossed([own])).toEqual(["a"]);
    expect(crossed([own, far])).toEqual([]);
  });
});

describe("a card chosen while somebody walks", () => {
  it("keeps a few steps clear of them, so they do not walk straight into it", () => {
    const own = body(700, 500);
    const walker = body(700, 308);
    const placed = (walking: Rect[]) =>
      layoutCards({
        viewport: VIEW,
        reserved: [...CHROME, own, walker],
        people: [own, walker],
        walking,
        cards: [{ id: "a", width: 250, height: 74, body: own }],
      }).placed[0] as PlacedCard;
    // Above its robot the card would end just under the other's feet.
    expect(between(rect(placed([])), walker)).toBeLessThan(30);
    expect(between(rect(placed([walker])), walker)).toBeGreaterThanOrEqual(30);
  });

  it("keeps them from their own robot too, which would walk into a card beside it", () => {
    const own = body(700, 500);
    const found = layoutCards({
      viewport: VIEW,
      reserved: [...CHROME, own],
      people: [own],
      walking: [own],
      cards: [{ id: "a", width: 250, height: 74, body: own }],
    }).placed[0] as PlacedCard;
    expect(between(rect(found), own)).toBeGreaterThanOrEqual(30);
  });

  // A request set far off, which may come back beside its robot.
  const asker = body(500, 400);
  const size = { width: 288, height: 104 };
  const comesHome = (walking: Rect[], passers: Rect[]) =>
    layoutCards({
      viewport: VIEW,
      reserved: [...CHROME, asker, ...passers],
      people: [asker, ...passers],
      walking,
      cards: [{ id: "a", ...size, decision: true, body: asker, back: true }],
      previous: new Map([["a", { left: 24, top: 80, ...size }]]),
    }).placed[0] as PlacedCard;

  it("keeps the same room where it comes home to its robot", () => {
    // Just left of the place it would take, clear of the card and not of the room.
    const passer = body(133, 300);
    expect(between(rect(comesHome([], [passer])), passer)).toBeLessThan(30);
    const home = comesHome([passer], [passer]);
    expect(home.line).toBeUndefined();
    expect(between(rect(home), passer)).toBeGreaterThanOrEqual(30);
  });

  it("comes home all the same where no place beside its robot has that room", () => {
    const everywhere = { left: 0, top: 0, right: 1440, bottom: 900 };
    expect(comesHome([everywhere], []).line).toBeUndefined();
  });

  it("keeps the same room where it leaves a door", () => {
    const own = body(720, 450);
    const door = { left: 700, top: 300, right: 730, bottom: 340 };
    const passer = body(1049, 366);
    const lay = (walking: Rect[], doors: Rect[], previous?: ReadonlyMap<string, PlacedCard>) =>
      layoutCards({
        viewport: VIEW,
        reserved: [...CHROME, own, passer],
        people: [own, passer],
        walking,
        doors,
        cards: [{ id: "a", width: 250, height: 74, body: own }],
        ...(previous === undefined ? {} : { previous }),
      }).placed[0] as PlacedCard;
    const over = new Map([["a", lay([], [])]]);
    expect(between(rect(lay([], [door], over)), passer)).toBeLessThan(30);
    const off = rect(lay([passer], [door], over));
    expect(overlaps(off, door)).toBe(false);
    expect(between(off, passer)).toBeGreaterThanOrEqual(30);
  });

  it("leaves a door though the room kept from walkers holds only places over it", () => {
    const own = body(720, 450);
    const door = { left: 700, top: 300, right: 730, bottom: 340 };
    // To both sides and below: with their room kept, only the place over the door is left.
    const walkers = [
      { left: 0, top: 0, right: 560, bottom: 900 },
      { left: 1030, top: 0, right: 1440, bottom: 900 },
      { left: 0, top: 500, right: 1440, bottom: 900 },
    ];
    const lay = (walking: Rect[], doors: Rect[], previous?: ReadonlyMap<string, PlacedCard>) =>
      layoutCards({
        viewport: VIEW,
        reserved: [...CHROME, own],
        people: [own],
        walking,
        doors,
        cards: [{ id: "a", width: 250, height: 74, body: own }],
        ...(previous === undefined ? {} : { previous }),
      }).placed[0] as PlacedCard;
    const over = new Map([["a", lay([], [])]]);
    expect(overlaps(rect(over.get("a") as PlacedCard), door)).toBe(true);
    expect(overlaps(rect(lay(walkers, [door], over)), door)).toBe(false);
  });

  it("is given up before the room of somebody's card is", () => {
    // Six in front of a panel, the third and fifth walking: keeping every card off them leaves
    // no room for one of the six.
    const usual = crowd(6, 44, { sidebar: true, long: true });
    const people = [...usual.bodies.values()];
    const walking = people.filter((_, i) => i === 2 || i === 4);
    expect(layoutCards({ ...usual.request, people }).overflow).toEqual([]);
    expect(layoutCards({ ...usual.request, people, walking }).overflow).toEqual([]);
  });

  it("is placed all the same where there is no such room", () => {
    // A view so low that every place for this card is within a few steps of them.
    const walker = { left: 0, top: 290, right: 460, bottom: 300 };
    const found = layoutCards({
      viewport: { width: 460, height: 300 },
      reserved: [walker],
      people: [walker],
      walking: [walker],
      cards: [{ id: "a", width: 390, height: 250 }],
    });
    expect(found.overflow).toEqual([]);
  });
});

describe("two cards offered a move, whose lines cross", () => {
  // Two requests, the first of which alone has somewhere better to go: left of its own robot.
  const own = body(600, 500);
  const far = body(900, 500);
  const walls: Rect[] = [
    { left: 935, top: 230, right: 1440, bottom: 850 },
    { left: 680, top: 515, right: 1440, bottom: 850 },
    { left: 680, top: 420, right: 865, bottom: 510 },
    { left: 830, top: 230, right: 935, bottom: 410 },
    { left: 1015, top: 64, right: 1440, bottom: 230 },
    { left: 680, top: 64, right: 1440, bottom: 134 },
    { left: 16, top: 64, right: 755, bottom: 242 },
    { left: 16, top: 512, right: 865, bottom: 850 },
  ];
  const size = { width: 250, height: 74, decision: true };
  const cards: LayoutCard[] = [
    { id: "a", ...size, body: own },
    { id: "b", ...size, body: far },
  ];
  const previous = new Map([
    ["a", { left: 760, top: 140 }],
    ["b", { left: 420, top: 250 }],
  ]);
  const offer = (offered: readonly string[], walking: Rect[] = [], order = cards) =>
    layoutCards({
      viewport: VIEW,
      reserved: [...CHROME, own, far, ...walls],
      people: [own, far],
      walking,
      previous,
      cards: order.map((card) => ({ ...card, arrival: offered.includes(card.id) })),
    }).placed;
  const uncrossed = (placed: readonly PlacedCard[]) =>
    misread({
      viewport: VIEW,
      reserved: [own, far],
      cards,
      previous: new Map(placed.map((card) => [card.id, card])),
    }).size === 0;

  it("moves the one that can, though it chooses before the other's line is down", () => {
    expect(uncrossed(offer([]))).toBe(false);
    expect(uncrossed(offer(["a"]))).toBe(true);
    expect(uncrossed(offer(["b"]))).toBe(false);
    expect(uncrossed(offer(["a", "b"]))).toBe(true);
  });

  it("moves nobody who stands for the line of one who passes", () => {
    expect(offer(["a", "b"], [far])[0]).toMatchObject({ left: 760, top: 140 });
  });

  it("moves nobody who stands for a walker's line that is down before theirs", () => {
    const placed = offer(["a"], [far], [...cards].reverse());
    expect(placed.find((card) => card.id === "a")).toMatchObject({ left: 760, top: 140 });
  });
});

/**
 * #704: many more than the view can hold, standing where they will in the middle of it, the first
 * `asking` of them asking, the longest waiting first.
 */
function throng(count: number, asking: number, seed = 1): LayoutRequest {
  const random = seeded(seed * 7919);
  const people = Array.from({ length: count }, () =>
    body(Math.round(200 + random() * 1040), Math.round(250 + random() * 500)),
  );
  const cards: LayoutCard[] = people.map((own, i) => {
    const decision = i < asking;
    return { id: `p${i}`, width: 220, height: decision ? 108 : 74, decision, body: own };
  });
  const reserved = [...CHROME, ...people];
  return { viewport: VIEW, reserved, people, cards, row: { width: 360, height: 48 } };
}

/** The look after: everybody stands, and whoever had a card is where they were. */
const after = (request: LayoutRequest, shown: LayoutResult): LayoutRequest => ({
  ...request,
  previous: new Map(shown.placed.map((c) => [c.id, c])),
  listed: true,
});

/** Into the right half of the view. */
const shifted = ({ left, top, right, bottom }: Rect): Rect => ({
  left: 640 + left / 2,
  top,
  right: 640 + right / 2,
  bottom,
});

describe("layoutCards with a big crowd", () => {
  // Places looked at, which is the same on every computer: about 50 ms of this one's work.
  const MOST = 300_000;

  it.each([
    [25, 5],
    [50, 10],
    [50, 50],
    [200, 40],
  ])("stops looking: %i people, %i of them asking", (count, asking) => {
    const request = throng(count, asking);
    const first = layoutCards(request);
    expect(work.places, "the first look").toBeLessThan(MOST);
    const next = layoutCards(after(request, first));
    expect(work.places, "the next").toBeLessThan(MOST);
    // Stopping early leaves nobody out of sight: each has a card or is named in the row.
    expect(faults(request, first)).toEqual([]);
    expect(faults(after(request, first), next)).toEqual([]);
  });

  it("names no row where every one of a crowd has a card", () => {
    // Speech bubbles keep off the row, and there is none to keep off.
    for (let seed = 1; seed <= 15; seed++) {
      const { request } = crowd(14, seed);
      const { overflow, row } = layoutCards(request);
      expect({ overflow, row }, `seed ${seed}`).toEqual({ overflow: [], row: undefined });
    }
  });

  it("is not held back by the places of where everybody stood before", () => {
    // Twenty-five who have all moved on since their cards were placed: 22 cards have room.
    const both = throng(50, 0, 14).people ?? [];
    const scene = (people: readonly Rect[]): LayoutRequest => ({
      viewport: VIEW,
      reserved: [...CHROME, ...people],
      people,
      cards: people.map((own, i) => {
        const decision = i < 5;
        return { id: `p${i}`, width: 220, height: decision ? 108 : 74, decision, body: own };
      }),
      row: { width: 360, height: 48 },
      listed: true,
    });
    const before = layoutCards(scene(both.slice(25)));
    const { placed } = layoutCards(after(scene(both.slice(0, 25)), before));
    expect(placed.length).toBeGreaterThanOrEqual(21);
  });

  it("gives the longest waiting their cards, also when fifty ask", () => {
    for (let seed = 1; seed <= 5; seed++) {
      const { placed } = layoutCards(throng(50, 50, seed));
      const shown = new Set(placed.map((c) => c.id));
      expect([shown.has("p0"), shown.has("p1"), shown.has("p2")], `seed ${seed}`).toEqual([
        true,
        true,
        true,
      ]);
    }
  });

  it("comes to rest: the same crowd, looked at again, moves nobody and drops nobody", () => {
    const request = throng(50, 10);
    let shown = layoutCards(request);
    for (let look = 0; look < 3; look++) shown = layoutCards(after(request, shown));
    expect(layoutCards(after(request, shown))).toEqual(shown);
  });

  /**
   * A crowd in the right half of the view and, well left of it, one robot with a small card, last in
   * order: the only room for that card is a pocket whose near edge is `from` pixels in.
   */
  function withOneApart(asking: number, from: number): LayoutRequest {
    const crowded = throng(200, asking);
    const apart = body(100, 400);
    const pocket = { left: from, top: 334, right: from + 175, bottom: 392 };
    const around: Rect[] = [
      { left: 0, top: 64, right: 140 + pocket.right, bottom: pocket.top - 5 },
      { left: 0, top: pocket.bottom + 5, right: 140 + pocket.right, bottom: 850 },
      { left: 0, top: pocket.top, right: apart.left - 5, bottom: pocket.bottom },
      { left: pocket.right + 5, top: pocket.top, right: 140 + pocket.right, bottom: pocket.bottom },
    ];
    // Further in than beside them, the near side is closed too.
    if (from - 5 > apart.right + 4) {
      around.push({
        left: apart.right + 4,
        top: pocket.top,
        right: from - 5,
        bottom: pocket.bottom,
      });
    }
    const last = { id: "apart", width: 160, height: 50, decision: false, body: apart };
    const people = [...(crowded.people ?? []).map(shifted), apart];
    return {
      ...crowded,
      cards: [...crowded.cards.map((c) => ({ ...c, body: shifted(c.body as Rect) })), last],
      people,
      reserved: [...CHROME, ...around, ...people],
    };
  }

  it("still looks beside the last to choose, once a run has searched far enough", () => {
    const { placed } = layoutCards(withOneApart(40, 133));
    expect(placed.map((c) => c.id)).toContain("apart");
  });

  it("searches for whoever lost their place before it searches for newcomers", () => {
    // The pocket is a little further off than beside them, and where their card was is taken now.
    const request = withOneApart(0, 170);
    const { placed } = layoutCards({
      ...request,
      previous: new Map([["apart", { left: 133, top: 338 }]]),
      listed: true,
    });
    expect(placed.map((c) => c.id)).toContain("apart");
  });

  /** The whole view taken but for these rooms, each just large enough for a card of its size. */
  function onlyRooms(
    viewport: { width: number; height: number },
    rooms: readonly { left: number; top: number; width: number; height: number }[],
  ): Rect[] {
    const open = rooms.map(({ left, top, width, height }) => ({
      left: left - 5,
      top: top - 5,
      right: left + width + 5,
      bottom: top + height + 5,
    }));
    const edges = [0, viewport.height, ...open.flatMap((r) => [r.top, r.bottom])];
    const heights = [...new Set(edges)].sort((a, b) => a - b);
    return heights.slice(1).flatMap((bottom, i) => {
      const top = heights[i] as number;
      const across = open
        .filter((r) => r.top < bottom && r.bottom > top)
        .sort((a, b) => a.left - b.left);
      const lefts = [0, ...across.map((r) => r.right)];
      const rights = [...across.map((r) => r.left), viewport.width];
      return lefts.map((left, at) => ({ left, top, right: rights[at] as number, bottom }));
    });
  }

  /** So many cards of agents nobody sees on screen, for which there is no room. */
  const others = (count: number): LayoutCard[] =>
    Array.from({ length: count }, (_, i) => ({ id: `other${i}`, width: 300, height: 100 }));

  it("stops looking for requests whose robots are off the screen", () => {
    const cards = Array.from({ length: 200 }, (_, i) => ({
      id: `p${i}`,
      width: 220,
      height: 108,
      decision: true,
    }));
    const request = { viewport: VIEW, reserved: CHROME, cards, row: { width: 360, height: 48 } };
    const found = layoutCards(request);
    expect(work.places).toBeLessThan(MOST);
    expect(faults(request, found)).toEqual([]);
    expect(found.placed.map((c) => c.id)).toEqual(found.placed.map((_, i) => `p${i}`));
  });

  it("moves the card in the hand to other room where an older request needs its place", () => {
    const wide = { left: 480, top: 252, width: 330, height: 108 };
    const small = { left: 960, top: 540, width: 220, height: 80 };
    const { placed } = layoutCards({
      viewport: VIEW,
      reserved: onlyRooms(VIEW, [wide, small]),
      cards: [
        { id: "older", width: 330, height: 108, decision: true },
        { id: "newer", width: 220, height: 80, decision: true, held: true },
        ...others(12),
      ],
      previous: new Map([["newer", { left: wide.left, top: wide.top }]]),
      row: { width: 360, height: 48 },
      listed: true,
    });
    expect(placed.map((c) => c.id)).toEqual(["older", "newer"]);
  });

  it("keeps no room for the row where that is what leaves somebody out", () => {
    // Thirteen rooms for thirteen cards. The row fits only in one of the middle column.
    const rooms = Array.from({ length: 13 }, (_, i) => ({
      left: [576, 96, 1056][i % 3] as number,
      top: 516 - 96 * Math.floor(i / 3),
      width: 300,
      height: 60,
    }));
    const { overflow, row } = layoutCards({
      viewport: VIEW,
      reserved: onlyRooms(VIEW, rooms),
      cards: rooms.map((_, i) => ({ id: `p${i}`, width: 300, height: 60 })),
      row: { width: 280, height: 48 },
    });
    expect({ overflow, row }).toEqual({ overflow: [], row: undefined });
  });

  it("gives the only room to the agent just selected, not to one that had a card", () => {
    const { placed } = layoutCards({
      viewport: VIEW,
      reserved: onlyRooms(VIEW, [{ left: 480, top: 252, width: 220, height: 74 }]),
      cards: [
        { id: "selected", width: 220, height: 74, held: true },
        ...others(12),
        { id: "idle", width: 220, height: 74 },
      ],
      previous: new Map([["idle", { left: 900, top: 600 }]]),
      row: { width: 360, height: 48 },
      listed: true,
    });
    expect(placed.map((c) => c.id)).toEqual(["selected"]);
  });

  /**
   * Eleven cards stand down the left side. The room over the robots of the last three holds the large
   * card or both small ones. With `apart`, the one far off that has the row's place holds the large
   * card or one small one.
   */
  function oneRoomForTwo(large: Partial<LayoutCard> = {}, apart = false): LayoutRequest {
    const viewport = { width: 900, height: 500 };
    const side = Array.from({ length: 11 }, (_, i) => ({ left: 24, top: 12 + 42 * i }));
    const rooms = [
      { left: 24, top: 12, width: 100, height: 471 },
      { left: 168, top: 252, width: 232, height: 30 },
      ...(apart ? [{ left: 648, top: 396, width: 228, height: 40 }] : []),
    ];
    return {
      viewport,
      reserved: onlyRooms(viewport, rooms),
      cards: [
        ...side.map((_, i) => ({ id: `side${i}`, width: 100, height: 30 })),
        { id: "large", width: 215, height: 30, body: body(284, 376), ...large },
        { id: "small1", width: 112, height: 30, body: body(224, 376) },
        { id: "small2", width: 112, height: 30, body: body(344, 376) },
      ],
      previous: new Map(side.map((at, i) => [`side${i}`, at])),
      ...(apart ? { row: { width: 200, height: 30 } } : {}),
    };
  }

  it("gives one card more a place where nobody who has one moves for it", () => {
    const request = oneRoomForTwo();
    const { placed, overflow } = layoutCards(request);
    expect(overflow).toEqual(["large"]);
    const side = placed.slice(0, 11).map(({ id, left, top }) => [id, { left, top }]);
    expect(side).toEqual([...(request.previous ?? [])]);
  });

  it("does not take the selected agent's card for one card more", () => {
    expect(layoutCards(oneRoomForTwo({ held: true })).overflow).toEqual(["small1", "small2"]);
  });

  it("nor right after a jump of the camera, when nobody has a place yet", () => {
    // The room is off the grid of the whole view: the large card finds it only by looking near its
    // robot, and the small ones right beside theirs.
    const { viewport, cards } = oneRoomForTwo({ held: true, body: body(284, 400) });
    const { overflow } = layoutCards({
      viewport,
      reserved: onlyRooms(viewport, [
        { left: 24, top: 12, width: 100, height: 471 },
        { left: 168, top: 255, width: 232, height: 30 },
      ]),
      cards: cards.map((card) =>
        card.id.startsWith("small")
          ? { ...card, body: body(card.id === "small1" ? 224 : 344, 379) }
          : card,
      ),
    });
    expect(overflow).toEqual(["small1", "small2"]);
  });

  it("gives the row's room to whoever was left out, and leaves the rest where they went", () => {
    const { overflow, row } = layoutCards(oneRoomForTwo({}, true));
    expect({ overflow, row }).toEqual({ overflow: [], row: undefined });
  });

  it("offers the row's room to nobody who has a card", () => {
    // The lowest at the side has just arrived near that room, which is far better for its card. The
    // other room is too low for it.
    const request = oneRoomForTwo({}, true);
    const cards = request.cards.map((card) =>
      card.id === "side10" ? { ...card, height: 35, body: body(540, 470), settle: true } : card,
    );
    const { overflow, row } = layoutCards({ ...request, cards });
    expect({ overflow, row }).toEqual({ overflow: [], row: undefined });
  });

  it("keeps a count at its place when an agent is selected after a jump of the camera", () => {
    const room = { left: 480, top: 252, width: 220, height: 74 };
    const { placed } = layoutCards({
      viewport: VIEW,
      reserved: onlyRooms(VIEW, [room]),
      cards: [
        { id: "count", width: 220, height: 74, pinned: true },
        { id: "selected", width: 220, height: 74, held: true },
        ...others(12),
      ],
      previous: new Map([["count", { left: room.left, top: room.top }]]),
      row: { width: 360, height: 48 },
      listed: true,
    });
    expect(placed.map((c) => c.id)).toEqual(["count"]);
  });

  it("never swaps the request in the hand for another", () => {
    // Somebody may be about to press Allow on it.
    const room = { left: 480, top: 252, width: 330, height: 108 };
    const { placed } = layoutCards({
      viewport: VIEW,
      reserved: onlyRooms(VIEW, [room]),
      cards: [
        { id: "older", width: 330, height: 108, decision: true },
        { id: "newer", width: 330, height: 108, decision: true, held: true },
        ...others(12),
      ],
      previous: new Map([["newer", { left: room.left, top: room.top }]]),
      row: { width: 360, height: 48 },
      listed: true,
    });
    expect(placed.map((c) => c.id)).toEqual(["newer"]);
  });
});
