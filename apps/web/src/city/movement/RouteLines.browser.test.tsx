import { Canvas, type RootState } from "@react-three/fiber";
import {
  AlwaysDepth,
  type Box3,
  Color,
  type InstancedMesh,
  Matrix4,
  type Mesh,
  type MeshBasicMaterial,
  Vector3,
} from "three";
import { expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";
import { eventBuilder, PROJECT, registered } from "../../../test/data/fake-engine.ts";
import { initialState, type ProjectState, reduce } from "../../data/domain.ts";
import { createDataStore } from "../../data/store.ts";
import { createAnchorSource } from "../../overlays/host/index.ts";
import { CityScene } from "../buildings/CityScene.tsx";
import { CITY_LAYOUT } from "../layout/index.ts";
import { CityAgents } from "./CityAgents.tsx";
import { createLabelStore } from "./labels.ts";

// M11.16: while a robot walks to its work, a dotted route lies on the ground to where it goes and
// its label names the place. Both go when it arrives.

const WAIT = { timeout: 10_000 };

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

    // Three times the size of the first dots, in cyan the renderer does not dull, over the
    // buildings and under the robots.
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
      const colors = mesh.geometry.getAttribute("color");
      const cyan = new Color("#35d6ff");
      expect(
        Array.from({ length: colors.count }).some(
          (_, i) => Math.abs(colors.getX(i) - cyan.r) + Math.abs(colors.getZ(i) - cyan.b) < 0.01,
        ),
      ).toBe(true);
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
    const cyan = [0x35, 0xd6, 0xff];
    const matrix = new Matrix4();
    let seen = 0;
    for (let i = 0; i < mesh.count; i++) {
      mesh.getMatrixAt(i, matrix);
      const at = new Vector3().setFromMatrixPosition(matrix).project(camera);
      const x = Math.floor(((at.x + 1) / 2) * width);
      const y = Math.floor(((at.y + 1) / 2) * height);
      const found = pixels.subarray((y * width + x) * 4, (y * width + x) * 4 + 3);
      if (cyan.every((part, c) => Math.abs((found[c] as number) - part) < 40)) seen += 1;
    }
    // A dot or two may lie under the robot that walks them.
    expect(seen / mesh.count).toBeGreaterThan(0.8);
  } finally {
    await screen.unmount();
  }
}, 60_000);
