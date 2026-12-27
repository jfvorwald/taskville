import type { AnchorSource } from "../../overlays/host/index.ts";

// M11.42: the path on the ground that says where somebody walks (`RouteLines`), kept beside the
// anchors for the cards, which leave it in view.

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
