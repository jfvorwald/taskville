/**
 * Whether the convex hull of `points` reaches the viewport, which spans -1 to 1 on both axes.
 * The separating line of two convex shapes runs either along a viewport edge or through one of
 * its corners, so testing those is exact.
 */
export function hullInView(points: readonly (readonly [x: number, y: number])[]): boolean {
  if (points.some(([x, y]) => Math.abs(x) < 1 && Math.abs(y) < 1)) return true;
  for (const sideX of [-1, 1]) {
    for (const sideY of [-1, 1]) {
      // The slopes of a line through this corner that keep every point outside.
      let from = 0;
      let to = Infinity;
      for (const [x, y] of points) {
        const outX = sideX * x - 1;
        const outY = sideY * y - 1;
        if (outX < 0) from = Math.max(from, outY > 0 ? -outX / outY : Infinity);
        if (outY < 0) to = Math.min(to, outX > 0 ? outX / -outY : -1);
      }
      if (from <= to && from < Infinity) return false;
      // Every point past one edge: the line runs along it.
      if (points.every(([, y]) => sideY * y >= 1)) return false;
    }
    if (points.every(([x]) => sideX * x >= 1)) return false;
  }
  return true;
}
