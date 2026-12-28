import { describe, expect, it } from "vitest";
import { createGesture } from "../src/rules/gesture.ts";
import { pageState, whyNotPaired } from "../src/rules/page.ts";

describe("pageState: what the engine's page says of itself", () => {
  it.each([
    ["paired", "paired"],
    ["unpaired", "unpaired"],
    ["invalid_code", "refused"],
    ["pairing_network", "failed"],
    ["network", "failed"],
    ["storage", "failed"],
  ])("reads %j as %s", (mark, state) => {
    expect(pageState(mark)).toBe(state);
  });

  // Anything else is not yet an answer: content in #root alone never counts as paired.
  it.each(["", "checking", "yes", "Paired"])("waits on %j", (mark) => {
    expect(pageState(mark)).toBe("loading");
  });
});

describe("whyNotPaired: what the person is told after giving a link", () => {
  it("tells a missing page, a failed exchange, a refused code and a silent page apart", () => {
    const sentences = (["absent", "failed", "refused", "silent"] as const).map(whyNotPaired);
    expect(sentences[0]).toMatch(/no page/);
    expect(sentences[1]).toMatch(/did not finish/);
    expect(sentences[2]).toMatch(/not accepted/);
    expect(sentences[3]).toMatch(/did not say/);
    expect(new Set(sentences).size).toBe(4);
  });
});

describe("gesture: one opening for each click or key press", () => {
  const clock = () => {
    let now = 1000;
    const gesture = createGesture(() => now);
    return { gesture, pass: (ms: number) => (now += ms) };
  };

  it("allows none before anything was pressed", () => {
    expect(clock().gesture.take()).toBe(false);
  });

  it.each(["mouseDown", "rawKeyDown", "keyDown", "gestureTap"])("allows one after %s", (type) => {
    const { gesture } = clock();
    gesture.input(type);
    expect([gesture.take(), gesture.take()]).toEqual([true, false]);
  });

  it("does not count moving, scrolling or letting go", () => {
    const { gesture } = clock();
    for (const type of ["mouseMove", "mouseWheel", "mouseUp", "keyUp", "mouseEnter"]) {
      gesture.input(type);
    }
    expect(gesture.take()).toBe(false);
  });

  it("forgets a press after a moment", () => {
    const { gesture, pass } = clock();
    gesture.input("mouseDown");
    pass(2001);
    expect(gesture.take()).toBe(false);
  });
});
