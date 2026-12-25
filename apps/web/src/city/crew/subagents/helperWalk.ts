import { MAX_STEP, STEP_EPSILON } from "../../agents/robot/robot.ts";
import { turnBetween, turnMs } from "../../movement/turn.ts";

// Where a helper is drawn, given where the crew layer plans it. It stands where it asked while the
// request is open, comes back the way its parent went, and turns on the spot before it sets off.
// Time is the caller's `nowMs`.

/** Speed of a helper that is behind its planned place, in m/s. */
const CATCH_UP = 3;
/** A longer gap between frames is a hidden tab or a seek: nothing is walked. */
export const GAP_MS = 500;
/** Still for this long, it has stopped: the next step is a new trip. */
const STOOD_MS = 200;
const TRAIL_SPACING_M = 0.4;

interface Point {
  x: number;
  z: number;
}

export interface HelperPlan {
  /** Where it is planned, in the world. */
  readonly x: number;
  readonly z: number;
  readonly parentX: number;
  readonly parentZ: number;
  /** What it faces now. */
  readonly heading: number;
  /** Its request is open. */
  readonly asking: boolean;
  /** Reduced motion: no walk. */
  readonly still: boolean;
  /** It steps back without turning its back on whom it faces. */
  readonly backing?: boolean;
  readonly nowMs: number;
}

export interface HelperDrawn extends Point {
  /** Set while it turns on the spot: the way it turns to. */
  turn: number | undefined;
  /** It has not reached its planned place yet. */
  behind: boolean;
}

export interface HelperWalk {
  /** The place to draw it this frame. The returned object is reused. */
  step(plan: HelperPlan): Readonly<HelperDrawn>;
  /** It is walking the way its parent went, not the way to its planned place. */
  readonly trailing: boolean;
  /** It has stood for a request, and has not caught up since. */
  readonly owes: boolean;
  /** Out of sight: the next step draws it where it is planned. */
  reset(): void;
}

const gap = (a: Point, x: number, z: number) => Math.hypot(a.x - x, a.z - z);

export function createHelperWalk(): HelperWalk {
  const at: HelperDrawn = { x: 0, z: 0, turn: undefined, behind: false };
  const parent: Point = { x: 0, z: 0 };
  // Where the parent has been since the request, oldest first: the way back to it.
  const trail: Point[] = [];
  const origin: Point = { x: 0, z: 0 };
  let started = false;
  let behind = false;
  let asked = false;
  let lastMs = 0;
  let stoodMs = STOOD_MS;
  let turnUntil = 0;

  function remember(x: number, z: number) {
    const tail = trail.at(-1);
    if (tail === undefined) {
      if (gap(origin, x, z) >= TRAIL_SPACING_M) trail.push({ ...origin }, { x, z });
      return;
    }
    if (gap(tail, x, z) < TRAIL_SPACING_M) return;
    // Back where it has been: the loop is not walked again.
    const seen = trail.findIndex((point) => gap(point, x, z) < TRAIL_SPACING_M);
    if (seen >= 0) trail.length = seen + 1;
    else trail.push({ x, z });
  }

  function snap(plan: HelperPlan): HelperDrawn {
    at.x = plan.x;
    at.z = plan.z;
    at.turn = undefined;
    trail.length = 0;
    behind = false;
    asked = false;
    stoodMs = STOOD_MS;
    turnUntil = 0;
    return at;
  }

  /** Walks `meters` toward the planned place, along the parent's way first. */
  function advance(plan: HelperPlan, meters: number) {
    let left = meters;
    while (left > 0) {
      const to = trail[0] ?? plan;
      const d = gap(at, to.x, to.z);
      if (d > left) {
        at.x += ((to.x - at.x) / d) * left;
        at.z += ((to.z - at.z) / d) * left;
        return;
      }
      at.x = to.x;
      at.z = to.z;
      left -= d;
      if (trail.shift() === undefined) {
        behind = false;
        asked = false;
        return;
      }
    }
  }

  function move(plan: HelperPlan): HelperDrawn {
    const dt = plan.nowMs - lastMs;
    lastMs = plan.nowMs;
    const before = { x: parent.x, z: parent.z };
    parent.x = plan.parentX;
    parent.z = plan.parentZ;
    if (!started) {
      started = true;
      return snap(plan);
    }
    if (plan.asking) {
      if (!asked) {
        trail.length = 0;
        origin.x = before.x;
        origin.z = before.z;
      }
      behind = true;
      asked = true;
      stoodMs = STOOD_MS;
      turnUntil = 0;
      at.turn = undefined;
      remember(parent.x, parent.z);
      return at;
    }
    if (behind && trail.length > 0) remember(parent.x, parent.z);
    const jumped = !behind && gap(at, plan.x, plan.z) > MAX_STEP;
    if (plan.still || dt < 0 || dt > GAP_MS || jumped) return snap(plan);
    if (plan.nowMs < turnUntil) return at;
    at.turn = undefined;
    const to = trail[0] ?? plan;
    if (gap(at, to.x, to.z) <= STEP_EPSILON && trail.length === 0) {
      stoodMs += dt;
      behind = false;
      asked = false;
      return at;
    }
    if (stoodMs >= STOOD_MS && plan.backing !== true) {
      const way = Math.atan2(to.x - at.x, to.z - at.z);
      const ms = turnMs(turnBetween(plan.heading, way));
      if (ms > 0) {
        stoodMs = 0;
        behind = true;
        turnUntil = plan.nowMs + ms;
        at.turn = way;
        return at;
      }
    }
    stoodMs = 0;
    if (behind) advance(plan, (CATCH_UP * dt) / 1000);
    else {
      at.x = plan.x;
      at.z = plan.z;
    }
    return at;
  }

  return {
    step(plan) {
      const drawn = move(plan);
      drawn.behind = behind;
      return drawn;
    },
    get trailing() {
      return started && behind && trail.length > 0;
    },
    get owes() {
      return started && asked;
    },
    reset() {
      started = false;
    },
  };
}
