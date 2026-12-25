// Where the dots of a walk's route lie: every `spacing` metres along the way, counted back from
// the destination so that they stay put while the walker comes along them.

interface Point {
  readonly x: number;
  readonly z: number;
}

/**
 * Puts a dot for the way from `start` through `rest`, none within `clear` metres of `start` and
 * no more than `capacity` of them. Returns how many it put. It allocates nothing.
 */
export function routeDots(
  start: Point,
  rest: readonly Point[],
  spacing: number,
  clear: number,
  capacity: number,
  put: (x: number, z: number, index: number) => void,
): number {
  let length = 0;
  let from = start;
  for (const to of rest) {
    length += Math.hypot(to.x - from.x, to.z - from.z);
    from = to;
  }
  let count = 0;
  // Distance from the destination of the next dot, and of the far end of the segment at hand.
  let next = 0;
  let behind = 0;
  for (let i = rest.length - 1; i >= 0; i--) {
    const to = rest[i] as Point;
    const back = i === 0 ? start : (rest[i - 1] as Point);
    const segment = Math.hypot(to.x - back.x, to.z - back.z);
    while (segment > 0 && next <= behind + segment) {
      if (next > length - clear || count >= capacity) return count;
      const k = (next - behind) / segment;
      put(to.x + (back.x - to.x) * k, to.z + (back.z - to.z) * k, count);
      count++;
      next += spacing;
    }
    behind += segment;
  }
  return count;
}
