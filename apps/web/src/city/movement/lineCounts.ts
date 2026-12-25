import type { AreaId } from "../layout/index.ts";

// The waiting lines' counts, published for the label layout (#586) to draw among the names.

export interface LineCount {
  readonly area: AreaId;
  readonly count: number;
  /** The agents behind the number. */
  readonly ids: readonly string[];
  /** Where in the world the count belongs. */
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

export interface LineCountStore {
  /** Keeps the current snapshot (and notifies nobody) when `counts` are equal to it. */
  set(counts: readonly LineCount[]): void;
  subscribe(listener: () => void): () => void;
  getSnapshot(): readonly LineCount[];
}

export function createLineCountStore(): LineCountStore {
  let counts: readonly LineCount[] = [];
  let key = JSON.stringify(counts);
  const listeners = new Set<() => void>();
  return {
    set(next) {
      const nextKey = JSON.stringify(next);
      if (nextKey === key) return;
      counts = next;
      key = nextKey;
      for (const listener of [...listeners]) listener();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getSnapshot: () => counts,
  };
}

/** The app-wide store: the city writes it. */
export const movementLineCounts: LineCountStore = createLineCountStore();
