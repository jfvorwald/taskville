import type { Rect } from "./layout.ts";

// What the cards, the signs and the chrome take on screen, for what may not lie over them:
// speech bubbles are dropped first (design "Size, density and access").

const NONE: readonly Rect[] = [];
let rects = NONE;
const listeners = new Set<() => void>();

const same = (a: readonly Rect[], b: readonly Rect[]) =>
  a.length === b.length &&
  a.every((r, i) => {
    const o = b[i] as Rect;
    return r.left === o.left && r.top === o.top && r.right === o.right && r.bottom === o.bottom;
  });

export const occupied = {
  set(next: readonly Rect[]): void {
    if (same(rects, next)) return;
    rects = next;
    for (const listener of [...listeners]) listener();
  },
  clear(): void {
    occupied.set(NONE);
  },
  subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
  getSnapshot: (): readonly Rect[] => rects,
};
