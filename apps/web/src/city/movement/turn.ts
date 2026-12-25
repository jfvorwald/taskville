// A trip starts with a turn on the spot, so that no leg crosses the other in its first frame.
// The robot steps round by itself while it stands (`agents/robot/robot.ts`); this is how long
// that takes. Shared by the navigator and the crew layer.

/** A smaller change of heading needs no new step (`PIVOT` in robot.ts). */
const PIVOT = 0.15;
/** A larger one takes the robot two rounds of steps (`HALF_TURN` in robot.ts). */
const HALF_TURN = 1.6;
/** One round of steps takes the robot 440 ms. */
const ROUND_MS = 450;
export const LONGEST_TURN_MS = 2 * ROUND_MS;

/** The short way around from one heading to another. */
export const turnBetween = (from: number, to: number) =>
  Math.atan2(Math.sin(to - from), Math.cos(to - from));

/** How long to stand before walking off `swing` radians from where one faces. */
export function turnMs(swing: number): number {
  const size = Math.abs(swing);
  if (size <= PIVOT) return 0;
  return size > HALF_TURN ? LONGEST_TURN_MS : ROUND_MS;
}
