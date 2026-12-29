/** `promise`, or `late` if it takes longer: a page that loops for ever never answers. */
export function within<T>(promise: Promise<T>, ms: number, late: T): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const limit = new Promise<T>((done) => {
    timer = setTimeout(done, Math.max(0, ms), late);
  });
  return Promise.race([promise, limit]).finally(() => clearTimeout(timer));
}
