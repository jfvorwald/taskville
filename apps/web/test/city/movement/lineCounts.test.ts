import { describe, expect, it, vi } from "vitest";
import { createLineCountStore, type LineCount } from "../../../src/city/movement/lineCounts.ts";

const review: LineCount = { area: "review", count: 2, ids: ["a", "b"], x: 1, y: 3.4, z: 2 };

describe("the published waiting counts", () => {
  it("tells its listeners of a change, and of nothing else", () => {
    const store = createLineCountStore();
    const listener = vi.fn();
    const off = store.subscribe(listener);
    store.set([review]);
    store.set([{ ...review, ids: ["a", "b"] }]);
    expect(listener).toHaveBeenCalledTimes(1);
    const kept = store.getSnapshot();
    store.set([{ ...review, ids: ["a", "c"] }]);
    expect(listener).toHaveBeenCalledTimes(2);
    expect(store.getSnapshot()).not.toBe(kept);
    off();
    store.set([]);
    expect(listener).toHaveBeenCalledTimes(2);
    expect(store.getSnapshot()).toEqual([]);
  });
});
