/**
 * The shared emissive level for window and lamp glow: one number in 0..1 that every glow material
 * is scaled by (ARCHITECTURE.md section 2.5, "one shared uniform for the emissives"). Pure: the
 * lighting controller's `nightness` in, a level out. A dim glow remains by day on the lights of the
 * roofs, and it ramps to full as night falls. The street lamps are off by day (`duskShare`); some
 * windows and the light at each door have a day level of their own (`openLevel`).
 */

/** The glow level in full day: at most a quarter of the night level. */
export const DAY_EMISSIVE = 0.24;

export function emissiveLevel(nightness: number): number {
  const n = Math.min(1, Math.max(0, nightness));
  return n >= 1 ? 1 : DAY_EMISSIVE + (1 - DAY_EMISSIVE) * n;
}

/** What a window pane is lifted by in full day. */
const PANE_DAY_BOOST = 2.1;

/**
 * What a window pane's own color is multiplied by at a shared level. Panes differ in color, and at
 * the day level alone they read as holes in the wall: by day they are lifted to half their color,
 * and by night they are their color as it is, never past it.
 */
export function paneBoost(level: number): number {
  return Math.min(PANE_DAY_BOOST, 1 / Math.max(level, 1 / PANE_DAY_BOOST));
}

/** How far the evening has come at a shared level: 0 in full day, 1 at night. */
export function duskShare(level: number): number {
  return Math.min(1, Math.max(0, (level - DAY_EMISSIVE) / (1 - DAY_EMISSIVE)));
}

/**
 * The level of windows and doors at a shared level. A palette may give them a day level of its
 * own, from which they rise to full as the evening comes; without one they are at the shared
 * level itself, which keeps a dim glow by day.
 */
export function openLevel(level: number, openDay?: number): number {
  if (openDay === undefined) return level;
  return openDay + (1 - openDay) * duskShare(level);
}
