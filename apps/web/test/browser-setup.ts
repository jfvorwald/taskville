// Vitest runs the browser test files side by side, each in a frame of its own but all of one
// origin, so the browser's `localStorage` is one for all of them: what one file remembers another
// would read, and a `clear` would be everybody's. Each file gets its own instead, empty at its start.
class OwnStorage implements Storage {
  // As in the browser's, what is kept are the object's own properties.
  [name: string]: unknown;
  get length(): number {
    return Object.keys(this).length;
  }
  key(index: number): string | null {
    return Object.keys(this)[index] ?? null;
  }
  getItem(key: string): string | null {
    return Object.hasOwn(this, key) ? String(this[key]) : null;
  }
  setItem(key: string, value: string): void {
    this[key] = String(value);
  }
  removeItem(key: string): void {
    delete this[key];
  }
  clear(): void {
    for (const key of Object.keys(this)) delete this[key];
  }
}
Object.defineProperty(window, "localStorage", { configurable: true, value: new OwnStorage() });
