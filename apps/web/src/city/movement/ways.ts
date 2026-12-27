import type { AnchorSource } from "../../overlays/host/index.ts";

// M11.42: the path on the ground that says where somebody walks (`RouteLines`), kept beside the
// anchors for the cards, which leave it in view.

/** Above the streets, the plaza and the light that lies on them. */
export const WAY_HEIGHT = 0.11;

/** How far the marks of a path reach from it, on the ground: the nose of the arrowhead. */
export const WAY_REACH = 0.4;

export interface WayPoint {
  readonly x: number;
  readonly z: number;
}

const cities = new WeakMap<AnchorSource, Map<string, readonly WayPoint[]>>();

/** What is left of the way of everybody whose path is drawn, in the city that shares `anchors`. */
export function drawnWays(anchors: AnchorSource): Map<string, readonly WayPoint[]> {
  let ways = cities.get(anchors);
  if (ways === undefined) {
    ways = new Map();
    cities.set(anchors, ways);
  }
  return ways;
}
