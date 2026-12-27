import { afterEach, expect, it, vi } from "vitest";
import { carded } from "../../../overlays/miniature/occupied.ts";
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
    await scene.frames(3);
    expect(signs()).toBe(1);
  } finally {
    await scene.unmount();
  }
});
