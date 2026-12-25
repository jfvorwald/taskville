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
}

export interface LayoutRequest {
  readonly viewport: { readonly width: number; readonly height: number };
  /** Chrome, signs, landmark tops, and every person's body and raised hand. */
  readonly reserved: readonly Rect[];
  /** Best first: requests by age, the selected person, work, trouble, idle. */
  readonly cards: readonly LayoutCard[];
  /** Where each card was last. A card stays there while the place is still good. */
  readonly previous?: ReadonlyMap<string, { readonly left: number; readonly top: number }>;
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

/** The line from a person to a card, clipped at both edges. None for a card beside them. */
function lineBetween(body: Rect | undefined, box: Rect): Segment | undefined {
  if (body === undefined || distance(body, box) <= BESIDE) return undefined;
  const x1 = (body.left + body.right) / 2;
  const y1 = body.top + (body.bottom - body.top) * 0.55;
  const x2 = clamp(x1, box.left, box.right);
  const y2 = clamp(y1, box.top, box.bottom);
  const within = inside({ x1, y1, x2, y2 }, body);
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
}

/** The cards already down, and what the rest must keep clear of. */
interface Board {
  readonly request: LayoutRequest;
  readonly reserved: readonly Rect[];
  readonly placed: PlacedCard[];
}

/** The card at `at`, or nothing when that place will not do. */
function candidate(board: Board, card: LayoutCard, at: Point): Candidate | undefined {
  const { width, height } = board.request.viewport;
  const box = boxAt(card, { left: Math.round(at.left), top: Math.round(at.top) });
  if (box.left < EDGE || box.top < EDGE) return undefined;
  if (box.right > width - EDGE || box.bottom > height - EDGE) return undefined;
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
  if (line !== undefined) {
    cost += Math.hypot(line.x2 - line.x1, line.y2 - line.y1);
    for (const r of board.reserved) if (r !== card.body && crosses(line, r)) cost += 40;
  }
  return { box, line, cost };
}

/** Beside the person: the places that need no line, a request's below them first. */
function beside(card: LayoutCard, body: Rect): Point[] {
  const { width, height } = card;
  const gap = BESIDE - 6;
  const centre = (body.left + body.right) / 2 - width / 2;
  const middle = (body.top + body.bottom) / 2 - height / 2;
  const above = { left: centre, top: body.top - gap - height };
  const below = { left: centre, top: body.bottom + gap };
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

function cheapest(board: Board, card: LayoutCard, places: readonly Point[]): Candidate | undefined {
  let best: Candidate | undefined;
  for (const [order, at] of places.entries()) {
    const found = candidate(board, card, at);
    // Among equals the first of the list wins.
    if (found !== undefined && (best === undefined || found.cost < best.cost - 0.5)) best = found;
    if (order < 8 && best !== undefined && best.line === undefined && best.cost === 0) break;
  }
  return best;
}

function place(board: Board, card: LayoutCard): Candidate | undefined {
  const near = card.body === undefined ? undefined : cheapest(board, card, beside(card, card.body));
  return (
    near ??
    cheapest(board, card, margins(board.request, card)) ??
    cheapest(board, card, everywhere(board.request, card))
  );
}

/** The place it had, while nothing lies there and its line is still short enough. */
function kept(board: Board, card: LayoutCard): Candidate | undefined {
  const last = board.request.previous?.get(card.id);
  if (last === undefined) return undefined;
  const found = candidate(board, card, last);
  if (found?.line === undefined) return found;
  const length = Math.hypot(found.line.x2 - found.line.x1, found.line.y2 - found.line.y1);
  return length <= KEEP_WITHIN ? found : undefined;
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

/** One run over the cards; `keep` lets those with a good place hold it before the rest choose. */
function run(request: LayoutRequest, reserved: readonly Rect[], keep: boolean): LayoutResult {
  const board: Board = { request, reserved, placed: [] };
  const overflow = new Set<string>();
  for (const decision of [true, false]) {
    let waiting = request.cards.filter((card) => (card.decision === true) === decision);
    if (keep) {
      waiting = waiting.filter((card) => {
        const found = kept(board, card);
        if (found !== undefined) put(board, card, found);
        return found === undefined;
      });
    }
    for (const card of waiting) {
      const found = place(board, card);
      if (found === undefined) overflow.add(card.id);
      else put(board, card, found);
    }
  }
  const order = new Map(request.cards.map((card, index) => [card.id, index]));
  return {
    placed: board.placed.sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0)),
    overflow: request.cards.filter((card) => overflow.has(card.id)).map((card) => card.id),
  };
}

function settle(request: LayoutRequest, reserved: readonly Rect[]): LayoutResult {
  if (request.previous === undefined) return run(request, reserved, false);
  const held = run(request, reserved, true);
  if (held.overflow.length === 0) return held;
  // Holding places must not be why somebody is left out.
  const fresh = run(request, reserved, false);
  return fresh.overflow.length < held.overflow.length ? fresh : held;
}

/** A free place for the row, low in the view, at an edge if it can be. */
function rowPlace(request: LayoutRequest, size: { width: number; height: number }): Rect {
  const { width, height } = request.viewport;
  const lefts = [width - MARGIN - size.width, MARGIN, (width - size.width) / 2];
  const at = (left: number, top: number): Rect => ({
    left: Math.round(left),
    top,
    right: Math.round(left) + size.width,
    bottom: top + size.height,
  });
  for (let top = height - EDGE - size.height; top >= EDGE; top -= 8) {
    for (const left of lefts) {
      const rect = at(left, top);
      if (!request.reserved.some((r) => overlaps(rect, r, CLEARANCE))) return rect;
    }
  }
  return at(lefts[0] as number, height - EDGE - size.height);
}

export function layoutCards(request: LayoutRequest): LayoutResult {
  if (request.row === undefined) return settle(request, request.reserved);
  if (request.listed !== true) {
    const first = settle(request, request.reserved);
    if (first.overflow.length === 0) return first;
  }
  const row = rowPlace(request, request.row);
  return { ...settle(request, [...request.reserved, row]), row };
}
