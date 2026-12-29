import { Canvas, type RootState } from "@react-three/fiber";
import {
  type Group,
  type InstancedMesh,
  type MeshBasicMaterial,
  type Object3D,
  Raycaster,
  Vector3,
} from "three";
import { afterEach, describe, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";
import { cityPaletteFromTokens, resolveTokens } from "../../themes/core/contract.ts";
import { THEMES } from "../../themes/core/themes.ts";
import { CITY_LAYOUT } from "../layout/index.ts";
import { CityScene } from "./CityScene.tsx";
import type { CityPalette } from "./palette.ts";

// M9.02: the bar and smoke corner props render instanced in every theme. Assumed API: CityScene
// draws a group named "break-props" holding InstancedMesh children, colored by the palette keys
// barCounter, barStool and smokeBench.

let state: RootState | undefined;
afterEach(() => {
  state = undefined;
  vi.restoreAllMocks();
});

function Scene({ palette }: { palette: CityPalette }) {
  return (
    <div style={{ width: 320, height: 240 }}>
      <Canvas
        onCreated={(s) => {
          state = s;
        }}
      >
        <CityScene palette={palette} />
      </Canvas>
    </div>
  );
}

function breakMeshes(): InstancedMesh[] {
  const group = state?.scene.getObjectByName("break-props") as Group | undefined;
  if (!group) throw new Error("no break-props group in the scene");
  return group.children.filter((c) => (c as InstancedMesh).isInstancedMesh) as InstancedMesh[];
}

describe("break props", () => {
  for (const theme of THEMES) {
    it(`renders the bar and smoke corner props in ${theme.id} without errors`, async () => {
      const errors = vi.spyOn(console, "error").mockImplementation(() => {});
      const palette = cityPaletteFromTokens(resolveTokens(theme, "day"));
      await render(<Scene palette={palette} />);
      await vi.waitFor(() => expect(state).toBeDefined());
      await new Promise((r) => setTimeout(r, 200)); // let a few frames render

      const meshes = breakMeshes();
      const propCount = CITY_LAYOUT.breakSites.reduce((n, s) => n + s.props.length, 0);
      expect(propCount).toBeGreaterThan(0);
      for (const m of meshes) expect(m.count).toBeGreaterThan(0);
      expect(meshes.reduce((n, m) => n + m.count, 0)).toBeGreaterThanOrEqual(propCount);

      const colors = new Set(
        meshes.map((m) => (m.material as MeshBasicMaterial).color.getHexString()),
      );
      const p = palette as unknown as Record<string, string>;
      for (const key of ["barCounter", "barStool", "smokeBench"]) {
        expect(colors, `${theme.id} ${key}`).toContain((p[key] ?? "").slice(1).toLowerCase());
      }
      expect(errors).not.toHaveBeenCalled();
    });
  }
});

// M11.45: whoever takes a break is seen whole. Nothing of their corner stands between the camera
// and their feet, their body or the ring under them.
describe("a place to take a break", () => {
  /** How far out the ring is drawn: the quiet one, and the solid part of a request's. */
  const RINGS = [1.2, 1.32, 1.46];

  async function hidden(site: "smoke" | "bar", rings: readonly number[] = RINGS) {
    await render(<Scene palette={cityPaletteFromTokens(resolveTokens(THEMES[0], "day"))} />);
    await vi.waitFor(() => expect(state?.scene.getObjectByName("break-props")).toBeDefined());
    await new Promise((r) => setTimeout(r, 200));
    const s = state as RootState;
    const props = [
      ...(s.scene.getObjectByName("break-props") as Object3D).children,
      ...(s.scene.getObjectByName("scenery") as Object3D).children,
    ];
    // The city's own view, every ray to the camera runs the same way.
    s.camera.updateMatrixWorld();
    const toCamera = s.camera.getWorldDirection(new Vector3()).negate();
    const ray = new Raycaster();
    const spots = CITY_LAYOUT.breakSites.find(({ id }) => id === site)?.spots ?? [];
    expect(spots.length).toBeGreaterThan(0);
    return spots.flatMap((spot) => {
      let cut = 0;
      for (let turn = 0; turn < 72; turn++) {
        const angle = (turn / 72) * Math.PI * 2;
        const around = (radius: number, y: number) =>
          new Vector3(spot.x + radius * Math.sin(angle), y, spot.z + radius * Math.cos(angle));
        const points = [
          ...rings.map((radius) => around(radius, 0.1)),
          // Boots and body.
          ...[0.1, 0.4, 0.8, 1.2].map((y) => around(0.35, y)),
        ];
        for (const point of points) {
          ray.set(point, toCamera);
          if (ray.intersectObjects(props, false).length > 0) cut++;
        }
      }
      return cut === 0 ? [] : [`${spot.id}: ${cut}`];
    });
  }

  it("has nothing in front of anyone at the smoke corner", async () => {
    expect(await hidden("smoke")).toEqual([]);
  });

  // Their stools and the counter are beside them, inside the ring, which so runs under those.
  it("has nothing in front of anyone's feet or body at the bar", async () => {
    expect(await hidden("bar", [])).toEqual([]);
  });
});
