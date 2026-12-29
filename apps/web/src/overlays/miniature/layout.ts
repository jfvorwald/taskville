// M11.18: where the cards go. Rectangles in, positions out, no DOM (design "Positions and
// crowding", "Size, density and access").

export interface Rect {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

export interface Segment {
  readonly x1: number;
  readonly y1: number;
  readonly x2: number;
  readonly y2: number;
}

/** A leg of a path on the ground, whose marks reach that far to either side of it. */
export interface Way extends Segment {
  readonly reach: number;
}

export interface LayoutCard {
  readonly id: string;
  readonly width: number;
  readonly height: number;
  /** A request: placed before everyone else. */
  readonly decision?: boolean | undefined;
  /** The person on screen. Absent: nobody to point at. */
  readonly body?: Rect | undefined;
  /** The number drawn on the person who asks, under their feet: its card below goes under it. */
  readonly mark?: Rect | undefined;
  /** The hand its person has raised: their own card's line may pass it. */
  readonly hand?: Rect | undefined;
  /** Its person has arrived and stands still: a card far off may move to a better place. */
  readonly settle?: boolean | undefined;
  /** It has read wrong for a moment because of those who stand (`misread`): it may move. */
  readonly arrival?: boolean | undefined;
  /** A count, whose place is its own: it is held there whatever else is tried. */
  readonly pinned?: boolean | undefined;
  /** Under the pointer, in focus or selected: it stays where it is, whoever else has to move. */
  readonly held?: boolean | undefined;
  /** A request that has stood away from its robot for a while: it goes back to it if it can. */
  readonly back?: boolean | undefined;
}

/** Where a card was, and how large: one of another size now may have to grow the other way. */
export interface Before {
  readonly left: number;
  readonly top: number;
  readonly width?: number | undefined;
  readonly height?: number | undefined;
}

export interface LayoutRequest {
  readonly viewport: { readonly width: number; readonly height: number };
  /** Chrome, signs, landmark tops, and every person's body and raised hand. */
  readonly reserved: readonly Rect[];
  /** Best first: requests by age, the selected person, work, trouble, idle. */
  readonly cards: readonly LayoutCard[];
  /** Every person's body: a card nearer to another of them than to its own reads as theirs. */
  readonly people?: readonly Rect[];
  /** Every raised hand: a line over another's runs over them as much as over their body. */
  readonly hands?: readonly Rect[];
  /** Of those, the ones on their way: a card chosen anew keeps a few steps clear of them. */
  readonly walking?: readonly Rect[];
  /** The path ahead of everybody who walks, as it is drawn on the ground. */
  readonly ways?: readonly Way[];
  /** The buildings' doors, which a card leaves in view where it can. */
  readonly doors?: readonly Rect[];
  /** Where each card was last. A card stays there while the place is still good. */
  readonly previous?: ReadonlyMap<string, Before>;
  /** The row naming whoever does not fit, kept free when somebody does not. */
  readonly row?: { readonly width: number; readonly height: number };
  /** Somebody is named in the row whatever fits, so its place is kept from the start. */
  readonly listed?: boolean;
}

export interface PlacedCard {
  readonly id: string;
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
  /** From the person to the card's edge; absent for a card beside its person. */
  readonly line?: Segment;
}

export interface LayoutResult {
  readonly placed: readonly PlacedCard[];
  readonly overflow: readonly string[];
  readonly row?: Rect;
}

/** Space between two cards, and between a card and anything reserved. */
const GAP = 8;
const CLEARANCE = 4;
/** How far a card stays from the edge of the view. */
const EDGE = 12;
/** The margins the far cards line up in. */
const MARGIN = 24;
/** A card this close to its person needs no line. */
const BESIDE = 16;
/** A card left this far behind looks for a better place. */
const KEEP_WITHIN = 440;
/** A line longer than this is a long one (the approved pictures). */
const LONG = 270;
/** How far from its robot a request may stand before a margin is as good. */
const CLOSE_BY = 48;
/** What a long line's card, and one across the city from its person, or above a request, cost. */
const PAST_LONG = 2;
const OTHER_SIDE = 150;
/** A request set apart belongs low, in the corners under its person. */
const HIGH_REQUEST = 120;
/** What a place beside somebody else costs: more than any good place further off. */
const BESIDE_ANOTHER = 600;
/** A request has its robot's number: nearer to another it only has to keep off their ring. */
const NEAR_ANOTHER = 40;
/** What a line over somebody else's figure costs: it reads as their card. */
const THROUGH_ANOTHER = 600;
/** And two lines that cross, which leads the eye to the wrong robot. */
const CROSSED = 160;
/** The room a card chosen anew leaves around whoever walks, for the steps they are about to take. */
const ROOM = 30;
/** What it costs to stand over a building's door. */
const OVER_A_DOOR = 60;
/** And one over the path of somebody who walks. */
const OVER_A_WAY = 500;
/** How far off the middle a person has to stand to be on a side. */
const ON_A_SIDE = 40;
/** How many orders a fresh layout tries while a line stays long. */
const TURNS = 5;
/** What it costs to move a card, and more the further it goes, and to leave one far off. */
const MOVED = 150;
const PER_PIXEL = 0.25;
const STRANDED = 2000;
/** A settled card moves only for a place that much better. */
const WORTH_MOVING = 40;

/**
 * How much larger the city is than in the approved pictures, which the lengths above are for: on a
 * larger screen a line may be longer by as much. A smaller screen keeps them as they are.
 */
const PICTURE = { width: 1440, height: 900 };
const scaleOf = ({ viewport }: LayoutRequest): number =>
  Math.max(1, Math.min(viewport.width / PICTURE.width, viewport.height / PICTURE.height));

interface Point {
  readonly left: number;
  readonly top: number;
}

const boxAt = (card: LayoutCard, { left, top }: Point): Rect => ({
  left,
  top,
  right: left + card.width,
  bottom: top + card.height,
});

export const overlaps = (a: Rect, b: Rect, gap = 0): boolean =>
  a.left < b.right + gap &&
  a.right > b.left - gap &&
  a.top < b.bottom + gap &&
  a.bottom > b.top - gap;

/** The part of the line from 0 to 1 that lies inside `r`, if any. */
function inside({ x1, y1, x2, y2 }: Segment, r: Rect): readonly [number, number] | undefined {
  let from = 0;
  let to = 1;
  const clip = (p: number, q: number): boolean => {
    if (p === 0) return q > 0;
    const at = q / p;
    if (p < 0) from = Math.max(from, at);
    else to = Math.min(to, at);
    return from < to;
  };
  const dx = x2 - x1;
  const dy = y2 - y1;
  const hit =
    clip(-dx, x1 - (r.left + 1)) &&
    clip(dx, r.right - 1 - x1) &&
    clip(-dy, y1 - (r.top + 1)) &&
    clip(dy, r.bottom - 1 - y1);
  return hit ? [from, to] : undefined;
}

/** Most rectangles are nowhere near a line: that is said before where they would meet is worked out. */
const aside = ({ x1, y1, x2, y2 }: Segment, r: Rect): boolean =>
  (x1 <= r.left && x2 <= r.left) ||
  (x1 >= r.right && x2 >= r.right) ||
  (y1 <= r.top && y2 <= r.top) ||
  (y1 >= r.bottom && y2 >= r.bottom);

export const crosses = (line: Segment, r: Rect): boolean =>
  !aside(line, r) && inside(line, r) !== undefined;

/** Whether two lines cross one another. */
function meet(a: Segment, b: Segment): boolean {
  const side = (s: Segment, x: number, y: number) =>
    Math.sign((s.x2 - s.x1) * (y - s.y1) - (s.y2 - s.y1) * (x - s.x1));
  return (
    side(a, b.x1, b.y1) * side(a, b.x2, b.y2) < 0 && side(b, a.x1, a.y1) * side(b, a.x2, a.y2) < 0
  );
}

const distance = (a: Rect, b: Rect): number =>
  Math.hypot(
    Math.max(a.left - b.right, b.left - a.right, 0),
    Math.max(a.top - b.bottom, b.top - a.bottom, 0),
  );

const clamp = (value: number, low: number, high: number) => Math.min(Math.max(value, low), high);

/** The part of a person's box that their torso and the ring at their feet fill. */
const figure = (body: Rect): Rect => {
  const width = body.right - body.left;
  const height = body.bottom - body.top;
  return {
    left: body.left + width * 0.3,
    top: body.top + height * 0.35,
    right: body.right - width * 0.3,
    bottom: body.bottom - height * 0.2,
  };
};

/** The line from a person's figure to a card's edge. None for a card beside them. */
export function lineBetween(body: Rect | undefined, box: Rect): Segment | undefined {
  if (body === undefined || distance(body, box) <= BESIDE) return undefined;
  const x1 = (body.left + body.right) / 2;
  const y1 = body.top + (body.bottom - body.top) * 0.55;
  const x2 = clamp(x1, box.left, box.right);
  const y2 = clamp(y1, box.top, box.bottom);
  const within = inside({ x1, y1, x2, y2 }, figure(body));
  const start = within === undefined ? 0 : within[1];
  return {
    x1: Math.round(x1 + (x2 - x1) * start),
    y1: Math.round(y1 + (y2 - y1) * start),
    x2: Math.round(x2),
    y2: Math.round(y2),
  };
}

interface Candidate {
  readonly box: Rect;
  readonly line: Segment | undefined;
  readonly cost: number;
  /** What of the cost is for standing beside somebody else, or over the path of a walk. */
  readonly poor: number;
  readonly hides: boolean;
  readonly overDoor: boolean;
  /** What of `poor` is for a line over somebody else, and whether its line crosses one that stays. */
  readonly over: number;
  readonly crossed: boolean;
}

/** The cards already down, and what the rest must keep clear of. */
interface Board {
  readonly request: LayoutRequest;
  readonly scale: number;
  /** Cards are sought near their people; otherwise in the margins, which pack tighter. */
  readonly close: boolean;
  /** Nobody is drawn to where they were. */
  readonly anywhere: boolean;
  readonly reserved: readonly Rect[];
  /** Whoever walks, while the card being placed keeps a few steps clear of them. */
  readonly apart: readonly Rect[];
  /** Lines that stand, of cards yet to be placed, which the card being placed must see too. */
  readonly present: readonly Segment[];
  /** The cards of those who walk, whose lines are soon gone. */
  readonly passing: ReadonlySet<string>;
  readonly placed: PlacedCard[];
  /** Past this many places looked at, a card looks only beside its person. */
  readonly until: number;
  /** Each person's body, and the ring at their feet. */
  readonly rings: readonly { readonly body: Rect; readonly ring: Rect }[];
}

const emptyBoard = (
  request: LayoutRequest,
  reserved: readonly Rect[],
  { close = true, anywhere = false }: Partial<Choices> = {},
): Board => ({
  request,
  scale: scaleOf(request),
  reserved,
  close,
  anywhere,
  apart: [],
  present: [],
  passing: new Set(
    request.cards
      .filter(({ body }) => body !== undefined && request.walking?.includes(body))
      .map((card) => card.id),
  ),
  placed: [],
  until: big(request) ? work.places + SEARCHED : Number.POSITIVE_INFINITY,
  rings: (request.people ?? []).map((body) => ({ body, ring: ringOf(body) })),
});

/** What the way from where the card was costs. */
function wayFrom({ request, scale }: Board, { id }: LayoutCard, { left, top }: Rect): number {
  const last = request.previous?.get(id);
  return last === undefined
    ? 0
    : (Math.hypot(last.left - left, last.top - top) * PER_PIXEL) / scale;
}

const grown = ({ left, top, right, bottom }: Rect, by: number): Rect => ({
  left: left - by,
  top: top - by,
  right: right + by,
  bottom: bottom + by,
});

/**
 * Only some twenty cards fit beside a city, and each that finds no place costs thousands of places
 * looked at, in every arrangement tried: a big crowd stopped the page. Up to a small one everything
 * is looked at. Above it a run searches so far for those who choose first (requests, then whoever
 * holds a place, then the rest) and only beside their robot for those after; and a look tries other
 * arrangements only until it has looked so far.
 */
const SMALL = 12;
const SEARCHED = 60_000;
const TRIED = 150_000;

const big = ({ cards }: LayoutRequest): boolean => cards.length > SMALL;

/**
 * The places the last look asked about. What a look costs is counted in these and never in time, so
 * that a slow computer places the cards where a fast one does.
 */
export const work = { places: 0 };

/**
 * The card at `at`, or nothing when that place will not do; `clear`: nor beside somebody else, nor
 * over a walk's path.
 */
function candidate(
  board: Board,
  card: LayoutCard,
  at: Point,
  clear = false,
): Candidate | undefined {
  work.places += 1;
  const { width, height } = board.request.viewport;
  const box = boxAt(card, { left: Math.round(at.left), top: Math.round(at.top) });
  if (box.left < EDGE || box.top < EDGE) return undefined;
  if (box.right > width - EDGE || box.bottom > height - EDGE) return undefined;
  for (const r of board.reserved) if (overlaps(box, r, CLEARANCE)) return undefined;
  for (const r of board.apart) if (overlaps(box, r, ROOM * board.scale)) return undefined;
  for (const other of board.placed) if (overlaps(box, boxAt(other, other), GAP)) return undefined;
  const hides =
    card.pinned !== true &&
    board.request.ways?.some((way) => crosses(way, grown(box, way.reach))) === true;
  const line = lineBetween(card.body, box);
  const over = runsOver(board, card, line) ? THROUGH_ANOTHER : 0;
  const poor = (crowding(board, card, box) ? BESIDE_ANOTHER : 0) + (hides ? OVER_A_WAY : 0) + over;
  if (clear && poor > 0) return undefined;
  let crossed = false;
  // One that has to go goes to the nearest good place, not to an equal one across the city.
  let cost = card.pinned === true || board.anywhere ? 0 : wayFrom(board, card, box);
  for (const other of board.placed) {
    // A line never runs through another card's words.
    if (line !== undefined && crosses(line, boxAt(other, other))) return undefined;
    if (other.line !== undefined && crosses(other.line, box)) return undefined;
    if (line !== undefined && other.line !== undefined && meet(line, other.line)) {
      // A walker's line costs in the choice of a place, and makes no card wrong where it is.
      crossed ||= !board.passing.has(other.id);
      cost += CROSSED;
    }
  }
  for (const other of board.present) {
    if (line !== undefined && meet(line, other)) {
      crossed = true;
      cost += CROSSED;
    }
  }
  const overDoor = board.request.doors?.some((door) => overlaps(box, door)) === true;
  if (overDoor) cost += OVER_A_DOOR;
  if (line !== undefined && card.body !== undefined) {
    const length = lengthOf(line) / board.scale;
    cost += length + Math.max(0, length - LONG) * PAST_LONG;
    for (const r of board.reserved) {
      if (r !== card.body && r !== card.mark && crosses(line, r)) cost += 40;
    }
    const side = card.body.left + card.body.right - width;
    if (Math.abs(side) > 2 * ON_A_SIDE && side * (box.left + box.right - width) < 0) {
      cost += OTHER_SIDE;
    }
    const low = box.top + box.bottom > 2 * card.body.bottom;
    if (card.decision === true && !low) cost += HIGH_REQUEST;
    if (card.decision === true && nearer(board.request, card.body, box)) cost += NEAR_ANOTHER;
  }
  return { box, line, cost: cost + poor, poor, hides, overDoor, over, crossed };
}

// Squares, not roots: this is asked of every place looked at.
const squared = (a: Rect, b: Rect): number => {
  const x = Math.max(a.left - b.right, b.left - a.right, 0);
  const y = Math.max(a.top - b.bottom, b.top - a.bottom, 0);
  return x * x + y * y;
};

/** Whether a request's card stands further from its robot than it should for long. */
export const isAway = (body: Rect, box: Rect): boolean => distance(body, box) > CLOSE_BY;

/** Whether `box` is nearer to another of `people` than to the person whose `body` it is. */
export function nearerAnother(box: Rect, body: Rect, people: readonly Rect[]): boolean {
  const own = squared(box, body);
  return people.some((other) => other !== body && squared(box, other) < own);
}

/** The ring on the ground around somebody's feet: a little wider than they are, and lower. */
function ringOf({ left, right, bottom }: Rect): Rect {
  const reach = (right - left) / 5;
  return {
    left: left - reach,
    top: bottom - 3 * reach,
    right: right + reach,
    bottom: bottom + reach,
  };
}

const nearer = ({ people }: LayoutRequest, body: Rect, box: Rect): boolean =>
  people !== undefined && nearerAnother(box, body, people);

/** Whether a card there reads as somebody else's. */
function crowding({ request, rings }: Board, card: LayoutCard, box: Rect): boolean {
  const { body, decision, pinned } = card;
  if (body === undefined || pinned === true) return false;
  if (rings.some(({ body: other, ring }) => other !== body && overlaps(box, ring))) return true;
  return decision !== true && nearer(request, body, box);
}

function runsOver({ request, rings }: Board, card: LayoutCard, line: Segment | undefined): boolean {
  const { body, hand, pinned } = card;
  if (line === undefined || pinned === true) return false;
  return (
    rings.some(({ body: other }) => other !== body && crosses(line, other)) ||
    request.hands?.some((other) => other !== hand && crosses(line, other)) === true
  );
}

/**
 * The cards which, where they are, read wrong because of those who stand: beside somebody else, a
 * line over them, or lines that cross. Whoever walks counts against nobody: they are passing.
 */
export function misread(request: LayoutRequest): Set<string> {
  const walking = new Set(request.walking);
  const people = request.people?.filter((body) => !walking.has(body)) ?? [];
  const board = emptyBoard({ ...request, people }, []);
  const found = new Set<string>();
  const lines: { readonly id: string; readonly line: Segment; readonly passes: boolean }[] = [];
  for (const card of request.cards) {
    const last = request.previous?.get(card.id);
    if (last === undefined || card.pinned === true) continue;
    const box = boxAt(card, last);
    const line = lineBetween(card.body, box);
    if (crowding(board, card, box) || runsOver(board, card, line)) found.add(card.id);
    if (line === undefined) continue;
    const passes = card.body !== undefined && walking.has(card.body);
    for (const other of lines) {
      if (!meet(line, other.line)) continue;
      // A crossing counts against a card only where the other line stays.
      if (!other.passes) found.add(card.id);
      if (!passes) found.add(other.id);
    }
    lines.push({ id: card.id, line, passes });
  }
  return found;
}

const lengthOf = (line: Segment): number => Math.hypot(line.x2 - line.x1, line.y2 - line.y1);

/** Beside the person: the places that need no line, a request's below them first. */
function beside(card: LayoutCard, body: Rect): Point[] {
  const { width, height } = card;
  const gap = BESIDE - 6;
  const centre = (body.left + body.right) / 2 - width / 2;
  const middle = (body.top + body.bottom) / 2 - height / 2;
  const above = { left: centre, top: body.top - gap - height };
  const marked = (card.mark?.bottom ?? body.bottom) + CLEARANCE;
  const below = { left: centre, top: Math.max(body.bottom + gap, marked) };
  const left = { left: body.left - gap - width, top: middle };
  const right = { left: body.right + gap, top: middle };
  const corners = [
    { left: right.left, top: body.top - height },
    { left: left.left, top: body.top - height },
    { left: right.left, top: body.bottom - 20 },
    { left: left.left, top: body.bottom - 20 },
  ];
  return card.decision
    ? [below, ...corners.slice(2), left, right, above, ...corners.slice(0, 2)]
    : [above, right, left, ...corners, below];
}

/** Down both edges of the view. */
function margins({ viewport }: LayoutRequest, card: LayoutCard): Point[] {
  const out: Point[] = [];
  for (const left of [MARGIN, viewport.width - MARGIN - card.width]) {
    for (let top = EDGE; top + card.height <= viewport.height - EDGE; top += 6) {
      out.push({ left, top });
    }
  }
  return out;
}

/** Anywhere at all, before anybody is left to the row. */
function everywhere({ viewport }: LayoutRequest, card: LayoutCard): Point[] {
  const out: Point[] = [];
  for (let left = MARGIN; left + card.width <= viewport.width - EDGE; left += 24) {
    for (let top = EDGE; top + card.height <= viewport.height - EDGE; top += 12) {
      out.push({ left, top });
    }
  }
  return out;
}

function cheapest(
  board: Board,
  card: LayoutCard,
  places: readonly Point[],
  clear = false,
): Candidate | undefined {
  let best: Candidate | undefined;
  for (const [order, at] of places.entries()) {
    const found = candidate(board, card, at, clear);
    // Among equals the first of the list wins.
    if (found !== undefined && (best === undefined || found.cost < best.cost - 0.5)) best = found;
    if (order < 8 && best !== undefined && best.line === undefined && best.cost === 0) break;
  }
  return best;
}

interface Near {
  readonly at: Point;
  readonly away: number;
}

/** Everywhere near a person, the nearest first. Kept, since one layout may ask many times. */
const nearest = new WeakMap<LayoutCard, readonly Near[]>();

function placesNear({ request, scale }: Board, card: LayoutCard, body: Rect): readonly Near[] {
  const known = nearest.get(card);
  if (known !== undefined) return known;
  const { width, height } = request.viewport;
  const reach = LONG * scale;
  const centre = (body.left + body.right) / 2;
  const middle = (body.top + body.bottom) / 2;
  const lefts = [MARGIN, width - MARGIN - card.width];
  for (let left = centre - reach - card.width; left <= centre + reach; left += 24 * scale) {
    lefts.push(left);
  }
  const places: Near[] = [];
  for (const left of lefts) {
    if (left < EDGE || left + card.width > width - EDGE) continue;
    for (let top = middle - reach - card.height; top <= middle + reach; top += 12 * scale) {
      if (top < EDGE || top + card.height > height - EDGE) continue;
      const away = distance(body, boxAt(card, { left, top }));
      if (away <= reach) places.push({ at: { left, top }, away });
    }
  }
  places.sort((a, b) => a.away - b.away);
  nearest.set(card, places);
  return places;
}

/** The best place within `reach` of the person, nearest places looked at first. */
function nearby(
  board: Board,
  card: LayoutCard,
  body: Rect,
  clear = false,
  reach = LONG * board.scale,
): Candidate | undefined {
  let best: Candidate | undefined;
  for (const { at, away } of placesNear(board, card, body)) {
    if (away > reach) break;
    // Nothing further out can cost less than its line is long; and where the best so far is a poor
    // place, the search before this one found nothing further out that is not.
    if (best !== undefined && away / board.scale + (best.poor > 0 ? OVER_A_WAY : 0) >= best.cost)
      break;
    const found = candidate(board, card, at, clear);
    if (found !== undefined && (best === undefined || found.cost < best.cost - 0.5)) best = found;
  }
  return best;
}

const short = (board: Board, found: Candidate | undefined): found is Candidate =>
  found !== undefined && (found.line === undefined || lengthOf(found.line) <= LONG * board.scale);

/**
 * Beside the person; else in a margin while its line stays short, since a card out there covers
 * none of the city; else near them; else in a margin all the same, or anywhere. A request looks
 * close to its robot before any margin. A poor place, beside somebody else or over the path of a
 * walk, is left for any of the good ones that is not, and then for a margin that costs less.
 */
function placeOn(board: Board, card: LayoutCard): Candidate | undefined {
  const { body } = card;
  const next = body === undefined ? undefined : cheapest(board, card, beside(card, body));
  if (next?.poor === 0) return next;
  const near = body !== undefined && board.close;
  const by = near && card.decision === true ? nearby(board, card, body, true, CLOSE_BY) : undefined;
  if (by !== undefined) return by;
  const edge = cheapest(board, card, margins(board.request, card));
  if (short(board, edge) && edge.poor === 0) {
    // One that has arrived is moving anyway, so it takes a place by its robot that costs less.
    if (card.settle !== true || !near || edge.line === undefined) return edge;
    const close = nearby(board, card, body, true, lengthOf(edge.line));
    return close !== undefined && close.cost < edge.cost ? close : edge;
  }
  if (near) {
    const clear = nearby(board, card, body, true);
    if (short(board, clear)) return clear;
  }
  // A poor place beside them gives way to a cheaper one a little further off.
  const around = near ? nearby(board, card, body) : undefined;
  const poor =
    next === undefined
      ? ((short(board, edge) ? edge : undefined) ?? around)
      : around !== undefined && around.cost < next.cost
        ? around
        : next;
  // Where somebody would be left out otherwise, the margins are for those who have nothing else.
  if (poor !== undefined && edge !== undefined && !board.anywhere) {
    return edge.cost < poor.cost ? edge : poor;
  }
  return poor ?? edge ?? cheapest(board, card, everywhere(board.request, card));
}

/** A search keeping clear of whoever walks, and up to them only where that finds no place. */
function clearOfWalkers(
  board: Board,
  card: LayoutCard,
  search: (on: Board) => Candidate | undefined,
): Candidate | undefined {
  const apart = card.pinned === true ? [] : (board.request.walking ?? []);
  return (apart.length > 0 ? search({ ...board, apart }) : undefined) ?? search(board);
}

const place = (board: Board, card: LayoutCard): Candidate | undefined =>
  clearOfWalkers(board, card, (on) =>
    work.places < on.until
      ? placeOn(on, card)
      : cheapest(on, card, card.body ? beside(card, card.body) : margins(on.request, card)),
  );

/** The places a card of another size than before can have on the edges it had. */
function regrown(card: LayoutCard, { left, top, width, height }: Before): Point[] {
  if (width === undefined || height === undefined) return [];
  const right = left + width - card.width;
  const low = top + height - card.height;
  return [
    { left: right, top },
    { left, top: low },
    { left: right, top: low },
  ].filter((at) => at.left !== left || at.top !== top);
}

/** The lines that others who stand have now, whose cards have yet to be placed. */
function linesToCome({ request, placed }: Board, card: LayoutCard): Segment[] {
  const walking = new Set(request.walking);
  return request.cards.flatMap((other) => {
    const last = request.previous?.get(other.id);
    if (last === undefined || other.id === card.id) return [];
    if (other.body !== undefined && walking.has(other.body)) return [];
    if (placed.some((at) => at.id === other.id)) return [];
    return lineBetween(other.body, boxAt(other, last)) ?? [];
  });
}

/** The place it had, while nothing lies there and its line is still short enough. */
function kept(onto: Board, card: LayoutCard): Candidate | undefined {
  const last = onto.request.previous?.get(card.id);
  if (last === undefined) return undefined;
  // One offered a move sees the lines of those yet to choose: of two that cross, the first would
  // otherwise find nothing wrong, and where the other cannot move they would stay crossed.
  const board = card.arrival === true ? { ...onto, present: linesToCome(onto, card) } : onto;
  const corner = candidate(board, card, last);
  // It grows the other way where it must, and not up to somebody else unless the viewer holds it.
  const stuck = corner === undefined || (corner.poor > 0 && card.held !== true);
  const found =
    (stuck ? cheapest(board, card, regrown(card, last), card.held !== true) : undefined) ?? corner;
  if (found === undefined) return undefined;
  const { body } = card;
  if (card.back === true && body !== undefined && isAway(body, found.box)) {
    const home = clearOfWalkers(
      board,
      card,
      (on) =>
        cheapest(on, card, beside(card, body), true) ?? nearby(on, card, body, true, CLOSE_BY),
    );
    if (home !== undefined) return home;
  }
  const { width, height } = { ...card, ...last };
  const same = found === corner && width === card.width && height === card.height;
  if (found.overDoor && same && card.held !== true && body !== undefined) {
    // Off the door again as soon as there is a place right beside them, but not for longer words.
    const free = clearOfWalkers(board, card, (on) => {
      const off = cheapest(on, card, beside(card, body), true);
      return off !== undefined && !off.overDoor && off.cost < found.cost ? off : undefined;
    });
    if (free !== undefined) return free;
  }
  const length = found.line === undefined ? 0 : lengthOf(found.line) / board.scale;
  if (length > KEEP_WITHIN && card.held !== true) return undefined;
  const wrong = found.poor > 0 || found.crossed || (card.settle === true && length > LONG);
  // One over the path of a walk goes at once, and not when the walker has come up to it.
  const may = card.settle === true || card.arrival === true || (found.hides && card.held !== true);
  if (!wrong || !may) return found;
  const better = place(board, card);
  if (better === undefined || better.cost >= found.cost - WORTH_MOVING) return found;
  // For what others have done, it moves only to where less is wrong, and never to a crossed line:
  // it does not wander from one poor place to the next.
  const less = better.poor === 0 || better.poor < found.poor;
  return card.settle === true || found.hides || (less && !better.crossed) ? better : found;
}

function put(board: Board, card: LayoutCard, found: Candidate): void {
  const { left, top } = found.box;
  const { id, width, height } = card;
  board.placed.push({
    id,
    left,
    top,
    width,
    height,
    ...(found.line === undefined ? {} : { line: found.line }),
  });
}

/**
 * What an arrangement is judged by, the first thing that differs deciding: how many requests are left
 * out, and which, the longest waiting before all the others together; how many others are left out, and
 * how many of those had a good place; then what everybody's place costs.
 */
type Price = readonly [
  requests: number,
  waited: bigint,
  others: number,
  settled: number,
  cost: number,
];

function less(a: Price, b: Price): boolean {
  const at = a.findIndex((value, index) => value !== b[index]);
  return at >= 0 && (a[at] as number | bigint) < (b[at] as number | bigint);
}

/** A layout, whose card stands where the viewer holds it, and who had to leave their place. */
interface Run extends LayoutResult {
  readonly scale: number;
  readonly inHand: ReadonlySet<string>;
  readonly put_out: readonly string[];
  /** What everybody's place costs. */
  readonly costs: ReadonlyMap<string, number>;
  readonly price: Price;
}

interface Choices {
  /** Those with a good place hold it before the rest choose. */
  readonly keep: boolean;
  readonly close?: boolean;
  /** Where they were is not looked at, except for a card that is held there. */
  readonly anywhere?: boolean;
  /** Chooses before all the others of its kind, also those that would hold their place. */
  readonly first?: string | undefined;
  /** Who could stay where they were, and what that cost: moving them gains nothing. */
  readonly stood?: ReadonlyMap<string, number>;
  /** Those who give up their place and choose with the rest. */
  readonly loose?: ReadonlySet<string> | undefined;
}

/**
 * One run over the cards. It stops unfinished once it is no better than `limit`, since a price only
 * grows.
 */
function run(
  request: LayoutRequest,
  reserved: readonly Rect[],
  choices: Choices,
  limit?: Price,
): Run {
  const { keep, first, loose, stood } = choices;
  const board = emptyBoard(request, reserved, choices);
  const placedBefore = request.cards.some((c) => c.pinned !== true && request.previous?.has(c.id));
  const overflow = new Set<string>();
  const stays = new Set<LayoutCard>();
  const put_out: string[] = [];
  const costs = new Map<string, number>();
  const requests = request.cards.filter((card) => card.decision === true);
  let cost = 0;
  const left = { requests: 0, waited: 0n, others: 0, settled: 0 };
  const price = (): Price => [left.requests, left.waited, left.others, left.settled, cost];
  const beaten = () => limit !== undefined && !less(price(), limit);
  const down = (card: LayoutCard, found: Candidate) => {
    put(board, card, found);
    if (inHand.has(card.id) || card.pinned === true) return;
    const last = request.previous?.get(card.id);
    const moved =
      last !== undefined && (last.left !== found.box.left || last.top !== found.box.top);
    // With places to hold, a line over somebody moves its own card once that is due. It is no
    // reason to arrange everybody anew.
    const worth = placedBefore ? found.cost - found.over : found.cost;
    costs.set(card.id, worth);
    cost += moved ? MOVED + Math.max(worth, stood?.get(card.id) ?? 0) : worth;
    // Whoever chose without a thought for where they were has moved all the same.
    if (board.anywhere) cost += wayFrom(board, card, found.box);
    if (found.line !== undefined && lengthOf(found.line) > KEEP_WITHIN * board.scale) {
      cost += STRANDED;
    }
  };
  const inHand = new Set<string>();
  const hold = (cards: readonly LayoutCard[]) => {
    for (const card of cards) {
      const found = loose?.has(card.id) ? undefined : kept(board, card);
      if (found === undefined) continue;
      if (card.held === true) inHand.add(card.id);
      down(card, found);
      stays.add(card);
    }
  };
  const choose = (card: LayoutCard) => {
    const found = (card.pinned ? kept(board, card) : undefined) ?? place(board, card);
    if (found === undefined) {
      overflow.add(card.id);
      if (card.decision === true) {
        left.requests += 1;
        left.waited += 1n << BigInt(requests.length - requests.indexOf(card));
      } else {
        left.others += 1;
        if (stood?.has(card.id) === true) left.settled += 1;
      }
    } else down(card, found);
  };
  hold(request.cards.filter((card) => card.held === true));
  for (const decision of [true, false]) {
    if (beaten()) break;
    const group = request.cards.filter(
      (card) => (card.decision === true) === decision && !stays.has(card),
    );
    const ahead = group.find((card) => card.id === first);
    if (ahead !== undefined) {
      choose(ahead);
      stays.add(ahead);
    }
    if (keep) {
      // One that may move chooses after those that stay, so that it moves nobody else.
      const moves = ({ settle, arrival, back }: LayoutCard) =>
        Number(settle === true || arrival === true || back === true);
      hold(group.filter((one) => !stays.has(one)).sort((a, b) => moves(a) - moves(b)));
    }
    const rest = group.filter((one) => !stays.has(one));
    // In a big crowd a run does not search for ever: after the counts and the one the viewer holds,
    // whoever had a card and lost their place is searched for before newcomers. Requests keep the
    // order of their age.
    if (!decision && big(request)) {
      const turn = ({ id, pinned, held }: LayoutCard) => {
        if (pinned === true) return 0;
        if (held === true) return 1;
        return request.previous?.has(id) === true ? 2 : 3;
      };
      rest.sort((a, b) => turn(a) - turn(b));
    }
    for (const card of rest) {
      if (beaten()) break;
      put_out.push(card.id);
      choose(card);
    }
  }
  return {
    placed: board.placed,
    overflow: request.cards.filter((card) => overflow.has(card.id)).map((card) => card.id),
    scale: board.scale,
    inHand,
    put_out,
    costs,
    price: price(),
  };
}

/** The cards that chose their place. One in the viewer's hand may have a line of any length. */
const chosen = ({ placed, inHand }: Run) => placed.filter((card) => !inHand.has(card.id));

/** How far the lines run past a long one, all together. */
const excess = (found: Run): number =>
  chosen(found).reduce(
    (sum, { line }) =>
      sum + (line === undefined ? 0 : Math.max(0, lengthOf(line) - LONG * found.scale)),
    0,
  );

/**
 * A layout that holds no places. In order of priority; then, while everybody has a card and a line
 * is long, the one with the longest is let choose first, since they have the fewest places near
 * them. The shortest of those is taken.
 */
function fresh(
  request: LayoutRequest,
  reserved: readonly Rect[],
  choices: Omit<Choices, "keep"> = {},
  limit?: Price,
  spent: () => boolean = () => false,
): Run {
  const first = run(request, reserved, { ...choices, keep: false }, limit);
  if (limit !== undefined && !less(first.price, limit)) return first;
  let { cards } = request;
  let best = first;
  let found = first;
  for (let turn = 1; turn < TURNS; turn += 1) {
    if (found.overflow.length > 0 || excess(best) === 0 || spent()) break;
    const worst = longest(found);
    cards = [
      ...cards.filter((card) => card.id === worst),
      ...cards.filter((card) => card.id !== worst),
    ];
    found = run({ ...request, cards }, reserved, { ...choices, keep: false });
    if (less(found.price, best.price)) best = found;
  }
  return best;
}

/** Whose line is the longest. */
function longest(found: Run): string | undefined {
  let worst: string | undefined;
  let length = 0;
  for (const { id, line } of chosen(found)) {
    if (line !== undefined && lengthOf(line) > length) {
      worst = id;
      length = lengthOf(line);
    }
  }
  return worst;
}

/** Who is left out, or had to go far. */
function troubled(found: Run): string[] {
  const far = chosen(found).filter(
    ({ id, line }) =>
      line !== undefined &&
      lengthOf(line) > (found.put_out.includes(id) ? LONG : KEEP_WITHIN) * found.scale,
  );
  return [...found.overflow, ...far.map(({ id }) => id)];
}

/** Whether somebody's card is further off than one is kept. */
const stranded = (found: Run): boolean =>
  chosen(found).some(
    ({ line }) => line !== undefined && lengthOf(line) > KEEP_WITHIN * found.scale,
  );

function settle(
  request: LayoutRequest,
  reserved: readonly Rect[],
  tries: number,
  loose?: ReadonlySet<string>,
): LayoutResult {
  // With nobody placed before, as on the page's first pass, there is nothing to hold.
  const held = request.cards.some((c) => c.pinned !== true && request.previous?.has(c.id));
  const until = big(request) ? work.places + tries : Number.POSITIVE_INFINITY;
  const spent = () => work.places >= until;
  let best = held
    ? run(request, reserved, { keep: true, loose })
    : fresh(request, reserved, {}, undefined, spent);
  // Whether whoever is where they were stays there, and what the viewer holds has a card still.
  const inHand = new Set(request.cards.filter((c) => c.held === true).map(({ id }) => id));
  const undisturbed = ({ placed }: Run) =>
    best.placed.every(({ id, left, top }) => {
      const now = placed.find((at) => at.id === id);
      const last = request.previous?.get(id);
      if (last?.left !== left || last.top !== top) return now !== undefined || !inHand.has(id);
      return now?.left === left && now.top === top;
    });
  const better = (found: Run) => {
    if (!less(found.price, best.price)) return;
    // In a big crowd somebody is left out either way. Places held are then given up for a better
    // deal for requests, or for two cards more, and not so that one card more has a place.
    const [requests, waited] = found.price;
    const asks = requests !== best.price[0] || waited !== best.price[1];
    const one = found.overflow.length > 0 && found.overflow.length > best.overflow.length - 2;
    if (big(request) && !asks && one && !undisturbed(found)) return;
    best = found;
  };
  // Who has kept a good place is not moved for a better one while somebody else looks for theirs.
  const { costs, put_out } = best;
  const stood = new Map([...costs].filter(([id]) => held && !put_out.includes(id)));
  const attempt = (choices: Choices, cards = request.cards) => {
    if (spent()) return;
    better(run({ ...request, cards }, reserved, { ...choices, stood }, best.price));
  };
  const badly = held ? troubled(best) : [];
  const first = best;
  // Somebody had to go, and found no good place. Who chooses first, or makes room for them, so
  // that the fewest move and nobody goes far?
  const inTurn = () => {
    if (badly.length === 0) return;
    const bodies = request.cards.flatMap(({ id, body }) =>
      badly.includes(id) && body ? [body] : [],
    );
    const inTheWay = first.placed.filter(
      (at) =>
        !first.put_out.includes(at.id) &&
        !first.inHand.has(at.id) &&
        bodies.some((body) => distance(body, boxAt(at, at)) <= LONG * first.scale),
    );
    for (const id of badly) attempt({ keep: true, first: id });
    for (const { id } of inTheWay) attempt({ keep: true, loose: new Set([id]) });
  };
  // Everybody chooses anew.
  const anew = () => {
    if (badly.length === 0 || troubled(best).length === 0 || spent()) return;
    better(fresh(request, reserved, { stood }, best.price, spent));
  };
  const tighter = () => {
    // The room kept from walkers may be why somebody is left out: one try does without it, and is
    // taken only where that gets more cards a place.
    const walked = (request.walking?.length ?? 0) > 0;
    const roomless = { ...request, walking: [] };
    // The margins pack tighter.
    if (best.overflow.length > 0 || stranded(best)) {
      attempt({ keep: false, close: false });
    }
    // Nor may the wish to stay near where they were be why somebody is left out.
    if (held && best.overflow.length > 0 && !spent()) {
      better(fresh(request, reserved, { stood, anywhere: true }, best.price, spent));
    }
    // The largest first packs tighter still. Requests and counts keep their turn.
    const size = ({ decision, pinned, width, height }: LayoutCard) =>
      decision === true || pinned === true ? Number.POSITIVE_INFINITY : width * height;
    const cards = [...request.cards].sort((a, b) =>
      size(a) < size(b) ? 1 : size(a) > size(b) ? -1 : 0,
    );
    for (const anywhere of [true, false]) {
      for (const close of [true, false]) {
        if (best.overflow.length === 0 || spent()) break;
        if (walked && close && anywhere) {
          const without = { ...roomless, cards };
          const found = run(without, reserved, { keep: false, close, anywhere, stood }, best.price);
          if (found.overflow.length < best.overflow.length) better(found);
        } else attempt({ keep: false, close, anywhere }, cards);
      }
    }
  };
  // A small crowd is tried one card at a time first, which moves the fewest. A big one may stop
  // before the end, so it starts with what seats the most.
  for (const turn of big(request) ? [tighter, anew, inTurn] : [inTurn, anew, tighter]) turn();
  // In the order of the request, whoever chose first.
  const of = <T>(all: readonly T[], id: (one: T) => string): T[] => {
    const found = new Map(all.map((one) => [id(one), one]));
    return request.cards.flatMap((card) => found.get(card.id) ?? []);
  };
  return { placed: of(best.placed, (at) => at.id), overflow: of(best.overflow, (id) => id) };
}

/** A free place for the row, low in the view, at an edge if it can be, and off a held card. */
function rowPlace(request: LayoutRequest, size: { width: number; height: number }): Rect {
  const { width, height } = request.viewport;
  const lefts = [width - MARGIN - size.width, MARGIN, (width - size.width) / 2];
  const at = (left: number, top: number): Rect => ({
    left: Math.round(left),
    top,
    right: Math.round(left) + size.width,
    bottom: top + size.height,
  });
  // Where each held card will be: `kept` finds the same place while the row is not on it.
  const board = emptyBoard(request, request.reserved);
  const held = request.cards.flatMap((card) => {
    const last = card.held === true ? request.previous?.get(card.id) : undefined;
    if (last === undefined) return [];
    const stays = candidate(board, card, last) ?? cheapest(board, card, regrown(card, last));
    if (stays === undefined) return [];
    put(board, card, stays);
    return [stays.box];
  });
  for (const taken of [[...request.reserved, ...held], request.reserved]) {
    for (let top = height - EDGE - size.height; top >= EDGE; top -= 8) {
      for (const left of lefts) {
        const rect = at(left, top);
        if (!taken.some((r) => overlaps(rect, r, CLEARANCE))) return rect;
      }
    }
  }
  return at(lefts[0] as number, height - EDGE - size.height);
}

export function layoutCards(request: LayoutRequest): LayoutResult {
  work.places = 0;
  const found = arrange(request);
  // The card the viewer holds may not be why a request has none.
  const unasked = ({ overflow }: LayoutResult) =>
    request.cards.filter((c) => c.decision === true && overflow.includes(c.id)).length;
  if (unasked(found) === 0 || !request.cards.some((c) => c.held === true)) return found;
  const cards = request.cards.map((card) => ({ ...card, held: false }));
  // In a big crowd this second look tries no other arrangements: a card in the hand would otherwise
  // make every look cost twice over. So that card chooses anew at once, after the older requests.
  const inHand = new Set(request.cards.filter((c) => c.held === true).map(({ id }) => id));
  const free = arrange({ ...request, cards }, 0, big(request) ? inHand : undefined);
  return unasked(free) < unasked(found) ? free : found;
}

/**
 * `tries`: how far a big crowd's look goes on looking for a better arrangement. `loose`: who gives up
 * their place.
 */
function arrange(request: LayoutRequest, tries = TRIED, loose?: ReadonlySet<string>): LayoutResult {
  if (request.row === undefined) return settle(request, request.reserved, tries, loose);
  // A big crowd all but always leaves somebody over, and the try without the row costs as much as
  // the look itself. So it looks once, with room kept for the row, and names the row if it is used.
  const once = big(request);
  if (request.listed !== true && !once) {
    const first = settle(request, request.reserved, tries);
    if (first.overflow.length === 0) return first;
  }
  const row = rowPlace(request, request.row);
  const found = settle(request, [...request.reserved, row], tries, loose);
  if (once && request.listed !== true) {
    if (found.overflow.length === 0) return found;
    // The room kept for the row holds a card or two, which may be all that are left out: with
    // everybody from where they were, or else with whoever has a card now staying there.
    if (found.overflow.length <= 2) {
      const all = settle(request, request.reserved, 0, loose);
      if (all.overflow.length === 0) return all;
      const now = new Map(found.placed.map((card) => [card.id, card]));
      const stay = { held: true, settle: false, arrival: false, back: false };
      const cards = request.cards.map((card) => (now.has(card.id) ? { ...card, ...stay } : card));
      const previous = new Map<string, Before>([...(request.previous ?? []), ...now]);
      const rest = settle({ ...request, cards, previous }, request.reserved, 0);
      if (rest.overflow.length === 0) return rest;
    }
  }
  return { ...found, row };
}
