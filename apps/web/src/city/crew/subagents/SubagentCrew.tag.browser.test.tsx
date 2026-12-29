import { afterEach, expect, it, vi } from "vitest";
import { carded } from "../../../overlays/miniature/occupied.ts";
import { SIGN_AFTER_MS } from "./lifecycle.ts";
import { pillMaterial } from "./resources.ts";
import { LEAD, mount, sub, WORKING_MS } from "./testScene.tsx";

// M11.19: a helper's card says what it does, so the canvas sign over its parent goes.

afterEach(() => {
  carded.ids = new Set();
});

it("keeps the waiting sign only while a helper it stands for has no card", async () => {
  const scene = await mount([LEAD, sub("kid", "lead"), sub("other", "lead")]);
  const signs = () => scene.spritesOf([pillMaterial("... crew")]).length;
  try {
    await scene.frames(3);
    scene.clock.now = WORKING_MS;
    await vi.waitFor(async () => {
      await scene.frames(2);
      expect(signs()).toBe(1);
    });
    carded.ids = new Set(["kid"]);
    await scene.frames(3);
    expect(signs()).toBe(1);
    carded.ids = new Set(["kid", "other"]);
    await scene.frames(3);
    expect(signs()).toBe(0);
    carded.ids = new Set();
    await vi.waitFor(async () => {
      await scene.frames(2);
      expect(signs()).toBe(1);
    });
  } finally {
    await scene.unmount();
  }
});

// M11.62: each jump in a recording builds the city anew, and a card finds its place a moment
// later. The sign flashed at every one of them.
it("does not flash while a helper's card is still finding its place", async () => {
  const scene = await mount([LEAD, sub("kid", "lead")]);
  const signs = () => scene.spritesOf([pillMaterial("... crew")]).length;
  try {
    scene.clock.now = WORKING_MS;
    carded.ids = new Set(["kid"]);
    await scene.frames(3);
    expect(signs()).toBe(0);
    // The card goes, and is back before long.
    carded.ids = new Set();
    await scene.frames(1);
    expect(signs()).toBe(0);
    carded.ids = new Set(["kid"]);
    await scene.frames(1);
    await new Promise((done) => setTimeout(done, SIGN_AFTER_MS));
    // It goes for good: the moment is counted from now.
    carded.ids = new Set();
    await scene.frames(1);
    expect(signs()).toBe(0);
    await new Promise((done) => setTimeout(done, SIGN_AFTER_MS));
    await scene.frames(2);
    expect(signs()).toBe(1);
  } finally {
    await scene.unmount();
  }
});
