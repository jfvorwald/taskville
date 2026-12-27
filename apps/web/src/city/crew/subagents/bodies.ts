import type { AnchorSource } from "../../../overlays/host/index.ts";

// Where each helper's robot is drawn, kept apart from the anchors: a helper behind the crew marker
// is selected and labelled there, but no body of its own stands anywhere. It is null here: still the
// crew's to draw. An id that is not here is nobody's in the crew.

const cities = new WeakMap<AnchorSource, Map<string, { x: number; z: number } | null>>();

/** The drawn helpers of the city that shares `anchors`. */
export function drawnHelpers(anchors: AnchorSource) {
  let drawn = cities.get(anchors);
  if (drawn === undefined) {
    drawn = new Map();
    cities.set(anchors, drawn);
  }
  return drawn;
}

const resting = new WeakMap<AnchorSource, Set<string>>();
const moving = new WeakMap<AnchorSource, Set<string>>();
const walking = new WeakMap<AnchorSource, Set<string>>();

function setOf(cities: WeakMap<AnchorSource, Set<string>>, anchors: AnchorSource) {
  let ids = cities.get(anchors);
  if (ids === undefined) {
    ids = new Set();
    cities.set(anchors, ids);
  }
  return ids;
}

/** The sessions of the city that shares `anchors` that stand, on no way anywhere. */
export const restingSessions = (anchors: AnchorSource) => setOf(resting, anchors);

/** The sessions that are walking to their work now, as their labels say it (M11.36). */
export const movingSessions = (anchors: AnchorSource) => setOf(moving, anchors);

/** The helpers that are walking with their parent now, or after it (M11.36). */
export const walkingHelpers = (anchors: AnchorSource) => setOf(walking, anchors);
