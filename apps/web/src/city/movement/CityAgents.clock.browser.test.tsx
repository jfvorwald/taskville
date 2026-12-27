import { Canvas, type RootState } from "@react-three/fiber";
import { type Object3D, Vector3 } from "three";
import { describe, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";
import { eventBuilder, PROJECT, registered } from "../../../test/data/fake-engine.ts";
import { initialState, type ProjectState, reduce } from "../../data/domain.ts";
import { createDataStore } from "../../data/store.ts";
import { ringsAt } from "../attention/testRings.ts";
import { CityAgents } from "./CityAgents.tsx";
import { createLabelStore } from "./labels.ts";

// One clock (roborev 5804): the city's attention marks run on the clock of the DataStore they are
// given, not on `Date.now`. The store here is built with an injected `now` that is far from the
// real wall clock, and the ring's pulse step is read from the pooled material it ends up with.
//
// The request opens at SINCE. A store clock 500 ms later is half a cycle into the 1 Hz pulse: the
// peak (step 12). A clock 10 min + 500 ms later is a quarter cycle into the slowed 0.5 Hz pulse:
// the mid step (6), where the 1 Hz rate would have said the peak. The real `Date.now` is the same
// for both renders, so a city that read it could not satisfy both.

const FRAME_WAIT = { timeout: 10_000 };
const SINCE = "2026-10-30T10:05:00.000Z";
const SINCE_MS = Date.parse(SINCE);
const MIN = 60_000;

function stateWithOpenRequest(): ProjectState {
  const base = registered(eventBuilder(), "a1").reduce(reduce, initialState(PROJECT));
  return {
    ...base,
    requests: {
      r1: {
        id: "r1",
        agentId: "a1",
        kind: "permission",
        answerable: false,
        openedAt: SINCE,
        state: "open",
        late: false,
        mergedRequestIds: [],
      },
    },
  } as unknown as ProjectState;
}

/** Renders the city over a store whose clock reads `now`, and returns the ring's pooled step. */
async function ringStepAt(now: number): Promise<number | undefined> {
  const store = createDataStore({ now: () => now });
  store.getState().reset(PROJECT);
  store.getState().applySnapshotState(stateWithOpenRequest());
  expect(store.getState().attention[0]?.level).toBe("needs_you");

  let root: RootState | undefined;
  const screen = await render(
    <div style={{ width: 240, height: 180 }}>
      <Canvas
        camera={{ position: [0, 3, 6], fov: 40 }}
        onCreated={(s) => {
          root = s;
        }}
      >
        <CityAgents surface="browser" store={store} reducedMotion={false} />
      </Canvas>
    </div>,
  );
  const ringOf = () => {
    const g: Object3D | undefined = root?.scene.children.find((o) => o.userData.agentId === "a1");
    return g === undefined ? undefined : ringsAt(g).find((r) => r.kind === "request");
  };
  await vi.waitFor(() => expect(ringOf()).toBeDefined(), FRAME_WAIT);
  // A few more frames, so the per-frame update has run on the final clock.
  const target = (root?.gl.info.render.frame ?? 0) + 4;
  await vi.waitFor(
    () => expect(root?.gl.info.render.frame).toBeGreaterThanOrEqual(target),
    FRAME_WAIT,
  );
  const alpha = ringOf()?.alpha;
  await screen.unmount();
  // In twelfths of the way from the trough of the pulse to its peak.
  return alpha === undefined ? undefined : Math.round(((alpha - 0.78) / 0.22) * 12);
}

describe("CityAgents attention clock", () => {
  it("pulses at 1 Hz when the store clock is 500 ms after the request opened", async () => {
    expect(await ringStepAt(SINCE_MS + 500)).toBe(12);
  }, 30_000);

  it("pulses at the slowed rate when the store clock is 10 min and 500 ms after", async () => {
    expect(await ringStepAt(SINCE_MS + 10 * MIN + 500)).toBe(6);
  }, 30_000);
});

// M11.16: an intent is stamped with the navigation clock when it arrives, not when the next frame
// draws it, so a long gap between frames neither shortens nor stretches its 350 ms.
describe("CityAgents destination clock", () => {
  const working = (value: "researching" | "testing"): ProjectState => {
    const base = registered(eventBuilder(), "a1").reduce(reduce, initialState(PROJECT));
    return {
      ...base,
      activity: {
        a1: {
          agentId: "a1",
          activity: value,
          heuristic: false,
          since: SINCE,
          openSessionCount: 1,
        },
      },
    } as unknown as ProjectState;
  };

  it("counts the 350 ms from the arrival of the new destination", async () => {
    const store = createDataStore({ now: () => SINCE_MS });
    store.getState().reset(PROJECT);
    store.getState().applySnapshotState(working("researching"));
    const labels = createLabelStore();
    let root: RootState | undefined;
    const screen = await render(
      <div style={{ width: 240, height: 180 }}>
        <Canvas
          frameloop="never"
          onCreated={(s) => {
            root = s;
          }}
        >
          <CityAgents surface="browser" store={store} labels={labels} reducedMotion={false} />
        </Canvas>
      </div>,
    );
    try {
      await vi.waitFor(() => expect(labels.getSnapshot()).toHaveLength(1), FRAME_WAIT);
      root?.advance(10);
      store.getState().applySnapshotState(working("testing"));
      await vi.waitFor(
        () => expect(labels.getSnapshot()[0]?.status).toContain("Testing"),
        FRAME_WAIT,
      );
      root?.advance(10.4);
      expect(labels.getSnapshot()[0]?.status).toContain("Toward Test Lab");
    } finally {
      await screen.unmount();
    }
  }, 30_000);

  // M11.30: at its desk a robot is drawn front to the viewer. It turns before it walks off.
  it("faces the way it goes before its first step away from a desk", async () => {
    const store = createDataStore({ now: () => SINCE_MS });
    store.getState().reset(PROJECT);
    store.getState().applySnapshotState(working("researching"));
    const labels = createLabelStore();
    let root: RootState | undefined;
    const screen = await render(
      <div style={{ width: 240, height: 180 }}>
        <Canvas
          frameloop="never"
          onCreated={(s) => {
            root = s;
          }}
        >
          <CityAgents surface="browser" store={store} labels={labels} reducedMotion={false} />
        </Canvas>
      </div>,
    );
    const drawn = (seconds: number) => {
      root?.advance(seconds);
      const robot = root?.scene.children.find((o) => o.userData.agentId === "a1");
      const way = robot?.getObjectByName("ground")?.getWorldDirection(new Vector3());
      if (robot === undefined || way === undefined) throw new Error("No robot");
      return { x: robot.position.x, z: robot.position.z, way };
    };
    try {
      await vi.waitFor(() => expect(labels.getSnapshot()).toHaveLength(1), FRAME_WAIT);
      const atDesk = drawn(10);
      store.getState().applySnapshotState(working("testing"));
      await vi.waitFor(
        () => expect(labels.getSnapshot()[0]?.status).toContain("Testing"),
        FRAME_WAIT,
      );
      let before = atDesk;
      let now = atDesk;
      for (let i = 1; i < 100 && now.x === atDesk.x && now.z === atDesk.z; i++) {
        before = now;
        now = drawn(10 + i * 0.05);
      }
      expect(Math.hypot(now.x - atDesk.x, now.z - atDesk.z)).toBeGreaterThan(0);
      expect(before.way.angleTo(atDesk.way)).toBeGreaterThan(1);
      expect(now.way.angleTo(before.way)).toBeLessThan(0.1);
    } finally {
      await screen.unmount();
    }
  }, 30_000);
});
