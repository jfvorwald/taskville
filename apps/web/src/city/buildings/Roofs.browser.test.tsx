import type { RootState } from "@react-three/fiber";
import { Canvas } from "@react-three/fiber";
import { type Object3D, Vector3 } from "three";
import { expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";
import { ThemedCity, themeController } from "../../themes/core/index.ts";
import { AgentsLayer } from "../agents/AgentsLayer.tsx";
import { CITY_LAYOUT } from "../layout/index.ts";
import { createLightingController } from "../lighting/controller.ts";
import { DayNightLighting } from "../lighting/index.ts";
import { ROOF_THICKNESS } from "./parts.ts";

// M11.30: seen from above, a building's flat top is its lightest surface, not a hole in the city.
// Measured on the drawn picture, at the size of the desktop view.

const WIDTH = 1440;
const HEIGHT = 900;
const noLabels = () => {};
const AGENTS = [
  {
    id: "courier",
    kind: "session" as const,
    activity: "idle" as const,
    placement: { x: 3, y: 0, z: 9, heading: Math.PI / 4 },
  },
];

const channel = (value: number) => {
  const c = value / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
};
const luminance = (p: Uint8Array, at: number) =>
  0.2126 * channel(p[at] as number) +
  0.7152 * channel(p[at + 1] as number) +
  0.0722 * channel(p[at + 2] as number);
const contrast = (a: number, b: number) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
const median = (values: number[]) =>
  [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] as number;

const archives = CITY_LAYOUT.areas.find(({ id }) => id === "archives");
if (!archives) throw new Error("no archives");
const { cx, cz, halfX, halfZ } = archives.footprint;
const top = archives.height + ROOF_THICKNESS;
/** The wide outer top, between the rim and the raised panel, on the two near sides. */
const OUTER = [-0.6, 0, 0.6].flatMap((along) => [
  new Vector3(cx + halfX - 0.55, top + 0.04, cz + along),
  new Vector3(cx + along, top + 0.04, cz + halfZ - 0.55),
]);
const PANEL = [-0.5, 0, 0.5].map((along) => new Vector3(cx + along, top + 0.24, cz));
/** The two walls in view, between their bands and pilasters. */
const WALLS = [-1.65, -0.45, 0.45, 1.65].flatMap((along) =>
  [0.55, 1.9].flatMap((y) => [
    new Vector3(cx + along, y, cz + halfZ - 0.2),
    new Vector3(cx + halfX - 0.2, y, cz + along),
  ]),
);

it.each([
  { light: "day", hour: 12 },
  { light: "night", hour: 0 },
])("draws cyberpunk's roof tops lighter than its walls by $light", async ({ hour }) => {
  const theme = themeController;
  const before = theme.theme().id;
  theme.setTheme("cyberpunk");
  const lighting = createLightingController({
    theme,
    now: () => Date.UTC(2026, 11, 23, hour),
    timeZone: "UTC",
  });
  let get: (() => RootState) | undefined;
  const view = await render(
    <div style={{ width: WIDTH, height: HEIGHT }}>
      <Canvas dpr={1} frameloop="demand" onCreated={(state) => (get = state.get)}>
        <ThemedCity controller={theme} />
        <DayNightLighting controller={lighting} start={false} />
        <AgentsLayer agents={AGENTS} reducedMotion onLabels={noLabels} />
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
    const at = (world: Vector3) => {
      const seen = world.clone().project(camera);
      const x = Math.round(((seen.x + 1) * WIDTH) / 2);
      const y = Math.round(((seen.y + 1) * HEIGHT) / 2);
      return luminance(drawn, (y * WIDTH + x) * 4);
    };
    const outer = median(OUTER.map(at));
    const panel = median(PANEL.map(at));
    const wall = median(WALLS.map(at));
    expect(outer).toBeGreaterThan(wall * 1.5);
    // The raised panel in the middle is the darker of the two, and still no hole.
    expect(panel).toBeLessThan(outer * 0.85);
    expect(panel).toBeGreaterThan(wall);

    // A pale robot in front of a roof still stands out.
    let bot: Object3D | undefined;
    scene.traverse((o) => {
      if (o.userData.agentId === "courier") bot = o;
    });
    if (!bot) throw new Error("no courier");
    bot.visible = false;
    const empty = picture();
    const feet = new Vector3(3, 0, 9).project(camera);
    const footX = Math.round(((feet.x + 1) * WIDTH) / 2);
    const footY = Math.round(((feet.y + 1) * HEIGHT) / 2);
    const own: number[] = [];
    for (let y = footY + 46; y < footY + 70; y++)
      for (let x = footX - 30; x <= footX + 30; x++) {
        const i = (y * WIDTH + x) * 4;
        if (
          [0, 1, 2].some((c) => Math.abs((drawn[i + c] as number) - (empty[i + c] as number)) > 12)
        )
          own.push(luminance(drawn, i));
      }
    expect(own.length).toBeGreaterThan(300);
    own.sort((a, b) => b - a);
    const enamel = own[Math.floor(own.length / 3)] as number;
    expect(contrast(enamel, outer)).toBeGreaterThanOrEqual(3);
  } finally {
    await view.unmount();
    theme.setTheme(before);
  }
});
