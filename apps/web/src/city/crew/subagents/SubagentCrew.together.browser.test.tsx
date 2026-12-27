import { describe, expect, it, vi } from "vitest";
import { EVERY_POSE, pixelsOf, screenOf, shared } from "../../../../test/city/layout/drawnRobot.ts";
import { agentScale } from "../../agents/scale.ts";
import { CITY_LAYOUT, type WorkstationSlot } from "../../layout/index.ts";
import { handoverRadius } from "./spots.ts";
import { FRAME_WAIT, LEAD, mount, sub, T, WORKING_MS } from "./testScene.tsx";

// M11.16: helpers that finish together under reduced motion don't land on each other.

// An edge may brush: under a twentieth of a helper's 1,843 pixels, tools and palm counted.
const BRUSH = 90;
const IDS = ["s1", "s2", "s3"] as const;

describe("SubagentCrew, finishing together under reduced motion", () => {
  it("stands them beside each other, near their parent", { timeout: 60_000 }, async () => {
    const slot = CITY_LAYOUT.slots[0] as WorkstationSlot;
    const scene = await mount([LEAD, ...IDS.map((id) => sub(id, "lead"))], {
      anchor: [slot.x, 0, slot.z],
      reducedMotion: true,
    });
    try {
      await scene.frames(2);
      scene.clock.now = WORKING_MS;
      await vi.waitFor(() => expect(IDS.every((id) => scene.shown(id))).toBe(true), FRAME_WAIT);
      scene.set([LEAD, ...IDS.map((id) => sub(id, "lead", { finishedAt: T }))]);
      await scene.frames(3);

      const bots = IDS.map((id) => {
        const bot = scene.bot(id);
        if (!bot) throw new Error(`No bot for ${id}`);
        const { x, z } = scene.at(bot);
        return { id, x, z, heading: bot.rotation.y };
      });
      const pixels = (heading: number) =>
        pixelsOf(heading, EVERY_POSE, "pip", agentScale("subagent"));
      const covering = bots.flatMap((a, index) =>
        bots.slice(index + 1).flatMap((b) => {
          const from = screenOf(a.x, a.z);
          const to = screenOf(b.x, b.z);
          const px = shared(pixels(a.heading), pixels(b.heading), to.x - from.x, to.y - from.y);
          return px > BRUSH ? [`${a.id}/${b.id}: ${px} px`] : [];
        }),
      );
      expect(covering).toEqual([]);
      for (const bot of bots) {
        const away = Math.hypot(bot.x - slot.x, bot.z - slot.z);
        expect(away, bot.id).toBeGreaterThanOrEqual(handoverRadius(0) - 0.01);
        expect(away, bot.id).toBeLessThan(4);
      }
      // Nobody stands on the parent either (M11.24): each of several hands over a little farther
      // out than one alone does, still within reach.
      const parent = pixelsOf(slot.facing, [{}], "courier", 1);
      const home = screenOf(slot.x, slot.z);
      for (const bot of bots) {
        const to = screenOf(bot.x, bot.z);
        const standing = pixelsOf(bot.heading, [{}], "pip", agentScale("subagent"));
        const px = shared(parent, standing, to.x - home.x, to.y - home.y);
        expect(px, `${bot.id} on the parent`).toBeLessThanOrEqual(BRUSH);
      }
      const first = bots[0] as (typeof bots)[number];
      // M11.35: at some desks the first one's place moved out a little, to be seen whole.
      expect(Math.hypot(first.x - slot.x, first.z - slot.z)).toBeLessThan(1.7);
    } finally {
      await scene.unmount();
    }
  });
});
