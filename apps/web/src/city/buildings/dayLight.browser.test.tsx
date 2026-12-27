import { Canvas, type RootState } from "@react-three/fiber";
import { act } from "react";
import { AdditiveBlending, Color, InstancedMesh, Matrix4, MeshBasicMaterial, Vector3 } from "three";
import { afterEach, describe, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";
import {
  cityPaletteFromTokens,
  resolveTokens,
  type ThemeMode,
} from "../../themes/core/contract.ts";
import { themeController } from "../../themes/core/index.ts";
import { CITY_LAYOUT } from "../layout/index.ts";
import { emissiveLevel } from "../lighting/emissive.ts";
import { CityScene } from "./CityScene.tsx";
import { setSharedEmissiveLevel } from "./materials.ts";
import { DARK_PANE, doorThreshold, windowSites } from "./parts.ts";

// #670: by day some windows of each building and the light at its door are on, dimmer than at
// night, and the street lamps are off. At dusk more windows and the lamps come on.

let state: RootState | undefined;
afterEach(() => {
  state = undefined;
  setSharedEmissiveLevel(1);
});

/** One drawn instance that gives its own light: where it is, and how much it shows. */
interface Lit {
  at: Vector3;
  light: number;
  /** Laid over what is behind it, as halos and pools are, and unseen where it is black. */
  added: boolean;
}

const luminance = ({ r, g, b }: Color) => 0.2126 * r + 0.7152 * g + 0.0722 * b;

/** Every unlit-material instance of the city, with its color as drawn. */
function glowing(s: RootState): Lit[] {
  const out: Lit[] = [];
  const matrix = new Matrix4();
  s.scene.traverse((object) => {
    if (!(object instanceof InstancedMesh)) return;
    const material = object.material;
    if (!(material instanceof MeshBasicMaterial)) return;
    for (let i = 0; i < object.count; i++) {
      object.getMatrixAt(i, matrix);
      const color = new Color(1, 1, 1);
      if (object.instanceColor) object.getColorAt(i, color);
      color.multiply(material.color);
      out.push({
        at: new Vector3().setFromMatrixPosition(matrix),
        light: luminance(color),
        added: material.blending === AdditiveBlending,
      });
    }
  });
  return out;
}

/** The city of a theme as the clock shows it, its window panes in site order. */
async function city(theme: (typeof themeController.themes)[number], mode: ThemeMode) {
  setSharedEmissiveLevel(emissiveLevel(mode === "day" ? 0 : 1));
  const palette = cityPaletteFromTokens(resolveTokens(theme, mode));
  const view = await render(
    <Canvas
      frameloop="never"
      onCreated={(s) => {
        state = s;
      }}
    >
      <CityScene palette={palette} />
    </Canvas>,
  );
  await vi.waitFor(() => expect(state?.scene.getObjectByName("halos")).toBeDefined());
  await new Promise((r) => setTimeout(r, 200));
  const s = state as RootState;
  const panes = s.scene
    .getObjectByName("buildings")
    ?.children.find((o) => o instanceof InstancedMesh) as InstancedMesh;
  const material = panes.material as MeshBasicMaterial;
  // What a dark pane shows under this light: a window is lit where it shows far more.
  const dark = luminance(new Color("#2c3f5e").multiply(material.color));
  const windows = windowSites(CITY_LAYOUT).map((site, i) => {
    const color = new Color();
    panes.getColorAt(i, color);
    const light = luminance(color.multiply(material.color));
    return { area: site.areaId, lit: light > dark * 2.5, light };
  });
  const all = glowing(s);
  await view.unmount();
  state = undefined;
  return { windows, all, pole: luminance(new Color(palette.lampPole)) };
}

const lamps = [
  ...CITY_LAYOUT.props.lamps,
  ...CITY_LAYOUT.breakSites.flatMap(({ props }) => props.filter((p) => p.kind === "lamp")),
];
const near = (at: Vector3, { x, z }: { x: number; z: number }, within: number) =>
  Math.hypot(at.x - x, at.z - z) < within;

describe.each(themeController.themes.map((theme) => [theme.id, theme] as const))(
  "the %s city by day and by night",
  (_, theme) => {
    it("has lit windows by day on every building, fewer and dimmer than at night", async () => {
      const day = await city(theme, "day");
      const night = await city(theme, "night");
      for (const area of new Set(day.windows.map((w) => w.area))) {
        const byDay = day.windows.filter((w) => w.area === area && w.lit);
        const byNight = night.windows.filter((w) => w.area === area && w.lit);
        expect(byDay.length, `${area} by day`).toBeGreaterThan(0);
        expect(byDay.length, `${area} by day`).toBeLessThan(byNight.length);
      }
      day.windows.forEach((w, i) => {
        if (w.lit) expect(w.light).toBeLessThan(night.windows[i]?.light as number);
      });
    });

    it("lights every door by day, dimmer than at night", async () => {
      const day = await city(theme, "day");
      const night = await city(theme, "night");
      for (const area of CITY_LAYOUT.areas) {
        const step = doorThreshold(area);
        const total = (lit: Lit[]) =>
          lit
            .filter((g) => g.added && near(g.at, step, 1.2) && g.at.y < 1)
            .reduce((sum, g) => sum + g.light, 0);
        // Clearly on, and not the faint trace that the lamps' own day level left.
        expect(total(day.all), `${area.id}'s door by day`).toBeGreaterThan(total(night.all) * 0.3);
        expect(total(day.all), `${area.id}'s door by day`).toBeLessThan(total(night.all) * 0.8);
      }
    });

    it("lights no street lamp by day, and every one at night", async () => {
      const day = await city(theme, "day");
      const night = await city(theme, "night");
      for (const lamp of lamps) {
        const at = (lit: Lit[]) => lit.filter((g) => near(g.at, lamp, 0.1));
        const day_ = at(day.all);
        const night_ = at(night.all);
        const head = (lit: Lit[]) => lit.filter((g) => !g.added && g.at.y > 1.5);
        const around = (lit: Lit[]) => lit.filter((g) => g.added);
        expect(head(day_)).toHaveLength(1);
        // Its halo and its pool.
        expect(around(day_)).toHaveLength(2);
        expect(around(day_).map((g) => g.light)).toEqual([0, 0]);
        // Unlit glass, about as dark as its pole.
        expect(head(day_)[0]?.light).toBeLessThanOrEqual(day.pole * 2);
        for (const g of around(night_)) expect(g.light).toBeGreaterThan(0);
        expect(head(night_)[0]?.light).toBeGreaterThan(head(day_)[0]?.light as number);
      }
    });
  },
);

it("brings the evening's windows, halos and pools up on the meshes of the day", async () => {
  const theme = themeController.themes[0] as (typeof themeController.themes)[number];
  const palette = cityPaletteFromTokens(resolveTokens(theme, "day"));
  setSharedEmissiveLevel(emissiveLevel(0));
  await render(
    <Canvas
      frameloop="never"
      onCreated={(s) => {
        state = s;
      }}
    >
      <CityScene palette={palette} />
    </Canvas>,
  );
  await vi.waitFor(() => expect(state?.scene.getObjectByName("halos")).toBeDefined());
  await new Promise((r) => setTimeout(r, 200));
  const s = state as RootState;
  const meshes = () => {
    const out: InstancedMesh[] = [];
    s.scene.traverse((o) => {
      if (o instanceof InstancedMesh) out.push(o);
    });
    return out;
  };
  const before = meshes();
  const panes = s.scene
    .getObjectByName("buildings")
    ?.children.find((o) => o instanceof InstancedMesh) as InstancedMesh;
  const sites = windowSites(CITY_LAYOUT);
  const dark = luminance(new Color(DARK_PANE));
  const evening = sites.findIndex(
    ({ byDay, color }) => !byDay && luminance(new Color(color)) > dark * 2.5,
  );
  const lamp = lamps[0] as (typeof lamps)[number];
  const look = () => {
    const pane = new Color();
    panes.getColorAt(evening, pane);
    const around = glowing(s).filter((g) => g.added && near(g.at, lamp, 0.1));
    return {
      pane: luminance(pane),
      halo: around.find((g) => g.at.y > 1)?.light as number,
      pool: around.find((g) => g.at.y < 1)?.light as number,
    };
  };
  let last = look();
  expect(last).toMatchObject({ halo: 0, pool: 0 });
  for (const nightness of [0.3, 0.6, 1]) {
    await act(async () => setSharedEmissiveLevel(emissiveLevel(nightness)));
    const now = look();
    expect(now.pane, `the pane at ${nightness}`).toBeGreaterThan(last.pane);
    expect(now.halo, `the halo at ${nightness}`).toBeGreaterThan(last.halo);
    expect(now.pool, `the pool at ${nightness}`).toBeGreaterThan(last.pool);
    last = now;
  }
  const after = meshes();
  expect(after).toHaveLength(before.length);
  after.forEach((mesh, i) => {
    expect(mesh).toBe(before[i]);
  });
});
