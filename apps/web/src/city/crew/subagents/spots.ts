import { subagentScale } from "./generation.ts";

// Where a family stands around its parent, in the parent's frame (+z is the front). The bots keep
// to an arc in front; the "+N crew" marker has its own spot to the side, so it never sits on a
// bot. Distances are for a full-size parent and shrink with `reach`, so the bots of a small
// parent stand close to it instead of among its neighbors.

const FIRST_RADIUS = 1.5;
const ROW_STEP = 0.55;

const DOOR_RADIUS = 0.7;

/** How far from the parent's centre a bot stands at the door, to hand over its cube. */
export function doorRadius(reach: number): number {
  return DOOR_RADIUS * reach;
}

/** The distance factor for a family whose parent is of `parentGeneration` (0: not a subagent). */
export function reachOf(parentGeneration: number): number {
  return parentGeneration < 1 ? 1 : subagentScale(parentGeneration);
}

export interface Spot {
  /** Radians from the front, around the vertical axis. */
  readonly angle: number;
  readonly radius: number;
}

const FIRST_SPOT: Spot = { angle: -1.2, radius: FIRST_RADIUS };
// Keep paired angles around the direct-forward spot. The second helper uses the opposite
// ray and stands far enough forward to clear the next workstation as it leaves the door.
// The third stands farther out on the first helper's side for room in projection.
const ROW: readonly Spot[] = [
  FIRST_SPOT,
  { angle: -FIRST_SPOT.angle, radius: 3.2 },
  { angle: -0.76, radius: 2.6 },
  { angle: 0, radius: FIRST_RADIUS },
  { angle: 0.4, radius: FIRST_RADIUS },
  { angle: -0.4, radius: FIRST_RADIUS },
  { angle: 0.76, radius: FIRST_RADIUS },
];

/** The work spot of the `index`th bot of a family (0 first). */
export function workSpot(index: number, reach: number): Spot {
  const spot = ROW[index % ROW.length] ?? FIRST_SPOT;
  return {
    angle: spot.angle,
    radius: (spot.radius + ROW_STEP * Math.floor(index / ROW.length)) * reach,
  };
}

export function markerSpot(reach: number): Spot {
  return { angle: 2.4, radius: FIRST_RADIUS * reach };
}
