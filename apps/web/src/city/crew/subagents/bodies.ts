import type { AnchorSource } from "../../../overlays/host/index.ts";

// Where each helper's robot is drawn, kept apart from the anchors: a helper behind the crew marker
// is selected and labelled there, but no body of its own stands anywhere.

const cities = new WeakMap<AnchorSource, Map<string, { x: number; z: number }>>();

/** The drawn helpers of the city that shares `anchors`. */
export function drawnHelpers(anchors: AnchorSource) {
  let drawn = cities.get(anchors);
  if (drawn === undefined) {
    drawn = new Map();
    cities.set(anchors, drawn);
  }
  return drawn;
}
