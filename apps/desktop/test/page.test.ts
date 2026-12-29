import { describe, expect, it } from "vitest";
import { createGesture } from "../src/rules/gesture.ts";
import { pageState, whyNotPaired } from "../src/rules/page.ts";
import { within } from "../src/rules/within.ts";

describe("pageState: what the engine's page says of itself", () => {
  it.each([
    ["paired", "paired"],
    ["unpaired", "unpaired"],
    ["invalid_code", "refused"],
    ["pairing_network", "failed"],
    // The kept session could not be checked: the link's code must stay unused.
    ["network", "unchecked"],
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
  it("tells each way of not pairing apart", () => {
    const sentences = (["absent", "failed", "refused", "silent", "unchecked"] as const).map(
      whyNotPaired,
    );
    expect(sentences[0]).toMatch(/no page/);
    expect(sentences[1]).toMatch(/did not finish/);
    expect(sentences[2]).toMatch(/invalid, already used, or expired/);
    expect(sentences[3]).toMatch(/did not say/);
    expect(sentences[4]).toMatch(/could not check/);
    // Shown on a reconnect too, where there is no field for a link: no page was handed one.
    for (const sentence of [sentences[0], sentences[3], sentences[4]]) {
      expect(sentence).not.toMatch(/new link/);
    }
    expect(new Set(sentences).size).toBe(5);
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

describe("gesture: what a press allows without being used up", () => {
  it("is recent for a moment, however often it is asked", () => {
    let now = 1000;
    const gesture = createGesture(() => now);
    expect(gesture.recent()).toBe(false);
    gesture.input("keyDown");
    expect([gesture.recent(), gesture.recent(), gesture.take()]).toEqual([true, true, true]);
    now += 2001;
    expect(gesture.recent()).toBe(false);
  });

  // A key held down is one press.
  it("does not count a key that only repeats", () => {
    const gesture = createGesture(() => 1000);
    gesture.input("rawKeyDown", ["isautorepeat"]);
    gesture.input("keyDown", ["shift", "isAutoRepeat"]);
    expect(gesture.take()).toBe(false);
  });
});

describe("within: no wait without an end", () => {
  it("gives the answer that comes in time", async () => {
    expect(await within(Promise.resolve("here"), 1000, "late")).toBe("here");
  });

  it("gives up on one that does not come", async () => {
    expect(await within(new Promise<string>(() => {}), 10, "late")).toBe("late");
  });
});
