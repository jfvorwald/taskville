import { Canvas, type RootState } from "@react-three/fiber";
import {
  type Camera,
  type CanvasTexture,
  Color,
  DoubleSide,
  type InstancedMesh,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  NoToneMapping,
  type Object3D,
  Quaternion,
  Raycaster,
  Vector3,
} from "three";
import { afterEach, describe, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";
import { createBuildingFader } from "../interaction/fade.ts";
import { CITY_LAYOUT } from "../layout/index.ts";
import { DAY_EMISSIVE } from "../lighting/emissive.ts";
import { CityScene } from "./CityScene.tsx";
import { setGroundLightKey } from "./GroundLight.tsx";
import { Halos } from "./Halos.tsx";
import { setSharedEmissiveLevel, useCityMaterials } from "./materials.ts";
import { DEFAULT_CITY_PALETTE } from "./palette.ts";
import { doorThreshold, windowSites } from "./parts.ts";

// W1.05 (#549): the static city (ground, streets, plaza, buildings, windows, scenery, break props)
// on the demo layout with no agents draws in at most 25 calls (69 drawables today), and its objects
// do not recompute their matrices every frame. Per-building hover and fade (InteractionLayer) and
// theme switching must survive; their own tests cover that.

const MAX_CALLS = 25;

let state: RootState | undefined;
afterEach(() => {
  state = undefined;
  setSharedEmissiveLevel(1);
});

function Scene() {
  return (
    <div style={{ width: 320, height: 240 }}>
      {/* frameloop "never": nothing else renders, so the one render below is the only one counted. */}
      <Canvas
        frameloop="never"
        onCreated={(s) => {
          state = s;
        }}
      >
        <CityScene />
      </Canvas>
    </div>
  );
}

async function mountCity(): Promise<RootState> {
  await render(<Scene />);
  await vi.waitFor(() => expect(state).toBeDefined());
  const s = state as RootState;
  // Let React commit the whole city (effects, instance matrices) before drawing.
  await vi.waitFor(() => expect(s.scene.getObjectByName("city")).toBeDefined());
  await new Promise((r) => setTimeout(r, 200));
  return s;
}

describe("static city draw cost", () => {
  it(`draws the demo city with no agents in at most ${MAX_CALLS} calls`, async () => {
    const s = await mountCity();
    // renderer.info resets at the start of each render while autoReset is on, so after exactly one
    // render the counters hold that frame alone. The scene holds only the city (no agents).
    s.gl.info.autoReset = true;
    s.gl.render(s.scene, s.camera);
    expect(s.gl.info.render.calls).toBeGreaterThan(0); // something was drawn
    expect(s.gl.info.render.calls).toBeLessThanOrEqual(MAX_CALLS);
  });

  it("keeps matrixAutoUpdate off on every static object, with matrices already composed", async () => {
    const s = await mountCity();
    const city = s.scene.getObjectByName("city");
    if (!city) throw new Error("no city group");
    const auto: string[] = [];
    const stale: string[] = [];
    const expected = new Matrix4();
    city.traverse((o: Object3D) => {
      // The camera is moved by the rig, and lights are not part of the city drawables.
      if ((o as Camera).isCamera || (o as { isLight?: boolean }).isLight) return;
      const label = `${o.type}:${o.name || o.parent?.name || "?"}`;
      if (o.matrixAutoUpdate) auto.push(label);
      // With auto-update off nothing recomposes the matrix, so it must already match the transform.
      expected.compose(
        new Vector3().copy(o.position),
        new Quaternion().copy(o.quaternion),
        new Vector3().copy(o.scale),
      );
      if (!o.matrix.equals(expected)) stale.push(label);
    });
    const summary = (list: string[]) =>
      `${list.length}: ${[...new Set(list)].slice(0, 6).join(", ")}`;
    expect(summary(auto), "objects with matrixAutoUpdate on").toBe("0: ");
    expect(summary(stale), "objects whose matrix is not composed").toBe("0: ");
  });
});

const breakLamps = () =>
  CITY_LAYOUT.breakSites.flatMap((site) => site.props).filter(({ kind }) => kind === "lamp");

describe("ground light", () => {
  const smokeLamp = CITY_LAYOUT.breakSites
    .flatMap((site) => site.props)
    .find(({ kind }) => kind === "lamp");
  if (!smokeLamp) throw new Error("no lamp at the smoke corner");
  const lamps = [...CITY_LAYOUT.props.lamps, smokeLamp];

  it("pools light under every lamp, the smoke corner's too", async () => {
    const s = await mountCity();
    const pools = new Set<string>();
    const matrix = new Matrix4();
    const at = new Vector3();
    s.scene.getObjectByName("ground-light")?.traverse((o) => {
      const mesh = o as InstancedMesh;
      for (let i = 0; mesh.isInstancedMesh && i < mesh.count; i++) {
        mesh.getMatrixAt(i, matrix);
        at.setFromMatrixPosition(matrix);
        pools.add(`${at.x.toFixed(2)},${at.z.toFixed(2)}`);
      }
    });
    const dark = lamps
      .map(({ x, z }) => `${x.toFixed(2)},${z.toFixed(2)}`)
      .filter((key) => !pools.has(key));
    expect(dark).toEqual([]);
  });

  it("lays the shadow layer only where there is shadow, wherever the light stands", async () => {
    const s = await mountCity();
    const contact = s.scene.getObjectByName("ground-light")?.children[0] as Mesh;
    const canvas = ((contact.material as MeshBasicMaterial).map as CanvasTexture)
      .image as HTMLCanvasElement;
    const { minX, maxX, minZ, maxZ } = CITY_LAYOUT.bounds;
    const inBuilding = (x: number, z: number) =>
      CITY_LAYOUT.areas.some(
        ({ footprint: f }) => Math.abs(x - f.cx) < f.halfX && Math.abs(z - f.cz) < f.halfZ,
      );
    const check = () => {
      const { geometry } = contact;
      const at = geometry.getAttribute("position");
      // Four corners to a quad, the first and the last opposite each other.
      const quads = Array.from({ length: geometry.drawRange.count / 6 }, (_, i) => ({
        west: at.getX(i * 4),
        north: at.getZ(i * 4),
        east: at.getX(i * 4 + 3),
        south: at.getZ(i * 4 + 3),
      }));
      const drawn = quads.reduce((sum, q) => sum + (q.east - q.west) * (q.south - q.north), 0);
      expect(drawn / ((maxX - minX) * (maxZ - minZ))).toBeGreaterThan(0.05);
      expect(drawn / ((maxX - minX) * (maxZ - minZ))).toBeLessThan(0.5);
      const pixels = canvas.getContext("2d")?.getImageData(0, 0, canvas.width, canvas.height).data;
      if (!pixels) throw new Error("no shadow canvas");
      const bare: string[] = [];
      for (let py = 1; py < canvas.height; py += 3) {
        for (let px = 1; px < canvas.width; px += 3) {
          if ((pixels[(py * canvas.width + px) * 4 + 3] ?? 0) < 4) continue;
          const x = minX + ((px + 0.5) / canvas.width) * (maxX - minX);
          const z = minZ + ((py + 0.5) / canvas.height) * (maxZ - minZ);
          // Under a building nothing is seen.
          if (inBuilding(x, z)) continue;
          if (!quads.some((q) => x >= q.west && x <= q.east && z >= q.north && z <= q.south))
            bare.push(`${x.toFixed(2)},${z.toFixed(2)}`);
        }
      }
      expect(bare).toEqual([]);
    };
    check();
    // A low evening sun throws long shadows the other way.
    setGroundLightKey(s.scene, [0.8, 0.45, -0.4]);
    check();
  });

  it("draws a shadow at the foot of every lamp", async () => {
    const s = await mountCity();
    const contact = s.scene.getObjectByName("ground-light")?.children[0] as InstancedMesh;
    const canvas = ((contact.material as MeshBasicMaterial).map as CanvasTexture)
      .image as HTMLCanvasElement;
    const pixels = canvas.getContext("2d");
    if (!pixels) throw new Error("no shadow canvas");
    const { minX, maxX, minZ, maxZ } = CITY_LAYOUT.bounds;
    const alpha = (x: number, z: number) =>
      pixels.getImageData(
        Math.floor(((x - minX) / (maxX - minX)) * canvas.width),
        Math.floor(((z - minZ) / (maxZ - minZ)) * canvas.height),
        1,
        1,
      ).data[3] ?? 0;
    expect(lamps.filter(({ x, z }) => alpha(x, z) === 0)).toEqual([]);
  });
});

describe("a palette that lights windows and doors by day", () => {
  it("lights the doors with them, and no street lamp", async () => {
    const palette = { ...DEFAULT_CITY_PALETTE, openDay: 1 };
    setSharedEmissiveLevel(DAY_EMISSIVE);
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
    const mesh = (name: string, child: number) =>
      ((state as RootState).scene.getObjectByName(name) as Object3D).children[child] as Mesh;
    const light = (name: string, child: number) => mesh(name, child).material as MeshBasicMaterial;
    const full = new Color(palette.lampGlow).getHexString();
    const dim = new Color(palette.lampGlow).multiplyScalar(DAY_EMISSIVE).getHexString();
    // The contact shadow, the lamps' pools, then the light on each door step.
    expect(light("ground-light", 1).color.getHexString()).toBe(dim);
    expect(light("ground-light", 2).color.getHexString()).toBe(full);
    const halos = state?.scene.getObjectByName("halos")?.children[0] as InstancedMesh;
    const strength = (i: number) => {
      const color = new Color();
      halos.getColorAt(i, color);
      return color.r;
    };
    // Lamps come first in the list and doors last.
    expect(strength(0)).toBeCloseTo(1, 5);
    expect(strength(halos.count - 1)).toBeCloseTo(0.7 / DAY_EMISSIVE, 5);
  });
});

function Lamps({ layout }: { layout: typeof CITY_LAYOUT }) {
  return <Halos layout={layout} materials={useCityMaterials(DEFAULT_CITY_PALETTE)} />;
}

describe("light and depth", () => {
  it("draws the theme's colors as they are, without tone mapping", async () => {
    const s = await mountCity();
    expect(s.gl.toneMapping).toBe(NoToneMapping);
  });

  it("puts a halo at every lamp and every door, in one batch", async () => {
    const s = await mountCity();
    const halos = s.scene.getObjectByName("halos")?.children[0] as InstancedMesh;
    const lamps = [...CITY_LAYOUT.props.lamps, ...breakLamps()];
    expect(halos.count).toBe(lamps.length + CITY_LAYOUT.areas.length);
    const matrix = new Matrix4();
    const at = new Vector3();
    const centers: Vector3[] = [];
    for (let i = 0; i < halos.count; i++) {
      halos.getMatrixAt(i, matrix);
      centers.push(at.setFromMatrixPosition(matrix).clone());
    }
    const near = (x: number, z: number) => centers.some((c) => Math.hypot(c.x - x, c.z - z) < 0.3);
    expect(lamps.filter(({ x, z }) => !near(x, z))).toEqual([]);
    const doors = CITY_LAYOUT.areas.map(doorThreshold);
    expect(doors.filter(({ x, z }) => !near(x, z))).toEqual([]);
  });

  it("sends the halos' strengths to the drawing again when a layout of the same size changes", async () => {
    // One lamp more and one door fewer: the same count of halos, in other places of the list.
    const { areas, props } = CITY_LAYOUT;
    const changed = {
      ...CITY_LAYOUT,
      areas: areas.slice(1),
      props: { ...props, lamps: [...props.lamps, { x: 0, z: 0 }] },
    };
    const scene = (layout: typeof CITY_LAYOUT) => (
      <Canvas
        frameloop="never"
        onCreated={(s) => {
          state = s;
        }}
      >
        <Lamps layout={layout} />
      </Canvas>
    );
    const screen = await render(scene(CITY_LAYOUT));
    const found = () => state?.scene.getObjectByName("halos")?.children[0] as InstancedMesh;
    await vi.waitFor(() => expect(found()?.instanceColor).toBeTruthy());
    const mesh = found();
    const version = mesh.instanceColor?.version ?? 0;
    await screen.rerender(scene(changed));
    await new Promise((r) => setTimeout(r, 100));
    expect(found()).toBe(mesh);
    expect(mesh.instanceColor?.version).toBeGreaterThan(version);
  });

  it("lays a glow and a shadow under the slab, out of the pointer's way", async () => {
    const s = await mountCity();
    const backdrop = s.scene.getObjectByName("backdrop") as Mesh;
    const material = backdrop.material as MeshBasicMaterial;
    expect(material.transparent).toBe(true);
    expect(material.depthWrite).toBe(false);
    const { geometry } = backdrop;
    geometry.computeBoundingBox();
    const box = geometry.boundingBox;
    if (!box) throw new Error("no backdrop geometry");
    // Below the slab's foot, and past every edge of the city.
    expect(box.max.y).toBeLessThan(-1);
    const { minX, minZ, maxX, maxZ } = CITY_LAYOUT.bounds;
    expect(box.min.x).toBeLessThan(minX);
    expect(box.min.z).toBeLessThan(minZ);
    expect(box.max.x).toBeGreaterThan(maxX);
    expect(box.max.z).toBeGreaterThan(maxZ);
    const down = new Raycaster(new Vector3(maxX + 1, 30, 0), new Vector3(0, -1, 0));
    const halos = s.scene.getObjectByName("halos") as Object3D;
    expect(down.intersectObjects([backdrop, halos], true)).toEqual([]);
  });

  // Every covered pixel is paid for in each frame, seen or not.
  it("paints one wash around the city and none where the slab always hides it", async () => {
    const s = await mountCity();
    const { geometry } = s.scene.getObjectByName("backdrop") as Mesh;
    const probe = new Mesh(geometry, new MeshBasicMaterial({ side: DoubleSide }));
    const layers = (x: number, z: number) =>
      new Raycaster(new Vector3(x, 30, z), new Vector3(0, -1, 0)).intersectObject(probe).length;
    const { minX, minZ, maxX, maxZ } = CITY_LAYOUT.bounds;
    // Off the seams between triangles, where one surface would be hit twice.
    expect(layers((minX + maxX) / 2 + 0.13, (minZ + maxZ) / 2 + 0.29)).toBe(0);
    expect(layers(maxX + 5.13, (minZ + maxZ) / 2 + 0.29)).toBe(1);
    expect(layers((minX + maxX) / 2 + 0.13, maxZ + 9.29)).toBe(1);
    probe.material.dispose();
  });
});

describe("hover glow", () => {
  it("outlines the parts that shape a building, not its trim", async () => {
    const s = await mountCity();
    const outlined: number[] = [];
    s.scene.getObjectByName("buildings")?.traverse((o) => {
      if (o.userData.boxes) outlined.push(o.userData.boxes.length);
    });
    expect(outlined).toHaveLength(CITY_LAYOUT.areas.length);
    // One hull is drawn per box, so this is also the draw cost of a hover.
    expect(Math.min(...outlined)).toBeGreaterThan(2);
    expect(Math.max(...outlined)).toBeLessThanOrEqual(15);
  });
});

describe("a faded building's windows", () => {
  it("stay hidden while the light changes, and return when the building is solid", async () => {
    setSharedEmissiveLevel(0.6);
    const s = await mountCity();
    const sites = windowSites(CITY_LAYOUT);
    const root = s.scene.getObjectByName("buildings") as Object3D;
    const windows = root.children.find(
      (c) => (c as InstancedMesh).isInstancedMesh,
    ) as InstancedMesh;
    const widths = () =>
      sites.flatMap((site, i) => {
        if (site.areaId !== "review") return [];
        const matrix = new Matrix4();
        windows.getMatrixAt(i, matrix);
        return [new Vector3().setFromMatrixScale(matrix).length()];
      });
    const fader = createBuildingFader({ sites, seconds: 0 });
    fader.bind(root);
    fader.update(0.1, (id) => id === "review");
    expect(widths().length).toBeGreaterThan(0);
    expect(widths().every((w) => w === 0)).toBe(true);
    // One tick of dusk.
    setSharedEmissiveLevel(0.62);
    await new Promise((r) => setTimeout(r, 100));
    expect(widths().every((w) => w === 0)).toBe(true);
    // The instances are placed by the same mesh still, so the fader can bring them back.
    fader.update(0.1, () => false);
    expect(widths().every((w) => w > 0)).toBe(true);
  });
});
