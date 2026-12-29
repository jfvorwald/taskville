/**
 * The request whose card the panel shows for the chosen person (M11.59). The panel alone decides
 * which that is, live and in History, and the city marks the same one.
 */
export interface Shown {
  readonly selectedId: string;
  readonly requestId: string;
}

let current: Shown | null = null;
const listeners = new Set<() => void>();
const set = (next: Shown | null) => {
  current = next;
  for (const listener of [...listeners]) listener();
};

export const shownRequest = {
  get: (): Shown | null => current,
  /** Says what is shown, until the function it returns is called. */
  show(next: Shown): () => void {
    set(next);
    return () => {
      if (current === next) set(null);
    };
  },
  subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
};
