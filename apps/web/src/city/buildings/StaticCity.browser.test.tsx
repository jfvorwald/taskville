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
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";
import { createBuildingFader } from "../interaction/fade.ts";
import { CITY_LAYOUT } from "../layout/index.ts";
import { DAY_EMISSIVE } from "../lighting/emissive.ts";
import { CityScene } from "./CityScene.tsx";
import { setGroundLightKey } from "./GroundLight.tsx";
import { Halos } from "./Halos.tsx";
import { setSharedEmissiveLevel, useCityMaterials } from "./materials.ts";
import { type CityPalette, DEFAULT_CITY_PALETTE } from "./palette.ts";
import { doorThreshold, ROOF_THICKNESS, windowSites } from "./parts.ts";
import { CROWN_SIZE, TRUNK_HEIGHT } from "./Scenery.tsx";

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

interface Quad {
  west: number;
  north: number;
  east: number;
  south: number;
}

const covers = (q: Quad, x: number, z: number) =>
  x >= q.west && x <= q.east && z >= q.north && z <= q.south;

/** The quads of every visible mesh that wears the shadow layer's material. */
function shadowQuads(s: RootState): Quad[] {
  const ground = s.scene.getObjectByName("ground-light") as Object3D;
  const { material } = ground.children[0] as Mesh;
  const quads: Quad[] = [];
  ground.traverseVisible((o) => {
    const mesh = o as Mesh;
    if (mesh.material !== material) return;
    const at = mesh.geometry.getAttribute("position");
    // Four corners to a quad, the first and the last opposite each other.
    for (let i = 0; i < mesh.geometry.drawRange.count / 6; i++)
      quads.push({
        west: at.getX(i * 4),
        north: at.getZ(i * 4),
        east: at.getX(i * 4 + 3),
        south: at.getZ(i * 4 + 3),
      });
  });
  return quads;
}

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
      const quads = shadowQuads(s);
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
          // Under a building nothing is seen, so nothing is drawn there.
          if (inBuilding(x, z)) continue;
          if (!quads.some((q) => covers(q, x, z))) bare.push(`${x.toFixed(2)},${z.toFixed(2)}`);
        }
      }
      expect(bare).toEqual([]);
    };
    check();
    // A low evening sun throws long shadows the other way.
    setGroundLightKey(s.scene, [0.8, 0.45, -0.4]);
    check();
  });

  it("shows the shadow under a building while it is faded, and only then", async () => {
    const s = await mountCity();
    const contact = s.scene.getObjectByName("ground-light")?.children[0] as Mesh;
    const canvas = ((contact.material as MeshBasicMaterial).map as CanvasTexture)
      .image as HTMLCanvasElement;
    const pixels = canvas.getContext("2d")?.getImageData(0, 0, canvas.width, canvas.height).data;
    if (!pixels) throw new Error("no shadow canvas");
    const { minX, maxX, minZ, maxZ } = CITY_LAYOUT.bounds;
    /** The shaded places of a footprint that no visible quad covers. */
    const bare = (id: string) => {
      const f = CITY_LAYOUT.areas.find((a) => a.id === id)?.footprint;
      if (!f) throw new Error(`no ${id}`);
      const quads = shadowQuads(s);
      let shaded = 0;
      let uncovered = 0;
      for (let py = 1; py < canvas.height; py += 3) {
        for (let px = 1; px < canvas.width; px += 3) {
          if ((pixels[(py * canvas.width + px) * 4 + 3] ?? 0) < 4) continue;
          const x = minX + ((px + 0.5) / canvas.width) * (maxX - minX);
          const z = minZ + ((py + 0.5) / canvas.height) * (maxZ - minZ);
          if (Math.abs(x - f.cx) >= f.halfX || Math.abs(z - f.cz) >= f.halfZ) continue;
          shaded++;
          if (!quads.some((q) => covers(q, x, z))) uncovered++;
        }
      }
      return { shaded, uncovered };
    };
    const fader = createBuildingFader({ sites: windowSites(CITY_LAYOUT), seconds: 0 });
    fader.bind(s.scene.getObjectByName("buildings") as Object3D);
    const solid = bare("review");
    expect(solid.shaded).toBeGreaterThan(50);
    expect(solid.uncovered).toBeGreaterThan(solid.shaded / 2);
    fader.update(1, (id) => id === "review");
    expect(bare("review").uncovered).toBe(0);
    expect(bare("archives").uncovered).toBeGreaterThan(0);
    fader.update(1, () => false);
    expect(bare("review")).toEqual(solid);
    fader.dispose();
  });

  // The faded wall is see-through, so whatever is behind it has to be drawn before it.
  it("is drawn before a faded building's walls, from every side", async () => {
    const s = await mountCity();
    const ground = s.scene.getObjectByName("ground-light") as Object3D;
    const contact = (ground.children[0] as Mesh).material;
    const fader = createBuildingFader({ sites: windowSites(CITY_LAYOUT), seconds: 0 });
    fader.bind(s.scene.getObjectByName("buildings") as Object3D);
    const draw = s.gl.renderBufferDirect;
    const over: string[] = [];
    for (const { id } of CITY_LAYOUT.areas) {
      fader.update(1, (area) => area === id);
      const walls = new Set<Object3D>();
      s.scene.getObjectByName(`building-${id}`)?.traverse((o) => walls.add(o));
      for (let turned = 0; turned < 360; turned += 15) {
        const camera = s.camera.clone();
        const turn = new Vector3(0, 1, 0);
        camera.position.applyAxisAngle(turn, (turned * Math.PI) / 180);
        camera.lookAt(0, 0, 0);
        camera.updateMatrixWorld();
        const order: ("wall" | "shadow")[] = [];
        s.gl.renderBufferDirect = (...args) => {
          if (walls.has(args[4])) order.push("wall");
          else if (args[3] === contact) order.push("shadow");
          draw(...args);
        };
        s.gl.render(s.scene, camera);
        s.gl.renderBufferDirect = draw;
        expect(order, `${id} draws both`).toEqual(expect.arrayContaining(["wall", "shadow"]));
        if (order.lastIndexOf("shadow") > order.indexOf("wall")) over.push(`${id} at ${turned}`);
      }
    }
    expect(over).toEqual([]);
    fader.dispose();
  }, 60_000);

  it("throws each tier of a tree's crown, no wider than the tier", async () => {
    const s = await mountCity();
    const contact = s.scene.getObjectByName("ground-light")?.children[0] as Mesh;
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
    const open = CITY_LAYOUT.props.trees.filter((tree) =>
      CITY_LAYOUT.areas.every(
        ({ footprint: f }) =>
          Math.abs(tree.x - f.cx) > f.halfX + 2.5 || Math.abs(tree.z - f.cz) > f.halfZ + 2.5,
      ),
    );
    expect(open.length).toBeGreaterThan(0);
    for (const { x, z, scale } of open) {
      // Where the fallback light throws the crown's top: 0.44 m along x and 0.34 m back for each
      // meter of height. A single box as wide as the lower tier would reach 1.36 here.
      const top = (TRUNK_HEIGHT + CROWN_SIZE) * scale;
      const at = (along: number) => alpha(x + along * scale, z - 0.344 * top);
      expect(at(1.0), `inside, ${x},${z}`).toBeGreaterThan(40);
      expect(at(1.36), `past the upper tier, ${x},${z}`).toBeLessThan(25);
    }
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
    // Lamps come first in the list and doors last. By day no lamp is lit.
    expect(strength(0)).toBe(0);
    expect(strength(halos.count - 1)).toBeCloseTo(0.7 / DAY_EMISSIVE, 5);
  });
});

/** The windows' own color as the city with `palette` draws them at `level`. */
async function windowColor(palette: CityPalette, level: number): Promise<Color> {
  setSharedEmissiveLevel(level);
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
  await vi.waitFor(() => expect(state?.scene.getObjectByName("buildings")).toBeDefined());
  await new Promise((r) => setTimeout(r, 100));
  const panes = state?.scene
    .getObjectByName("buildings")
    ?.children.find((o) => (o as InstancedMesh).isInstancedMesh) as InstancedMesh;
  const color = (panes.material as MeshBasicMaterial).color.clone();
  await view.unmount();
  state = undefined;
  return color;
}

describe("a palette's own day level for windows", () => {
  it("is used as it is, and rises to full through dusk", async () => {
    const palette = { ...DEFAULT_CITY_PALETTE, openDay: 0.6 };
    const at = (share: number) =>
      new Color(palette.windowGlow).multiplyScalar(share).getHexString();
    expect((await windowColor(palette, DAY_EMISSIVE)).getHexString()).toBe(at(0.6));
    expect((await windowColor(palette, (DAY_EMISSIVE + 1) / 2)).getHexString()).toBe(at(0.8));
    expect((await windowColor(palette, 1)).getHexString()).toBe(at(1));
  });
});

/** The drawn picture of the city by day, and how two of them differ around a point of the city. */
async function dayPicture(palette: CityPalette) {
  setSharedEmissiveLevel(DAY_EMISSIVE);
  await page.viewport(1440, 900);
  const view = await render(
    <div style={{ width: 1440, height: 900 }}>
      <Canvas
        dpr={1}
        frameloop="never"
        onCreated={(s) => {
          state = s;
        }}
      >
        <ambientLight intensity={1} />
        <CityScene palette={palette} />
      </Canvas>
    </div>,
  );
  await vi.waitFor(() => expect(state?.scene.getObjectByName("city")).toBeDefined());
  await new Promise((r) => setTimeout(r, 300));
  const { gl, scene, camera } = state as RootState;
  camera.updateMatrixWorld();
  gl.render(scene, camera);
  const c = gl.getContext();
  const width = c.drawingBufferWidth;
  const height = c.drawingBufferHeight;
  const pixels = new Uint8Array(width * height * 4);
  c.readPixels(0, 0, width, height, c.RGBA, c.UNSIGNED_BYTE, pixels);
  const seen = camera.clone();
  await view.unmount();
  state = undefined;
  return {
    pixels,
    width,
    /** The bytes of the square of `half` pixels each way around `point`. */
    around(point: Vector3, half: number): number[] {
      const at = point.clone().project(seen);
      const x = Math.round(((at.x + 1) * width) / 2);
      const y = Math.round(((at.y + 1) * height) / 2);
      const out: number[] = [];
      for (let row = y - half; row <= y + half; row++)
        for (let i = (row * width + x - half) * 4; i < (row * width + x + half + 1) * 4; i++)
          out.push(pixels[i] as number);
      return out;
    },
  };
}

const changed = (a: number[], b: number[]) =>
  a.filter((value, i) => Math.abs(value - (b[i] as number)) > 6).length;

describe("what a palette's day level lights", () => {
  it("is doors and windows, and neither the beacon, the dish nor the strip", async () => {
    const plain = await dayPicture(DEFAULT_CITY_PALETTE);
    const lit = await dayPicture({ ...DEFAULT_CITY_PALETTE, openDay: 1 });
    const area = (id: string) => {
      const found = CITY_LAYOUT.areas.find((a) => a.id === id);
      if (!found) throw new Error(`no ${id}`);
      return found;
    };
    const dispatch = area("dispatch");
    const review = area("review");
    const roof = (h: number) => h + ROOF_THICKNESS;
    const beacon = new Vector3(
      dispatch.footprint.cx,
      roof(dispatch.height) + 2,
      dispatch.footprint.cz,
    );
    const dish = new Vector3(
      review.footprint.cx - 0.12,
      roof(review.height) + 1.02,
      review.footprint.cz - 0.14,
    );
    const step = doorThreshold(review);
    const door = new Vector3(step.x, 0.74, step.z + 0.05);
    // Dispatch's strip up its front is one of the clock's lights, as the beacon over it is.
    const strip = new Vector3(
      dispatch.footprint.cx - dispatch.footprint.halfX + 0.38,
      dispatch.height / 2,
      dispatch.footprint.cz + dispatch.footprint.halfZ + 0.02,
    );
    expect(changed(plain.around(strip, 1), lit.around(strip, 1))).toBe(0);
    expect(changed(plain.around(door, 6), lit.around(door, 6))).toBeGreaterThan(20);
    expect(changed(plain.around(beacon, 6), lit.around(beacon, 6))).toBe(0);
    expect(changed(plain.around(dish, 30), lit.around(dish, 30))).toBe(0);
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
