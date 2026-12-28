import { Canvas, type RootState } from "@react-three/fiber";
import {
  AlwaysDepth,
  type Box3,
  type BufferGeometry,
  Color,
  type InstancedMesh,
  Matrix4,
  type Mesh,
  type MeshBasicMaterial,
  SRGBColorSpace,
  Vector3,
} from "three";
import { expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";
import { eventBuilder, PROJECT, registered } from "../../../test/data/fake-engine.ts";
import { initialState, type ProjectState, reduce } from "../../data/domain.ts";
import { createDataStore } from "../../data/store.ts";
import { createAnchorSource } from "../../overlays/host/index.ts";
import {
  forgetProjectColours,
  NO_PROJECT,
  PROJECT_HUES,
  presentProjects,
  projectColor,
} from "../agents/identity.ts";
import { CityScene } from "../buildings/CityScene.tsx";
import { CITY_LAYOUT } from "../layout/index.ts";
import { CityAgents } from "./CityAgents.tsx";
import { createLabelStore } from "./labels.ts";

// M11.16: while a robot walks to its work, a dotted route lies on the ground to where it goes and
// its label names the place. Both go when it arrives.

const WAIT = { timeout: 10_000 };

const bytes = (hex: string) => [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16));

/** The color of one mark of a mesh, as the page writes it. */
function instanceHex(mesh: InstancedMesh, index: number): string {
  if (mesh.instanceColor === null) return "none";
  const color = new Color();
  mesh.getColorAt(index, color);
  return `#${color.getHexString()}`;
}

/** WCAG 2.x relative luminance of a color in linear light. */
const luminance = ({ r, g, b }: Color) => 0.2126 * r + 0.7152 * g + 0.0722 * b;

const contrast = (a: Color, b: Color) => {
  const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (high + 0.05) / (low + 0.05);
};

/** The rim's own color, before the walker's is laid over it: the darkest vertex. */
function rimOf(geometry: BufferGeometry): Color {
  const colors = geometry.getAttribute("color");
  let rim = new Color(1, 1, 1);
  for (let i = 0; i < colors.count; i++) {
    const at = new Color(colors.getX(i), colors.getY(i), colors.getZ(i));
    if (luminance(at) < luminance(rim)) rim = at;
  }
  return rim;
}

it("shows the way of a walk and names it, until the robot is there", async () => {
  const b = eventBuilder();
  const first = registered(b, "a1").reduce(reduce, initialState(PROJECT));
  const doing = (activity: string): ProjectState =>
    ({
      ...first,
      activity: { ...first.activity, a1: { ...first.activity.a1, activity, heuristic: false } },
    }) as ProjectState;
  const store = createDataStore({ now: () => 0 });
  store.getState().reset(PROJECT);
  store.getState().applySnapshotState(doing("implementing"));
  const labels = createLabelStore();

  let root: RootState | undefined;
  const screen = await render(
    <div style={{ width: 240, height: 180 }}>
      <Canvas
        onCreated={(s) => {
          root = s;
        }}
      >
        <CityAgents
          surface="browser"
          store={store}
          labels={labels}
          anchors={createAnchorSource()}
          reducedMotion={false}
        />
      </Canvas>
    </div>,
  );
  try {
    const lines = () => root?.scene.getObjectByName("route-lines") as InstancedMesh | undefined;
    await vi.waitFor(() => expect(lines()).toBeDefined(), WAIT);
    root?.setFrameloop("never");
    let seconds = root?.clock.elapsedTime ?? 0;
    const play = (ms: number) => {
      for (let t = 0; t < ms; t += 50) {
        seconds += 0.05;
        root?.advance(seconds);
      }
    };
    play(200);
    expect(lines()?.count).toBe(0);
    expect(labels.getSnapshot()[0]?.status).not.toContain("Toward");

    store.getState().applySnapshotState(doing("testing"));
    await new Promise((r) => setTimeout(r, 50));
    play(1_600);
    const walking = lines()?.count ?? 0;
    expect(walking).toBeGreaterThan(4);
    // A new sentence waits until the last one has been up for 650 ms.
    await vi.waitFor(
      () => expect(labels.getSnapshot()[0]?.status).toBe("Toward Test Lab · Testing"),
      WAIT,
    );
    // The arrowhead is where it is going, a workstation of the Test Lab, and points that way.
    const heads = root?.scene.getObjectByName("route-heads") as InstancedMesh;
    expect(heads.count).toBe(1);
    const matrix = new Matrix4();
    heads.getMatrixAt(0, matrix);
    const end = new Vector3().setFromMatrixPosition(matrix);
    expect(
      CITY_LAYOUT.slots.some(
        (s) => s.areaId === "test_lab" && Math.hypot(s.x - end.x, s.z - end.z) < 0.01,
      ),
    ).toBe(true);
    // Its nose is +z: the dot before it lies behind it.
    const nose = new Vector3(0, 0, 1).transformDirection(matrix);
    lines()?.getMatrixAt(0, matrix);
    const before = new Vector3().setFromMatrixPosition(matrix);
    expect(before.distanceTo(end)).toBeGreaterThan(0.3);
    expect(nose.dot(end.clone().sub(before).normalize())).toBeGreaterThan(0.7);

    // Three times the size of the first dots, in the project's color, which the renderer does
    // not dull, over the buildings and under the robots.
    for (const mesh of [lines() as InstancedMesh, heads]) {
      mesh.geometry.computeBoundingBox();
      const box = mesh.geometry.boundingBox as Box3;
      expect(box.max.x - box.min.x).toBeGreaterThanOrEqual(0.42);
      const material = mesh.material as MeshBasicMaterial;
      expect(material).toMatchObject({
        depthFunc: AlwaysDepth,
        depthWrite: true,
        toneMapped: false,
        transparent: false,
      });
      expect(instanceHex(mesh, 0)).toBe(projectColor(PROJECT));
    }
    let parts = 0;
    root?.scene.traverse((o) => {
      if (o.userData.agentId !== "a1") return;
      o.traverse((part) => {
        if (!(part as Mesh).isMesh) return;
        parts++;
        expect(part.renderOrder).toBeGreaterThan((lines() as InstancedMesh).renderOrder);
      });
    });
    expect(parts).toBeGreaterThan(0);

    // The dots run out as it comes near; the arrowhead stays for as long as the walk has a name.
    let without = 0;
    let steps = 0;
    for (; steps < 2_400 && labels.getSnapshot()[0]?.status.startsWith("Toward"); steps++) {
      if (heads.count !== 1) without++;
      play(50);
    }
    expect(steps).toBeGreaterThan(10);
    expect(without).toBe(0);

    play(120_000);
    expect(lines()?.count).toBe(0);
    expect(heads.count).toBe(0);
    expect(labels.getSnapshot()[0]?.status).toBe("Testing");
  } finally {
    await screen.unmount();
  }
}, 60_000);

// M11.39: the ground is drawn after everything that stands, so a route that writes no depth is
// painted over wherever it lies on the ground, which is nearly everywhere.
it("shows the way on the ground it lies on", async () => {
  const b = eventBuilder();
  const first = registered(b, "a1").reduce(reduce, initialState(PROJECT));
  const doing = (activity: string): ProjectState =>
    ({
      ...first,
      activity: { ...first.activity, a1: { ...first.activity.a1, activity, heuristic: false } },
    }) as ProjectState;
  const store = createDataStore({ now: () => 0 });
  store.getState().reset(PROJECT);
  store.getState().applySnapshotState(doing("implementing"));

  let root: RootState | undefined;
  const screen = await render(
    <div style={{ width: 800, height: 800 }}>
      <Canvas
        orthographic
        camera={{ position: [30, 40, 30], zoom: 16 }}
        onCreated={(s) => {
          s.camera.lookAt(0, 0, 0);
          root = s;
        }}
      >
        <CityScene />
        <CityAgents
          surface="browser"
          store={store}
          labels={createLabelStore()}
          anchors={createAnchorSource()}
          reducedMotion={false}
        />
      </Canvas>
    </div>,
  );
  try {
    const dots = () => root?.scene.getObjectByName("route-lines") as InstancedMesh | undefined;
    await vi.waitFor(() => expect(root?.scene.getObjectByName("ground")).toBeDefined(), WAIT);
    await vi.waitFor(() => expect(dots()).toBeDefined(), WAIT);
    root?.setFrameloop("never");
    let seconds = root?.clock.elapsedTime ?? 0;
    const play = (ms: number) => {
      for (let t = 0; t < ms; t += 50) {
        seconds += 0.05;
        root?.advance(seconds);
      }
    };
    play(200);
    store.getState().applySnapshotState(doing("testing"));
    await new Promise((r) => setTimeout(r, 50));
    play(400);
    const mesh = dots() as InstancedMesh;
    expect(mesh.count).toBeGreaterThan(8);

    // Read in the same task as the frame, while the drawing is still there to read.
    const { gl, camera } = root as RootState;
    const context = gl.getContext();
    const { drawingBufferWidth: width, drawingBufferHeight: height } = context;
    const pixels = new Uint8Array(width * height * 4);
    play(50);
    context.readPixels(0, 0, width, height, context.RGBA, context.UNSIGNED_BYTE, pixels);
    const suit = bytes(projectColor(PROJECT));
    const matrix = new Matrix4();
    let seen = 0;
    for (let i = 0; i < mesh.count; i++) {
      mesh.getMatrixAt(i, matrix);
      const at = new Vector3().setFromMatrixPosition(matrix).project(camera);
      const x = Math.floor(((at.x + 1) / 2) * width);
      const y = Math.floor(((at.y + 1) / 2) * height);
      const found = pixels.subarray((y * width + x) * 4, (y * width + x) * 4 + 3);
      if (suit.every((part, c) => Math.abs((found[c] as number) - part) < 40)) seen += 1;
    }
    // A dot or two may lie under the robot that walks them.
    expect(seen / mesh.count).toBeGreaterThan(0.8);
  } finally {
    await screen.unmount();
  }
}, 60_000);

// M11.43: a path says whose walk it is. It has the color of its walker's project, the one the
// robot's ring has, inside a rim that stays dark.
it("gives each way the color of its walker's project, inside a dark rim", async () => {
  forgetProjectColours();
  // The hues are handed out in this order: the third and the fifth are the two darkest, the
  // hardest to tell from a dark rim.
  presentProjects(["p1", "p2", "p3", "p4", "p5"]);
  const projectOf = (agentId: string) => (agentId === "a1" ? "p3" : "p5");
  expect([projectOf("a1"), projectOf("a2")].map(projectColor)).toEqual([
    PROJECT_HUES[2],
    PROJECT_HUES[4],
  ]);
  const b = eventBuilder();
  const first = [...registered(b, "a1"), ...registered(b, "a2")].reduce(
    reduce,
    initialState(PROJECT),
  );
  const doing = (one: string, two: string): ProjectState =>
    ({
      ...first,
      activity: {
        ...first.activity,
        a1: { ...first.activity.a1, activity: one, heuristic: false },
        a2: { ...first.activity.a2, activity: two, heuristic: false },
      },
    }) as ProjectState;
  const store = createDataStore({ now: () => 0 });
  store.getState().reset(PROJECT);
  store.getState().applySnapshotState(doing("implementing", "implementing"));

  let root: RootState | undefined;
  const screen = await render(
    <div style={{ width: 800, height: 800 }}>
      <Canvas
        orthographic
        camera={{ position: [30, 40, 30], zoom: 60 }}
        onCreated={(s) => {
          s.camera.lookAt(0, 0, 0);
          root = s;
        }}
      >
        <CityScene />
        <CityAgents
          surface="browser"
          store={store}
          labels={createLabelStore()}
          anchors={createAnchorSource()}
          projectOf={projectOf}
          reducedMotion={false}
        />
      </Canvas>
    </div>,
  );
  try {
    const lines = () => root?.scene.getObjectByName("route-lines") as InstancedMesh | undefined;
    await vi.waitFor(() => expect(root?.scene.getObjectByName("ground")).toBeDefined(), WAIT);
    await vi.waitFor(() => expect(lines()).toBeDefined(), WAIT);
    root?.setFrameloop("never");
    let seconds = root?.clock.elapsedTime ?? 0;
    const play = (ms: number) => {
      for (let t = 0; t < ms; t += 50) {
        seconds += 0.05;
        root?.advance(seconds);
      }
    };
    play(200);
    store.getState().applySnapshotState(doing("testing", "researching"));
    await new Promise((r) => setTimeout(r, 50));
    play(1_200);

    const dots = lines() as InstancedMesh;
    const heads = root?.scene.getObjectByName("route-heads") as InstancedMesh;
    expect(heads.count).toBe(2);
    const matrix = new Matrix4();
    const at = (mesh: InstancedMesh, i: number) => {
      mesh.getMatrixAt(i, matrix);
      return new Vector3().setFromMatrixPosition(matrix);
    };
    const all = Array.from({ length: dots.count }, (_, i) => ({
      where: at(dots, i),
      color: instanceHex(dots, i),
    }));
    for (let h = 0; h < heads.count; h++) {
      const end = at(heads, h);
      const slot = CITY_LAYOUT.slots.find((s) => Math.hypot(s.x - end.x, s.z - end.z) < 0.01);
      const whose = slot?.areaId === "test_lab" ? "a1" : "a2";
      const color = projectColor(projectOf(whose));
      expect(instanceHex(heads, h)).toBe(color);
      // The dot before the arrowhead is of the same walk.
      const [near] = all.sort(
        (p, q) => p.where.distanceTo(end) - q.where.distanceTo(end),
      ) as (typeof all)[number][];
      expect(near?.color).toBe(color);
    }
    expect(new Set(all.map((dot) => dot.color))).toEqual(
      new Set([PROJECT_HUES[2], PROJECT_HUES[4]]),
    );

    // The rim stays dark under every color a project, or nobody's, may give it.
    for (const mesh of [dots, heads]) {
      const rim = rimOf(mesh.geometry);
      for (const hue of [...PROJECT_HUES, NO_PROJECT]) {
        const fill = new Color(hue);
        expect(contrast(fill, rim.clone().multiply(fill)), hue).toBeGreaterThanOrEqual(3);
      }
    }

    // And as drawn: the fill in the project's color, the ring around it 3 to 1 darker.
    const { gl, camera } = root as RootState;
    const context = gl.getContext();
    const { drawingBufferWidth: width, drawingBufferHeight: height } = context;
    const pixels = new Uint8Array(width * height * 4);
    play(50);
    context.readPixels(0, 0, width, height, context.RGBA, context.UNSIGNED_BYTE, pixels);
    const drawn = (where: Vector3) => {
      const p = where.clone().project(camera);
      if (Math.abs(p.x) >= 1 || Math.abs(p.y) >= 1) return undefined;
      const x = Math.floor(((p.x + 1) / 2) * width);
      const y = Math.floor(((p.y + 1) / 2) * height);
      return pixels.subarray((y * width + x) * 4, (y * width + x) * 4 + 3);
    };
    // Sideways on screen, where a meter is not foreshortened: halfway between the two circles.
    const aside = new Vector3(1, 0, -1).setLength(0.19);
    const measured = new Map<string, number>();
    for (let i = 0; i < dots.count; i++) {
      const color = instanceHex(dots, i);
      const where = at(dots, i);
      const fill = drawn(where);
      const rim = drawn(where.clone().add(aside));
      if (fill === undefined || rim === undefined) continue;
      if (!bytes(color).every((part, c) => Math.abs((fill[c] as number) - part) < 12)) continue;
      const linear = (p: Uint8Array) =>
        new Color().setRGB(
          (p[0] as number) / 255,
          (p[1] as number) / 255,
          (p[2] as number) / 255,
          SRGBColorSpace,
        );
      if (contrast(linear(fill), linear(rim)) < 3) continue;
      measured.set(color, (measured.get(color) ?? 0) + 1);
    }
    expect(measured.get(PROJECT_HUES[2])).toBeGreaterThan(3);
    expect(measured.get(PROJECT_HUES[4])).toBeGreaterThan(3);
  } finally {
    await screen.unmount();
    forgetProjectColours();
  }
}, 60_000);
