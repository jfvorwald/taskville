import {
  type AreaId,
  CITY_CAMERA,
  type CityLayout,
  fitZoom,
  projectToScreen,
} from "../layout/index.ts";

// Room on screen, in the default desktop view: a session is 36 by 70 px and a raised hand takes
// 16 px above its right shoulder (living miniature design). Ground distance alone does not keep
// two robots apart there.

const DESKTOP = { width: 1440, height: 900 };
const HALF_WIDTH = 18;
const HEIGHT = 70;
const HAND = 16;

interface Point {
  readonly x: number;
  readonly z: number;
}

type Box = readonly [left: number, top: number, right: number, bottom: number];

const BODY: Box = [-HALF_WIDTH, -HEIGHT, HALF_WIDTH, 0];
const RAISED: Box = [HALF_WIDTH, -HEIGHT - HAND / 2, HALF_WIDTH + HAND, -HEIGHT + HAND / 2];

// As drawn, head, body and boots (M11.24). Of one that asks, its head with the raised hand, its
// legs and the ring under it have to be seen; the ring lies on the ground and hides nobody.
const HEAD: Box = [-20, -80, 40, -30];
const RING: Box = [-36, -21, 36, 21];
const ASKER: readonly Box[] = [HEAD, [-20, -30, 20, 6], RING];
const WORKER: Box = [-20, -78, 20, 8];
const BODY_ROOM_M = 0.8;
const HAND_OUT: Box = [20, -80, 40, -40];
// Two who ask may not share a pixel, so both are taken at the measured outline of one with its
// hand up, which reaches a little past the boxes above.
const OUTLINE: readonly Box[] = [
  [-22, -82, 22, 8],
  [22, -73, 44, -36],
];
const ABOVE_AND_UNDER: readonly Box[] = [
  [-22, -82, 44, -30],
  [-22, -30, 22, 6],
];

// M11.29: a helper as drawn at its own scale, its tools included, and of one that asks its head
// and its raised hand, each as measured. Tighter than the boxes above: a helper steps aside only
// where it would really cover one of the two.
export const HELPER: readonly Box[] = [
  [-12, -62, 13, -50],
  [-20, -50, 28, -36],
  [-27, -36, 28, -2],
  [-11, -2, 11, 7],
];
export const HAND_UP: Box = [20, -73, 44, -44];
const FACE: readonly Box[] = [[-22, -80, 20, -30], HAND_UP];
const WHOLE: readonly Box[] = [...FACE, [-22, -30, 22, 6]];
// How much farther from the viewer a helper may stand and still reach in front, tools first.
const REACH_PX = 8;
// Behind a robot, a helper nearer than this on screen, across and up, hardly shows.
const HIDDEN_PX = [28, 55] as const;

/** How much of an asker somebody hides: whether its head or raised hand, and how many px. */
export interface Hidden {
  readonly head: boolean;
  readonly area: number;
}

/**
 * Says whether a robot with its hand raised at `at` and one standing at `other` (with its own
 * hand up when `asks`) lie over one another.
 */
export function silhouettes(layout: CityLayout) {
  const zoom = fitZoom(DESKTOP, CITY_CAMERA, layout);
  const screen = (x: number, z: number) =>
    projectToScreen({ x, y: 0, z }, zoom, DESKTOP, CITY_CAMERA);
  const origin = screen(0, 0);
  const east = screen(1, 0);
  const south = screen(0, 1);

  const lies = (a: Box, b: Box, dx: number, dy: number) =>
    a[0] < b[2] + dx && b[0] + dx < a[2] && a[1] < b[3] + dy && b[1] + dy < a[3];

  const apart = (at: Point, other: Point): [dx: number, dy: number] => {
    const x = other.x - at.x;
    const z = other.z - at.z;
    return [
      x * (east.x - origin.x) + z * (south.x - origin.x),
      x * (east.y - origin.y) + z * (south.y - origin.y),
    ];
  };
  const shared = (a: Box, b: Box, dx: number, dy: number) =>
    Math.max(0, Math.min(a[2], b[2] + dx) - Math.max(a[0], b[0] + dx)) *
    Math.max(0, Math.min(a[3], b[3] + dy) - Math.max(a[1], b[1] + dy));

  const covers = (at: Point, other: Point, asks: boolean): boolean => {
    const [dx, dy] = apart(at, other);
    return (
      lies(BODY, BODY, dx, dy) ||
      lies(RAISED, BODY, dx, dy) ||
      (asks && (lies(BODY, RAISED, dx, dy) || lies(RAISED, RAISED, dx, dy)))
    );
  };

  /** What someone standing at `other` (asking too, when `asks`) hides of an asker at `at`. */
  const hides = (at: Point, other: Point, asks: boolean): Hidden => {
    const [dx, dy] = apart(at, other);
    const theirs = asks ? [WORKER, HAND_OUT] : [WORKER];
    const over = (mine: Box) => theirs.reduce((sum, box) => sum + shared(mine, box, dx, dy), 0);
    return { head: over(HEAD) > 0, area: ASKER.reduce((sum, mine) => sum + over(mine), 0) };
  };

  /** Whether two that ask, standing at `a` and `b`, hide any of each other: the nearer one does. */
  const clash = (a: Point, b: Point): boolean => {
    const [dx, dy] = apart(a, b)[1] > 0 ? apart(a, b) : apart(b, a);
    return [...ABOVE_AND_UNDER, RING].some((mine) =>
      OUTLINE.some((theirs) => shared(mine, theirs, dx, dy) > 0),
    );
  };

  /** Whether `other` is drawn over `at` where they overlap: it stands nearer the viewer. */
  const inFront = (at: Point, other: Point): boolean => apart(at, other)[1] > 0;

  /** Whether somebody standing at `at` is wholly over the ground: places nearer its edge hang. */
  const onGround = ({ x, z }: Point): boolean =>
    Math.min(layout.bounds.maxX - Math.abs(x), layout.bounds.maxZ - Math.abs(z)) >= BODY_ROOM_M;

  const overlaps = (mine: readonly Box[], size: number, at: Point, helper: Point): boolean => {
    const [dx, dy] = apart(at, helper);
    return mine.some(([left, top, right, bottom]) =>
      HELPER.some((theirs) =>
        lies([left * size, top * size, right * size, bottom * size], theirs, dx, dy),
      ),
    );
  };

  /** Whether a helper at `helper` covers the head or raised hand of an asker of `size` at `at`. */
  const hidesFace = (at: Point, helper: Point, size = 1): boolean =>
    apart(at, helper)[1] > -REACH_PX && overlaps(FACE, size, at, helper);

  /**
   * Whether a helper at `helper` covers anything of a robot of `size` at `at`, or, standing
   * behind it, is for the most part hidden by it.
   */
  const meets = (at: Point, helper: Point, size = 1): boolean => {
    const [dx, dy] = apart(at, helper);
    if (dy > -REACH_PX) return overlaps(size < 1 ? HELPER : WHOLE, 1, at, helper);
    return Math.abs(dx) < HIDDEN_PX[0] * size && -dy < HIDDEN_PX[1] * size;
  };

  return Object.assign(covers, { hides, clash, inFront, onGround, hidesFace, meets });
}

/** How many places of a waiting line are ever drawn. */
export const DRAWN_PLACES = 12;

/** Where the drawn places of `area`'s line end: its last one, by the rule the line fills. */
export function lineEnd(layout: CityLayout, area: AreaId): { x: number; z: number } {
  const arms = layout.areas.find(({ id }) => id === area)?.queue ?? [];
  const last = DRAWN_PLACES - 1;
  const arm = arms[last % arms.length];
  if (!arm) throw new Error(`no waiting line at ${area}`);
  return { x: arm.x + Math.floor(last / arms.length) * arm.step, z: arm.z };
}

export interface Waiting {
  readonly id: string;
  readonly x: number;
  readonly z: number;
  readonly onTheWay: boolean;
  /** It asks, leads to one who asks, or has trouble: never one of the ordinary rest. */
  readonly keep: boolean;
}

/**
 * Of one waiting line in its order, those left to its count: the ordinary ones standing past the
 * drawn places or at the ground's edge, or so close that they would stand in somebody who is drawn: of this line, or
 * one of the `others` already standing in the city.
 */
export function countedInLine(
  covers: ReturnType<typeof silhouettes>,
  line: readonly Waiting[],
  others: readonly { readonly x: number; readonly z: number }[] = [],
): string[] {
  const drawn = [...others, ...line.filter((w) => w.keep || w.onTheWay)];
  const counted: string[] = [];
  for (const [place, w] of line.entries()) {
    if (w.keep || w.onTheWay) continue;
    const room = place < DRAWN_PLACES && covers.onGround(w);
    if (room && !drawn.some((other) => covers(w, other, false))) drawn.push(w);
    else counted.push(w.id);
  }
  return counted;
}
