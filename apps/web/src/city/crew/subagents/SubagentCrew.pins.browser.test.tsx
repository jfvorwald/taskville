import type { Mesh, Object3D, Sprite } from "three";
import { describe, expect, it, vi } from "vitest";
import { ROLES } from "../../agents/robot/geometry.ts";
import { materialsOf, raisesPalm, showsTrouble } from "../../agents/robot/testRobot.ts";
import { emoteMaterial } from "../../attention/resources.ts";
import { FADE_MS, HAND_OVER_MS, RETURN_MS } from "./lifecycle.ts";
import { pillMaterial } from "./resources.ts";
import { handoverRadius, workSpot } from "./spots.ts";
import {
  FRAME_WAIT,
  flatDistance,
  isShown,
  LEAD,
  mount,
  type Scene,
  sub,
  T,
  WORKING_MS,
} from "./testScene.tsx";

// M5.02 round 5: the crew layer's rules that had no test, plus the distinct look of the parent's
// "waiting on its crew" sprite (ARCHITECTURE 2.9: "a '...' emote, which looks different from
// waiting on you").

/** The sprites of one family that are drawn right now: with no marker, no count and no dot in
 * play, that is the parent's "waiting on crew" sprite and nothing else. */
const drawnSprites = (family: Object3D): Sprite[] =>
  family.children.filter((c): c is Sprite => (c as Sprite).isSprite === true && isShown(c));

const familyOf = (scene: Scene, id: string): Object3D => {
  const parent = scene.bot(id)?.parent;
  if (parent === null || parent === undefined) throw new Error(`no family for ${id}`);
  return parent;
};

describe("the parent's sprite while it waits for its crew", () => {
  it("is drawn while a subagent walks out and while it works, and not once it has finished", async () => {
    const family = [LEAD, sub("s1", "lead")];
    const scene = await mount(family);
    try {
      await scene.frames(2);
      scene.clock.now = 1000; // walking out
      await vi.waitFor(() => expect(scene.shown("s1")).toBe(true), FRAME_WAIT);
      await vi.waitFor(
        () => expect(drawnSprites(familyOf(scene, "s1"))).toHaveLength(1),
        FRAME_WAIT,
      );

      scene.clock.now = WORKING_MS; // working
      await scene.frames(3);
      expect(drawnSprites(familyOf(scene, "s1"))).toHaveLength(1);

      // The subagent finishes and walks home: the parent is not waiting any more.
      scene.set([LEAD, sub("s1", "lead", { finishedAt: T })]);
      await scene.frames(3);
      scene.clock.now = WORKING_MS + 1000;
      await vi.waitFor(
        () => expect(drawnSprites(familyOf(scene, "s1"))).toHaveLength(0),
        FRAME_WAIT,
      );
    } finally {
      await scene.unmount();
    }
  }, 30_000);

  it("is not the attention '...' or 'zzz' emote, so it never reads as waiting on you", async () => {
    const scene = await mount([LEAD, sub("s1", "lead")]);
    try {
      await scene.frames(2);
      scene.clock.now = WORKING_MS;
      await vi.waitFor(
        () => expect(drawnSprites(familyOf(scene, "s1"))).toHaveLength(1),
        FRAME_WAIT,
      );
      const wait = drawnSprites(familyOf(scene, "s1"))[0] as Sprite;
      for (const attention of ["...", "zzz"] as const) {
        const emote = emoteMaterial(attention);
        // A different material, and not the same picture in a new material either.
        expect(wait.material === emote, `material is the "${attention}" emote`).toBe(false);
        expect(wait.material.map === emote.map, `texture is the "${attention}" emote`).toBe(false);
      }
    } finally {
      await scene.unmount();
    }
  }, 30_000);
});

describe("reduced motion", () => {
  it("puts a walking bot at its spot at once, with no hop", async () => {
    const scene = await mount([LEAD, sub("s1", "lead")], { reducedMotion: true });
    try {
      await scene.frames(2);
      scene.clock.now = 1000; // 40% through the walk out
      await vi.waitFor(() => expect(scene.shown("s1")).toBe(true), FRAME_WAIT);
      await scene.frames(3);
      const spot = workSpot(0, 1);
      const p = scene.bot("s1")?.position;
      expect(p?.y).toBe(0);
      expect(p?.x).toBeCloseTo(Math.sin(spot.angle) * spot.radius, 5);
      expect(p?.z).toBeCloseTo(Math.cos(spot.angle) * spot.radius, 5);
    } finally {
      await scene.unmount();
    }
  }, 30_000);

  it("puts a returning bot at the door at once, and does not fade it", async () => {
    const scene = await mount([LEAD, sub("s1", "lead")], { reducedMotion: true });
    try {
      await scene.frames(2);
      scene.clock.now = WORKING_MS;
      await vi.waitFor(() => expect(scene.shown("s1")).toBe(true), FRAME_WAIT);
      scene.set([LEAD, sub("s1", "lead", { finishedAt: T })]);
      await scene.frames(3);

      scene.clock.now = WORKING_MS + 1000; // 40% of the way home
      await scene.frames(3);
      const spot = workSpot(0, 1);
      const door = handoverRadius(0);
      const at = scene.bot("s1")?.position;
      expect(at?.y).toBe(0);
      expect(at?.x).toBeCloseTo(Math.sin(spot.angle) * door, 5);
      expect(at?.z).toBeCloseTo(Math.cos(spot.angle) * door, 5);

      // Half way through the fade it is still solid, then it is gone.
      scene.clock.now = WORKING_MS + RETURN_MS + HAND_OVER_MS + FADE_MS / 2;
      await scene.frames(3);
      expect(scene.shown("s1")).toBe(true);
      const shell = materialsOf(scene.bot("s1") as Object3D)[ROLES.indexOf("shell")];
      expect(shell?.transparent).toBe(false);

      scene.clock.now = WORKING_MS + RETURN_MS + HAND_OVER_MS + FADE_MS + 100;
      await vi.waitFor(() => expect(scene.shown("s1")).toBe(false), FRAME_WAIT);
    } finally {
      await scene.unmount();
    }
  }, 30_000);
});

describe("the N deeper pill", () => {
  it("counts the running subagents too deep for a bot, on the generation 2 bot that owns them", async () => {
    // lead > a1 > b1 > c1                (one deep, owned by b1)
    // lead > a2 > b2 > c2 > d2           (two deep, owned by b2)
    const agents = [
      LEAD,
      sub("a1", "lead"),
      sub("b1", "a1"),
      sub("c1", "b1"),
      sub("a2", "lead"),
      sub("b2", "a2"),
      sub("c2", "b2"),
      sub("d2", "c2"),
    ];
    const scene = await mount(agents);
    try {
      await scene.frames(2);
      scene.clock.now = WORKING_MS;
      await vi.waitFor(() => expect(scene.shown("b1")).toBe(true), FRAME_WAIT);
      await vi.waitFor(() => expect(scene.shown("b2")).toBe(true), FRAME_WAIT);

      const one = pillMaterial("1 deeper");
      const two = pillMaterial("2 deeper");
      await vi.waitFor(() => expect(scene.spritesOf([one])).toHaveLength(1), FRAME_WAIT);
      expect(scene.spritesOf([two])).toHaveLength(1);
      // Each count stands by its own owner.
      const near = (pill: Sprite, owner: string) =>
        flatDistance(scene.at(pill), scene.at(scene.bot(owner) as Object3D));
      const [first, second] = [scene.spritesOf([one])[0], scene.spritesOf([two])[0]] as Sprite[];
      if (first === undefined || second === undefined) throw new Error("A pill is missing");
      expect(near(first, "b1")).toBeLessThan(1.6);
      expect(near(second, "b2")).toBeLessThan(1.6);
      expect(near(first, "b1")).toBeLessThan(near(first, "b2"));
      expect(near(second, "b2")).toBeLessThan(near(second, "b1"));
      // None of the deep subagents has a bot of its own.
      for (const id of ["c1", "c2", "d2"]) expect(scene.bot(id), id).toBeUndefined();
    } finally {
      await scene.unmount();
    }
  }, 30_000);
});

describe("a crew bot that needs you or is in trouble", () => {
  it("raises its palm or wears the warning outline, and keeps its own suit", async () => {
    const scene = await mount(
      [
        LEAD,
        sub("asks", "lead"),
        sub("fails", "lead", { consecutiveToolFailures: 3 }),
        sub("plain", "lead"),
      ],
      { needsYou: ["asks"] },
    );
    try {
      await scene.frames(2);
      scene.clock.now = WORKING_MS;
      const bot = (id: string) => scene.bot(id) as Object3D;
      const ring = (id: string) =>
        bot(id).children.some(
          (o) => (o as Mesh).geometry?.type === "RingGeometry" && o.visible === true,
        );
      for (const id of ["asks", "fails", "plain"]) {
        await vi.waitFor(() => expect(scene.shown(id), id).toBe(true), FRAME_WAIT);
      }
      await vi.waitFor(() => expect(raisesPalm(bot("asks"))).toBe(true), FRAME_WAIT);
      await vi.waitFor(() => expect(showsTrouble(bot("fails"))).toBe(true), FRAME_WAIT);
      expect([ring("asks"), ring("fails"), ring("plain")]).toEqual([true, false, false]);
      expect([showsTrouble(bot("asks")), raisesPalm(bot("fails"))]).toEqual([false, false]);
      expect([showsTrouble(bot("plain")), raisesPalm(bot("plain"))]).toEqual([false, false]);
      // All three are of one type, so they share a suit whatever they signal.
      const suit = ROLES.indexOf("suit");
      const suits = ["asks", "fails", "plain"].map((id) => materialsOf(bot(id))[suit]);
      expect(new Set(suits).size).toBe(1);
    } finally {
      await scene.unmount();
    }
  }, 30_000);
});
