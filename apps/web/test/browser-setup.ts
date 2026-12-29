// Vitest runs the browser test files side by side, each in a frame of its own but all of one
// origin, so the browser's `localStorage` is one for all of them: what one file remembers another
// would read, and a `clear` would be everybody's. Each file gets its own instead, empty at its start.
const kept = new Map<string, string>();
const own: Storage = {
  get length() {
    return kept.size;
  },
  key: (index) => [...kept.keys()][index] ?? null,
  getItem: (key) => kept.get(key) ?? null,
  setItem: (key, value) => void kept.set(key, String(value)),
  removeItem: (key) => void kept.delete(key),
  clear: () => kept.clear(),
};
Object.defineProperty(window, "localStorage", { configurable: true, value: own });
