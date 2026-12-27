import { CITY_LAYOUT } from "../../layout/index.ts";
import { silhouettes } from "../../movement/silhouette.ts";
import { GAP_MS } from "./helperWalk.ts";

// M11.29: where a helper goes that would cover the head or raised hand of its parent's request.

interface Point {
  readonly x: number;
  readonly z: number;
}

/** Somebody drawn: `size` 1 is a session's robot, less a helper's. */
export interface Drawn extends Point {
  readonly size: number;
}

const covers = silhouettes(CITY_LAYOUT);
const RING_M = 0.2;
const RINGS = 20;
const TURNS = 24;
const BOOTS_M = 0.2;
const OFF_STOP_M = 0.65;
// Room between two that stand, and between a helper and the parent it stands by.
const APART_M = 0.6;
const WALLS = [
  ...CITY_LAYOUT.areas.map(({ footprint }) => footprint),
  ...CITY_LAYOUT.breakSites.flatMap(({ props }) =>
    props.map(({ x, z, halfX, halfZ }) => ({ cx: x, cz: z, halfX, halfZ })),
  ),
];
// The places others stop at: nobody's stays underfoot.
const STOPS: readonly Point[] = [
  ...CITY_LAYOUT.slots,
  ...CITY_LAYOUT.graph.nodes.filter(({ kind }) => kind === "plaza" || kind === "break"),
];
const gap = (a: Point, x: number, z: number) => Math.hypot(a.x - x, a.z - z);

/** Whether the straight way from `from` to `to` passes no wall and not through `parent`. */
function walkable(from: Point, to: Point, parent: Point): boolean {
  const steps = Math.ceil(gap(from, to.x, to.z) / 0.1);
  for (let i = 1; i <= steps; i++) {
    const x = from.x + ((to.x - from.x) * i) / steps;
    const z = from.z + ((to.z - from.z) * i) / steps;
    const walled = WALLS.some(
      (w) => Math.abs(x - w.cx) < w.halfX + BOOTS_M && Math.abs(z - w.cz) < w.halfZ + BOOTS_M,
    );
    if (walled || gap(parent, x, z) < 0.5) return false;
  }
  return true;
}

/**
 * The place for a helper planned at `planned` while `parent` asks, in the world: `planned` itself
 * where it covers neither head nor raised hand, else the nearest one where it covers nobody, `parent`
 * or `others`, and is not hidden behind one. Undefined when there is none: it keeps its place then.
 */
export function stepAside(
  parent: Drawn,
  planned: Point,
  others: readonly Drawn[],
): Point | undefined {
  if (!covers.hidesFace(parent, planned, parent.size)) return planned;
  const outward = Math.atan2(planned.x - parent.x, planned.z - parent.z);
  const { minX, maxX, minZ, maxZ } = CITY_LAYOUT.bounds;
  for (let ring = 1; ring <= RINGS; ring++) {
    for (let turn = 0; turn < TURNS; turn++) {
      // Away from the parent first, then to either side of that in turn.
      const side = turn % 2 === 0 ? turn / 2 : -(turn + 1) / 2;
      const angle = outward + (side * 2 * Math.PI) / TURNS;
      const to = {
        x: planned.x + Math.sin(angle) * ring * RING_M,
        z: planned.z + Math.cos(angle) * ring * RING_M,
      };
      if (
        to.x > minX + BOOTS_M &&
        to.x < maxX - BOOTS_M &&
        to.z > minZ + BOOTS_M &&
        to.z < maxZ - BOOTS_M &&
        !covers.meets(parent, to, parent.size) &&
        gap(parent, to.x, to.z) >= APART_M &&
        others.every(
          (other) => gap(other, to.x, to.z) >= APART_M && !covers.meets(other, to, other.size),
        ) &&
        STOPS.every(
          (stop) => gap(stop, parent.x, parent.z) < 0.01 || gap(stop, to.x, to.z) >= OFF_STOP_M,
        ) &&
        walkable(planned, to, parent)
      )
        return to;
    }
  }
  return undefined;
}

// The crew's pace, and how long a helper stays aside once answered: a request that follows at once
// finds it still out of the way.
const PACE = 3;
const HOLD_MS = 1000;
// How often an open request looks whether anybody who matters has moved: not every frame.
const LOOK_MS = 250;
// Beyond this, nobody has a say in where a helper goes.
const NEAR_M = 6;

/** How far one helper is aside from its planned place (`x`, `z`), and where that is to end. */
export interface Aside {
  x: number;
  z: number;
  toX: number;
  toZ: number;
  /** What the place was last chosen from. */
  seen: string;
  called: boolean;
  calledMs: number;
  lookedMs: number;
  lastMs: number;
}

export const createAside = (): Aside => ({
  x: 0,
  z: 0,
  toX: 0,
  toZ: 0,
  seen: "",
  called: false,
  calledMs: -Infinity,
  lookedMs: -Infinity,
  lastMs: Number.NaN,
});

const cm = <T extends Point>(at: T): T => ({
  ...at,
  x: Math.round(at.x * 100) / 100,
  z: Math.round(at.z * 100) / 100,
});

interface Call {
  readonly parent: Drawn;
  readonly planned: Point;
  readonly others: () => readonly Drawn[];
}

/** Sets where `aside` is to end for the request of `call`. */
function choose(aside: Aside, call: Call): void {
  const planned = cm(call.planned);
  if (!covers.hidesFace(call.parent, planned, call.parent.size)) {
    aside.seen = "";
    aside.toX = 0;
    aside.toZ = 0;
    return;
  }
  const parent = cm(call.parent);
  const others = call
    .others()
    .filter((other) => gap(other, planned.x, planned.z) < NEAR_M)
    .map(cm);
  const seen = JSON.stringify([parent, planned, others]);
  if (seen === aside.seen) return;
  aside.seen = seen;
  const to = stepAside(parent, planned, others) ?? planned;
  aside.toX = to.x - planned.x;
  aside.toZ = to.z - planned.z;
}

/**
 * Takes `aside` on to the frame at `nowMs`: out of the way of its parent's request while `call`
 * says there is one, back once there is none. `drawn` is how far from the planned place it was last
 * drawn: answered on the way, it goes no farther. An open request looks again every `LOOK_MS`, and
 * searches only when what the place is chosen from has changed.
 */
export function walkAside(
  aside: Aside,
  nowMs: number,
  still: boolean,
  drawn: Point,
  call?: Call,
): void {
  const ms = nowMs - aside.lastMs;
  aside.lastMs = nowMs;
  if (call !== undefined) aside.calledMs = nowMs;
  else if (aside.called && Math.hypot(drawn.x, drawn.z) < Math.hypot(aside.x, aside.z)) {
    aside.x = drawn.x;
    aside.z = drawn.z;
  }
  const opens = !aside.called;
  aside.called = call !== undefined;
  if (call === undefined) {
    if (nowMs - aside.calledMs < HOLD_MS) return;
    aside.seen = "";
    aside.toX = 0;
    aside.toZ = 0;
  } else if (opens || !(nowMs - aside.lookedMs >= 0 && nowMs - aside.lookedMs < LOOK_MS)) {
    aside.lookedMs = nowMs;
    choose(aside, call);
  }
  const x = aside.toX - aside.x;
  const z = aside.toZ - aside.z;
  const left = Math.hypot(x, z);
  // A first frame, a long gap and reduced motion walk nothing.
  const stride = still || !(ms >= 0 && ms <= GAP_MS) ? left : (PACE * ms) / 1000;
  const share = left > stride ? stride / left : 1;
  aside.x += x * share;
  aside.z += z * share;
}
