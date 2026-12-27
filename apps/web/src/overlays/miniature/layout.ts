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
  /** Its person has arrived and stands still: a card far off may move to a better place. */
  readonly settle?: boolean | undefined;
  /** Somebody has just arrived beside this card: it may move. */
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
/** How far off the middle a person has to stand to be on a side. */
const ON_A_SIDE = 40;
/** How many orders a fresh layout tries while a line stays long. */
const TURNS = 5;
/** A settled card moves only for a place that much better. */
const WORTH_MOVING = 40;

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

export const crosses = (line: Segment, r: Rect): boolean => inside(line, r) !== undefined;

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
  /** Nearer to somebody else than to its own person. */
  readonly crowds: boolean;
}

/** The cards already down, and what the rest must keep clear of. */
interface Board {
  readonly request: LayoutRequest;
  /** Cards are sought near their people; otherwise in the margins, which pack tighter. */
  readonly close: boolean;
  readonly reserved: readonly Rect[];
  readonly placed: PlacedCard[];
}

/** The card at `at`, or nothing when that place will not do; `clear`: nor beside somebody else. */
function candidate(
  board: Board,
  card: LayoutCard,
  at: Point,
  clear = false,
): Candidate | undefined {
  const { width, height } = board.request.viewport;
  const box = boxAt(card, { left: Math.round(at.left), top: Math.round(at.top) });
  if (box.left < EDGE || box.top < EDGE) return undefined;
  if (box.right > width - EDGE || box.bottom > height - EDGE) return undefined;
  const crowds = crowding(board.request, card, box);
  if (clear && crowds) return undefined;
  if (board.reserved.some((r) => overlaps(box, r, CLEARANCE))) return undefined;
  const line = lineBetween(card.body, box);
  let cost = 0;
  for (const other of board.placed) {
    const rect = boxAt(other, other);
    if (overlaps(box, rect, GAP)) return undefined;
    // A line never runs through another card's words.
    if (line !== undefined && crosses(line, rect)) return undefined;
    if (other.line !== undefined && crosses(other.line, box)) return undefined;
    if (line !== undefined && other.line !== undefined && meet(line, other.line)) cost += 160;
  }
  if (line !== undefined && card.body !== undefined) {
    const length = lengthOf(line);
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
  }
  return { box, line, cost: crowds ? cost + BESIDE_ANOTHER : cost, crowds };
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

function crowding({ people }: LayoutRequest, { body, pinned }: LayoutCard, box: Rect): boolean {
  if (body === undefined || pinned === true || people === undefined) return false;
  return nearerAnother(box, body, people);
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

/** The best place within `reach` of the person, nearest places looked at first. */
function nearby(
  board: Board,
  card: LayoutCard,
  body: Rect,
  clear = false,
  reach = LONG,
): Candidate | undefined {
  const { width, height } = board.request.viewport;
  const centre = (body.left + body.right) / 2;
  const middle = (body.top + body.bottom) / 2;
  const lefts = [MARGIN, width - MARGIN - card.width];
  for (let left = centre - LONG - card.width; left <= centre + LONG; left += 24) lefts.push(left);
  const places: { at: Point; away: number }[] = [];
  for (const left of lefts) {
    if (left < EDGE || left + card.width > width - EDGE) continue;
    for (let top = middle - LONG - card.height; top <= middle + LONG; top += 12) {
      if (top < EDGE || top + card.height > height - EDGE) continue;
      const away = distance(body, boxAt(card, { left, top }));
      if (away <= reach) places.push({ at: { left, top }, away });
    }
  }
  places.sort((a, b) => a.away - b.away);
  let best: Candidate | undefined;
  for (const { at, away } of places) {
    // Nothing further out can cost less than its line is long; and where the best so far is beside
    // somebody else, the search before this one found nothing further out that is not.
    if (best !== undefined && away + (best.crowds ? BESIDE_ANOTHER : 0) >= best.cost) break;
    const found = candidate(board, card, at, clear);
    if (found !== undefined && (best === undefined || found.cost < best.cost - 0.5)) best = found;
  }
  return best;
}

const short = (found: Candidate | undefined): found is Candidate =>
  found !== undefined && (found.line === undefined || lengthOf(found.line) <= LONG);

/**
 * Beside the person; else in a margin while its line stays short, since a card out there covers
 * none of the city; else near them; else in a margin all the same, or anywhere. A request looks
 * close to its robot before any margin. A place beside somebody else is left for any of the good
 * ones that is not.
 */
function place(board: Board, card: LayoutCard): Candidate | undefined {
  const { body } = card;
  const next = body === undefined ? undefined : cheapest(board, card, beside(card, body));
  if (next !== undefined && !next.crowds) return next;
  const near = body !== undefined && board.close;
  const by = near && card.decision === true ? nearby(board, card, body, true, CLOSE_BY) : undefined;
  if (by !== undefined) return by;
  const edge = cheapest(board, card, margins(board.request, card));
  if (short(edge) && !edge.crowds) return edge;
  if (near && (next !== undefined || short(edge))) {
    const clear = nearby(board, card, body, true);
    if (short(clear)) return clear;
  }
  return (
    next ??
    (short(edge) ? edge : undefined) ??
    (near ? nearby(board, card, body) : undefined) ??
    edge ??
    cheapest(board, card, everywhere(board.request, card))
  );
}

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

/** The place it had, while nothing lies there and its line is still short enough. */
function kept(board: Board, card: LayoutCard): Candidate | undefined {
  const last = board.request.previous?.get(card.id);
  if (last === undefined) return undefined;
  const corner = candidate(board, card, last);
  // It grows the other way where it must, and not up to somebody else unless the viewer holds it.
  const stuck = corner === undefined || (corner.crowds && card.held !== true);
  const found =
    (stuck ? cheapest(board, card, regrown(card, last), card.held !== true) : undefined) ?? corner;
  if (found === undefined) return undefined;
  const { body } = card;
  if (card.back === true && body !== undefined && isAway(body, found.box)) {
    const home =
      cheapest(board, card, beside(card, body), true) ?? nearby(board, card, body, true, CLOSE_BY);
    if (home !== undefined) return home;
  }
  const length = found.line === undefined ? 0 : lengthOf(found.line);
  if (length > KEEP_WITHIN && card.held !== true) return undefined;
  const wrong = found.crowds || (card.settle === true && length > LONG);
  if (!wrong || (card.settle !== true && card.arrival !== true)) return found;
  const better = place(board, card);
  return better !== undefined && better.cost < found.cost - WORTH_MOVING ? better : found;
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

/** A layout, and whose card stands where the viewer holds it. */
interface Run extends LayoutResult {
  readonly inHand: ReadonlySet<string>;
}

/** One run over the cards; `keep` lets those with a good place hold it before the rest choose. */
function run(request: LayoutRequest, reserved: readonly Rect[], keep: boolean, close = true): Run {
  const board: Board = { request, reserved, placed: [], close };
  const overflow = new Set<string>();
  const stays = new Set<LayoutCard>();
  const hold = (cards: readonly LayoutCard[]) => {
    for (const card of cards) {
      const found = kept(board, card);
      if (found === undefined) continue;
      put(board, card, found);
      stays.add(card);
    }
  };
  hold(request.cards.filter((card) => card.held === true));
  const inHand = new Set([...stays].map((card) => card.id));
  for (const decision of [true, false]) {
    const group = request.cards.filter(
      (card) => (card.decision === true) === decision && !stays.has(card),
    );
    if (keep) {
      // One that may move chooses after those that stay, so that it moves nobody else.
      const moves = ({ settle, arrival, back }: LayoutCard) =>
        Number(settle === true || arrival === true || back === true);
      hold([...group].sort((a, b) => moves(a) - moves(b)));
    }
    for (const card of group.filter((one) => !stays.has(one))) {
      const found = (card.pinned ? kept(board, card) : undefined) ?? place(board, card);
      if (found === undefined) overflow.add(card.id);
      else put(board, card, found);
    }
  }
  const order = new Map(request.cards.map((card, index) => [card.id, index]));
  return {
    placed: board.placed.sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0)),
    overflow: request.cards.filter((card) => overflow.has(card.id)).map((card) => card.id),
    inHand,
  };
}

/** The cards that chose their place. One in the viewer's hand may have a line of any length. */
const chosen = ({ placed, inHand }: Run) => placed.filter((card) => !inHand.has(card.id));

/** How far the lines run past a long one, all together. */
const excess = (found: Run): number =>
  chosen(found).reduce(
    (sum, { line }) => sum + (line === undefined ? 0 : Math.max(0, lengthOf(line) - LONG)),
    0,
  );

/**
 * A layout that holds no places. In order of priority; then, while everybody has a card and a line
 * is long, the one with the longest is let choose first, since they have the fewest places near
 * them. The shortest of those is taken.
 */
function fresh(request: LayoutRequest, reserved: readonly Rect[]): Run {
  const first = run(request, reserved, false);
  let { cards } = request;
  let best = first;
  let found = first;
  for (let turn = 1; turn < TURNS; turn += 1) {
    if (found.overflow.length > 0 || excess(best) === 0) break;
    const worst = longest(found);
    cards = [
      ...cards.filter((card) => card.id === worst),
      ...cards.filter((card) => card.id !== worst),
    ];
    found = run({ ...request, cards }, reserved, false);
    if (found.overflow.length === 0 && excess(found) < excess(best)) best = found;
  }
  if (best === first) return best;
  const order = new Map(request.cards.map((card, index) => [card.id, index]));
  return {
    ...best,
    placed: [...best.placed].sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0)),
  };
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

/** Whether somebody's card is further off than one is kept. */
const stranded = (found: Run): boolean =>
  chosen(found).some(({ line }) => line !== undefined && lengthOf(line) > KEEP_WITHIN);

function settle(request: LayoutRequest, reserved: readonly Rect[]): LayoutResult {
  // Neither holding places nor keeping cards close may be why somebody is left out.
  // With nobody placed before, as on the page's first pass, there is nothing to hold.
  const held = request.cards.some((c) => c.pinned !== true && request.previous?.has(c.id));
  const tries = [
    ...(held ? [() => run(request, reserved, true)] : []),
    () => fresh(request, reserved),
    () => run(request, reserved, false, false),
  ];
  let best: Run | undefined;
  for (const attempt of tries) {
    const found = attempt();
    const fewer = best === undefined ? 1 : best.overflow.length - found.overflow.length;
    if (best === undefined || fewer > 0 || (fewer === 0 && stranded(best) && !stranded(found))) {
      best = found;
    }
    // Held places may strand somebody where choosing again together would not.
    if (best.overflow.length === 0 && !stranded(best)) break;
  }
  const { placed, overflow } = best as Run;
  return { placed, overflow };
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
  const board: Board = { request, reserved: request.reserved, placed: [], close: true };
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
  const found = arrange(request);
  // The card the viewer holds may not be why a request has none.
  const unasked = ({ overflow }: LayoutResult) =>
    request.cards.filter((c) => c.decision === true && overflow.includes(c.id)).length;
  if (unasked(found) === 0 || !request.cards.some((c) => c.held === true)) return found;
  const cards = request.cards.map((card) => ({ ...card, held: false }));
  const free = arrange({ ...request, cards });
  return unasked(free) < unasked(found) ? free : found;
}

function arrange(request: LayoutRequest): LayoutResult {
  if (request.row === undefined) return settle(request, request.reserved);
  if (request.listed !== true) {
    const first = settle(request, request.reserved);
    if (first.overflow.length === 0) return first;
  }
  const row = rowPlace(request, request.row);
  return { ...settle(request, [...request.reserved, row]), row };
}
