import type { RootState } from "@react-three/fiber";
import { Canvas } from "@react-three/fiber";
import { type Object3D, type SkinnedMesh, Vector3 } from "three";
import { expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";
import { THEMES, ThemedCity, themeController } from "../../../themes/core/index.ts";
import { createLightingController } from "../../lighting/controller.ts";
import { DayNightLighting } from "../../lighting/index.ts";
import { AgentsLayer } from "../AgentsLayer.tsx";
import { projectColor } from "../identity.ts";
import type { AgentView } from "../types.ts";
import { ROLES } from "./geometry.ts";
import { materialsOf } from "./testRobot.ts";

// A robot has to stand out from the street at a glance: its pale shell at night, its dark
// outline by day. Measured on the drawn picture, at the size of the desktop view.

const WIDTH = 1440;
const HEIGHT = 900;

const spot = (id: string, x: number, z: number, over: Partial<AgentView> = {}): AgentView => ({
  id,
  kind: "session",
  activity: "idle",
  placement: { x, y: 0, z, heading: Math.PI / 4 },
  ...over,
});
const AGENTS: AgentView[] = [
  spot("courier", 3, 9),
  spot("pip", 9, 3, { kind: "subagent" }),
  spot("asking", 0, 14, { attention: { level: "needs_you", kind: "permission" } }),
];
const noLabels = () => {};
// Two projects, so two suits: the helper wears the second, the lighter and the harder by day.
for (const id of ["first", "second"]) projectColor(id);
const projectOf = (id: string) => (id === "pip" ? "second" : "first");

const channel = (value: number) => {
  const c = value / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
};
const luminance = (p: Uint8Array, at: number) =>
  0.2126 * channel(p[at] as number) +
  0.7152 * channel(p[at + 1] as number) +
  0.0722 * channel(p[at + 2] as number);
const contrast = (a: number, b: number) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);

it.each(
  THEMES.flatMap(({ id }) => [
    { theme: id, light: "day", hour: 12 },
    { theme: id, light: "night", hour: 0 },
  ]),
)(
  "stands out from the ground in $theme by $light",
  async ({ theme: themeId, hour }) => {
    // The lights read the page's own controller, so the paving has to as well.
    const theme = themeController;
    const before = theme.theme().id;
    theme.setTheme(themeId);
    const lighting = createLightingController({
      theme,
      now: () => Date.UTC(2026, 11, 23, hour),
      timeZone: "UTC",
    });
    let get: (() => RootState) | undefined;
    const view = await render(
      <div style={{ width: WIDTH, height: HEIGHT }}>
        <Canvas
          dpr={1}
          frameloop="demand"
          onCreated={(state) => {
            get = state.get;
          }}
        >
          <ThemedCity controller={theme} />
          <DayNightLighting controller={lighting} start={false} />
          <AgentsLayer agents={AGENTS} projectOf={projectOf} reducedMotion onLabels={noLabels} />
        </Canvas>
      </div>,
    );
    await page.viewport(WIDTH, HEIGHT);
    try {
      await vi.waitFor(() => expect(get?.().gl.info.render.frame ?? 0).toBeGreaterThan(1), {
        timeout: 10_000,
      });
      const { gl, scene, camera } = (get as () => RootState)();
      const picture = () => {
        gl.render(scene, camera);
        const c = gl.getContext();
        const pixels = new Uint8Array(WIDTH * HEIGHT * 4);
        c.readPixels(0, 0, WIDTH, HEIGHT, c.RGBA, c.UNSIGNED_BYTE, pixels);
        return pixels;
      };
      const drawn = picture();
      const bots = new Map<string, Object3D>();
      scene.traverse((o) => {
        const id = o.userData.agentId;
        if (typeof id === "string" && !bots.has(id)) bots.set(id, o);
      });
      expect(bots.size).toBe(AGENTS.length);
      for (const bot of bots.values()) bot.visible = false;
      const empty = picture();
      for (const { id, placement, kind } of AGENTS) {
        const scale = kind === "session" ? 1 : 2 / 3;
        const seen = new Vector3(placement.x, 0, placement.z).project(camera);
        const footX = Math.round(((seen.x + 1) * WIDTH) / 2);
        const footY = Math.round(((seen.y + 1) * HEIGHT) / 2);
        const edges: number[] = [];
        // The raised arm covers one side of the helmet.
        const sides = id === "asking" ? [1] : [1, -1];
        // Across the helmet, as the approved mockup was measured: a third of the robot, and where
        // the eye finds it. The dark joints lower down have no such edge at night by design.
        for (let y = footY + Math.round(46 * scale); y < footY + Math.round(70 * scale); y++) {
          const changed = (x: number) => {
            const at = (y * WIDTH + x) * 4;
            return [0, 1, 2].some(
              (i) => Math.abs((drawn[at + i] as number) - (empty[at + i] as number)) > 12,
            );
          };
          for (const step of sides) {
            let x = footX - step * Math.round(55 * scale);
            const stop = footX;
            while (x !== stop && !changed(x)) x += step;
            if (x === stop) continue;
            // The outline and the first of the shell behind it. The eyes begin further in.
            const ground = luminance(empty, (y * WIDTH + x - step) * 4);
            let best = 0;
            for (let i = 0; i < Math.round(7 * scale); i++) {
              const at = (y * WIDTH + x + step * i) * 4;
              best = Math.max(best, contrast(luminance(drawn, at), ground));
            }
            edges.push(best);
          }
        }
        expect(edges.length, `${id}: rows found`).toBeGreaterThan(20 * scale * sides.length);
        const share = edges.filter((ratio) => ratio >= 3).length / edges.length;
        expect.soft(share, `${id}: share of the edge at 3:1`).toBeGreaterThanOrEqual(0.8);
      }
    } finally {
      await view.unmount();
      theme.setTheme(before);
    }
  },
  30_000,
);

// M11.30: people are the brightest thing in the city at night, after a request.
it.each(THEMES.map(({ id }) => ({ theme: id })))(
  "has a near white shell, 7 to 1 against the ground, in $theme by night",
  async ({ theme: themeId }) => {
    const theme = themeController;
    const before = theme.theme().id;
    theme.setTheme(themeId);
    const lighting = createLightingController({
      theme,
      now: () => Date.UTC(2026, 11, 23, 0),
      timeZone: "UTC",
    });
    let get: (() => RootState) | undefined;
    const view = await render(
      <div style={{ width: WIDTH, height: HEIGHT }}>
        <Canvas
          dpr={1}
          frameloop="demand"
          onCreated={(state) => {
            get = state.get;
          }}
        >
          <ThemedCity controller={theme} />
          <DayNightLighting controller={lighting} start={false} />
          <AgentsLayer agents={AGENTS.slice(0, 1)} reducedMotion onLabels={noLabels} />
        </Canvas>
      </div>,
    );
    await page.viewport(WIDTH, HEIGHT);
    try {
      await vi.waitFor(() => expect(get?.().gl.info.render.frame ?? 0).toBeGreaterThan(1), {
        timeout: 10_000,
      });
      const { gl, scene, camera } = (get as () => RootState)();
      const picture = () => {
        gl.render(scene, camera);
        const c = gl.getContext();
        const pixels = new Uint8Array(WIDTH * HEIGHT * 4);
        c.readPixels(0, 0, WIDTH, HEIGHT, c.RGBA, c.UNSIGNED_BYTE, pixels);
        return pixels;
      };
      let bot: Object3D | undefined;
      scene.traverse((o) => {
        if (o.userData.agentId === "courier") bot = o;
      });
      if (!bot) throw new Error("no courier");
      // Only the shell: the suit, the eyes and the outlines are left out.
      const materials = materialsOf(bot);
      const hidden = materials[ROLES.indexOf("shell")]?.clone();
      if (!hidden) throw new Error("no shell");
      hidden.visible = false;
      const robot = bot.getObjectByProperty("isSkinnedMesh", true) as SkinnedMesh;
      robot.material = materials.map((m, i) => (i === ROLES.indexOf("shell") ? m : hidden));
      const drawn = picture();
      bot.visible = false;
      const empty = picture();
      const seen = new Vector3(3, 0, 9).project(camera);
      const footX = Math.round(((seen.x + 1) * WIDTH) / 2);
      const footY = Math.round(((seen.y + 1) * HEIGHT) / 2);
      const ratios: number[] = [];
      for (let y = footY + 46; y < footY + 70; y++)
        for (let x = footX - 30; x <= footX + 30; x++) {
          const at = (y * WIDTH + x) * 4;
          if (
            [0, 1, 2].every(
              (i) => Math.abs((drawn[at + i] as number) - (empty[at + i] as number)) <= 12,
            )
          )
            continue;
          ratios.push(contrast(luminance(drawn, at), luminance(empty, at)));
        }
      expect(ratios.length).toBeGreaterThan(300);
      // Half of what the helmet shows is its face, which stays dark: the upper third is enamel.
      ratios.sort((a, b) => b - a);
      expect(ratios[Math.floor(ratios.length / 3)]).toBeGreaterThanOrEqual(7);
      // And the face is dark: some of it is near the ground's own light.
      expect(ratios.at(Math.floor(ratios.length * 0.9))).toBeLessThan(3);
    } finally {
      await view.unmount();
      theme.setTheme(before);
    }
  },
  30_000,
);
