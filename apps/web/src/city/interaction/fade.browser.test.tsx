import { Canvas, type RootState } from "@react-three/fiber";
import { type InstancedMesh, Matrix4, type Mesh, type Object3D, Vector3 } from "three";
import { describe, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";
import { cityPaletteFromTokens, resolveTokens } from "../../themes/core/contract.ts";
import { THEMES } from "../../themes/index.ts";
import { CityScene } from "../buildings/CityScene.tsx";
import type { CityPalette } from "../buildings/palette.ts";
import { windowSites } from "../buildings/parts.ts";
import { CITY_LAYOUT } from "../layout/index.ts";
import { createBuildingFader } from "./fade.ts";

let state: RootState | undefined;

function Scene({ palette }: { palette: CityPalette }) {
  return (
    <Canvas
      frameloop="never"
      onCreated={(s) => {
        state = s;
      }}
    >
      <CityScene palette={palette} />
    </Canvas>
  );
}

const sites = windowSites(CITY_LAYOUT);
const AREA = sites[0]?.areaId ?? "";

function buildings(): Object3D {
  const group = state?.scene.getObjectByName("buildings");
  if (!group) throw new Error("no buildings in the scene");
  return group;
}

function windows(): InstancedMesh {
  const mesh = buildings().children.find((o) => (o as InstancedMesh).isInstancedMesh === true);
  return mesh as InstancedMesh;
}

/** How many of the area's windows, and of everybody else's, are drawn at full size. */
function shown() {
  const matrix = new Matrix4();
  const scale = new Vector3();
  let own = 0;
  let others = 0;
  sites.forEach((site, i) => {
    windows().getMatrixAt(i, matrix);
    if (scale.setFromMatrixScale(matrix).x < 0.5) return;
    if (site.areaId === AREA) own++;
    else others++;
  });
  return { own, others };
}

const ownSites = sites.filter((s) => s.areaId === AREA).length;

describe("a theme change while a building is faded", () => {
  it("keeps its windows hidden, and shows them again once it is solid", async () => {
    const theme = THEMES[0];
    if (!theme) throw new Error("no theme");
    const day = cityPaletteFromTokens(resolveTokens(theme, "day"));
    const night = cityPaletteFromTokens(resolveTokens(theme, "night"));
    const screen = await render(<Scene palette={day} />);
    await vi.waitFor(() => expect(state?.scene.getObjectByName("buildings")).toBeDefined());

    const fader = createBuildingFader({ sites, seconds: 0 });
    fader.bind(buildings());
    fader.update(1, (id) => id === AREA);
    expect(shown()).toEqual({ own: 0, others: sites.length - ownSites });

    const before = windows();
    const { material } = before;
    await screen.rerender(<Scene palette={night} />);
    await vi.waitFor(() => expect(windows().material).not.toBe(material));
    // Only its material is new: a mesh built again would show every window.
    expect(windows()).toBe(before);
    // The next frame: the building is as faded as it was, so its windows stay hidden.
    fader.update(0.016, (id) => id === AREA);
    expect(shown()).toEqual({ own: 0, others: sites.length - ownSites });
    const body = buildings().getObjectByName(`building-${AREA}`)?.children[0] as Mesh;
    expect((body.material as { transparent: boolean }).transparent).toBe(true);

    fader.update(1, () => false);
    expect(shown()).toEqual({ own: ownSites, others: sites.length - ownSites });
    fader.dispose();
  });
});
