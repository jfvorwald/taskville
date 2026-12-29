// How often a page whose process died is loaded again by itself (M13.16).

/** Says whether to load once more: `most` times within `ms`. A page that dies each time ends there. */
export function createLosses(most = 3, ms = 60_000, now: () => number = Date.now): () => boolean {
  let times: number[] = [];
  return () => {
    const at = now();
    times = times.filter((time) => at - time < ms);
    if (times.length >= most) return false;
    times.push(at);
    return true;
  };
}
