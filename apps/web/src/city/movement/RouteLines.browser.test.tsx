import { Canvas, type RootState } from "@react-three/fiber";
import { type InstancedMesh, Matrix4, Vector3 } from "three";
import { expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";
import { eventBuilder, PROJECT, registered } from "../../../test/data/fake-engine.ts";
import { initialState, type ProjectState, reduce } from "../../data/domain.ts";
import { createDataStore } from "../../data/store.ts";
import { createAnchorSource } from "../../overlays/host/index.ts";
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
    expect(labels.getSnapshot()[0]?.status).toBe("Toward Test Lab · Testing");
    // The first dot is where it is going: a workstation of the Test Lab.
    const matrix = new Matrix4();
    lines()?.getMatrixAt(0, matrix);
    const end = new Vector3().setFromMatrixPosition(matrix);
    expect(
      CITY_LAYOUT.slots.some(
        (s) => s.areaId === "test_lab" && Math.hypot(s.x - end.x, s.z - end.z) < 0.01,
      ),
    ).toBe(true);

    play(120_000);
    expect(lines()?.count).toBe(0);
    expect(labels.getSnapshot()[0]?.status).toBe("Testing");
  } finally {
    await screen.unmount();
  }
}, 60_000);
