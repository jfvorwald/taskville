import { Canvas, type RootState } from "@react-three/fiber";
import { OrthographicCamera, Vector3 } from "three";
import { expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";
import { cityPaletteFromTokens, resolveTokens, themeController } from "../../themes/core/index.ts";
import { CityScene } from "../buildings/CityScene.tsx";
import { CITY_LAYOUT } from "./index.ts";

// M11.16: the place signs step aside for the workstations, so moving a slot can push a sign onto
// another building. Each stands where it did before the slots were spread out.

const WIDTH = 1440;
const HEIGHT = 900;
/** The sign's centre and lower edge at 7fd63989, in the default desktop view. */
const PLACES: Record<string, readonly [x: number, y: number]> = {
  dispatch: [840, 151.4],
  workshop: [897.9, 189.6],
  test_lab: [364.3, 376.2],
  review: [1075.7, 328.6],
  security: [720, 788.1],
  archives: [542.1, 236],
};
const NEAR = 4;

it("keeps every place sign by its own building", { timeout: 30_000 }, async () => {
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  const palette = cityPaletteFromTokens(resolveTokens(themeController.theme(), "day"));
  let sceneState: (() => RootState) | undefined;
  await page.viewport(WIDTH, HEIGHT);
  const view = await render(
    <div style={{ position: "fixed", inset: 0 }}>
      <Canvas dpr={1} onCreated={({ get }) => (sceneState = get)}>
        <CityScene layout={CITY_LAYOUT} palette={palette} />
      </Canvas>
    </div>,
  );
  try {
    const signs = () =>
      CITY_LAYOUT.areas.map(({ id, name }) => {
        const element = page.getByText(name, { exact: true }).element() as HTMLElement;
        if (element.hidden) throw new Error(`${name} has no sign`);
        const { left, right, bottom } = element.getBoundingClientRect();
        return { id, x: (left + right) / 2, y: bottom };
      });
    let camera: OrthographicCamera | undefined;
    await vi.waitFor(
      async () => {
        const state = sceneState?.();
        expect(state?.size.width).toBe(WIDTH);
        camera = state?.camera as OrthographicCamera;
        expect(camera).toBeInstanceOf(OrthographicCamera);
        await document.fonts.ready;
        signs();
      },
      { timeout: 10_000 },
    );
    await new Promise((resolve) => setTimeout(resolve, 300));
    const found = signs();
    // Where each building's middle is drawn, halfway up.
    const middles = CITY_LAYOUT.areas.map(({ id, footprint, height }) => {
      const point = new Vector3(footprint.cx, height / 2, footprint.cz).project(
        camera as OrthographicCamera,
      );
      return { id, x: ((point.x + 1) * WIDTH) / 2, y: ((1 - point.y) * HEIGHT) / 2 };
    });
    for (const sign of found) {
      const nearest = [...middles].sort(
        (a, b) => Math.hypot(a.x - sign.x, a.y - sign.y) - Math.hypot(b.x - sign.x, b.y - sign.y),
      )[0];
      expect.soft(nearest?.id, `the building nearest the ${sign.id} sign`).toBe(sign.id);
      const [x, y] = PLACES[sign.id] ?? [0, 0];
      expect.soft(Math.hypot(sign.x - x, sign.y - y), `${sign.id} sign moved`).toBeLessThan(NEAR);
    }
  } finally {
    await view.unmount();
    await page.viewport(viewport.width, viewport.height);
  }
});
