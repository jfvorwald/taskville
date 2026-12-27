import type { Rect } from "./layout.ts";

// What the cards, the signs, the chrome and the people take on screen, for what may not lie over
// them: speech bubbles are dropped first (design "Size, density and access").

const NONE: readonly Rect[] = [];

const same = (a: readonly Rect[], b: readonly Rect[]) =>
  a.length === b.length &&
  a.every((r, i) => {
    const o = b[i] as Rect;
    return r.left === o.left && r.top === o.top && r.right === o.right && r.bottom === o.bottom;
  });

/** Rectangles of the page, told to whoever must keep off them when they change. */
function rectangles() {
  let rects = NONE;
  const listeners = new Set<() => void>();
  const set = (next: readonly Rect[]): void => {
    if (same(rects, next)) return;
    rects = next;
    for (const listener of [...listeners]) listener();
  };
  return {
    set,
    clear: (): void => set(NONE),
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getSnapshot: (): readonly Rect[] => rects,
  };
}

/** The cards, the signs and the chrome. */
export const occupied = rectangles();
/** Every person on screen, raised hand included: a bubble never covers one. */
export const crowd = rectangles();
/** Who has a card of their own on screen now: the city's signs give way to those (M11.19). */
export const carded: { ids: ReadonlySet<string> } = { ids: new Set() };
