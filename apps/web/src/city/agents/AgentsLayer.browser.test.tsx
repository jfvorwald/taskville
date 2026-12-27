import { Canvas, type RootState } from "@react-three/fiber";
import { type Mesh, type Object3D, type Scene, type Sprite, Vector3 } from "three";
import { describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";
import { emoteMaterial } from "../attention/resources.ts";
import { CITY_LAYOUT } from "../layout/index.ts";
import { AgentsLayer } from "./AgentsLayer.tsx";
import { createRobot } from "./robot/robot.ts";
import { raisesPalm, robotIn, showsTrouble } from "./robot/testRobot.ts";
import { agentScale } from "./scale.ts";
import type { AgentView } from "./types.ts";

function agent(over: Partial<AgentView> & { id: string }, x: number): AgentView {
  return {
    kind: "session",
    activity: "idle",
    placement: { x, y: 0, z: 0, heading: 0 },
    ...over,
  };
}

const AGENTS: AgentView[] = [
  agent({ id: "a1", displayName: "Ada", activity: "implementing" }, -2.2),
  agent(
    {
      id: "a2",
      displayName: "Grace",
      activity: "testing",
      attention: { level: "trouble", kind: "tool_failures" },
    },
    -1.1,
  ),
  agent({ id: "a3", displayName: "Linus", activity: "researching" }, 0),
  agent({ id: "a4", displayName: "Barbara", attention: { level: "needs_you" } }, 1.1),
  agent(
    {
      id: "a5",
      kind: "subagent",
      depth: 1,
      agentType: "Explore",
      displayName: "explorer",
      activity: "researching",
    },
    2.2,
  ),
];

// The task-report screenshot is written only on request: `VITE_TV_CAPTURE=1` (Vite only passes
// `VITE_`-prefixed variables to browser tests; plain `TV_CAPTURE=1` is also honored if the
// browser config ever forwards it). A normal run must not touch the working tree.
const CAPTURE = import.meta.env.VITE_TV_CAPTURE === "1" || import.meta.env.TV_CAPTURE === "1";

// The full browser suite runs files in parallel on software WebGL (SwiftShader), and a page can
// then go several seconds without a frame (4.6 s measured), so a frame-bound wait needs far more
// than `vi.waitFor`'s 1 s default. A healthy run still meets each condition in milliseconds.
const FRAME_WAIT = { timeout: 10_000 };

describe("AgentsLayer", () => {
  it("draws every agent from pooled geometry, and captures a screenshot for the task report", async () => {
    let scene: Scene | undefined;
    let root: RootState | undefined;
    await render(
      <div data-testid="stage" style={{ width: 400, height: 260 }}>
        <Canvas
          camera={{ position: [0, 2.3, 4.6], fov: 40 }}
          onCreated={(state) => {
            state.camera.lookAt(0, 0.8, 0);
            scene = state.scene;
            root = state;
          }}
        >
          <color attach="background" args={["#11141a"]} />
          <ambientLight intensity={1.4} />
          <directionalLight position={[3, 6, 5]} intensity={1.2} />
          <gridHelper args={[12, 12, "#3a4558", "#252c38"]} />
          <AgentsLayer agents={AGENTS} reducedMotion />
        </Canvas>
      </div>,
    );
    await vi.waitFor(() => expect(scene).toBeDefined(), FRAME_WAIT);
    // Wait on conditions, not time: a few frames rendered and every label texture drawn.
    await vi.waitFor(() => expect(root?.gl.info.render.frame).toBeGreaterThan(3), FRAME_WAIT);
    await vi.waitFor(() => {
      const versions: number[] = [];
      scene?.traverse((o) => {
        if (o.type === "Sprite") versions.push((o as Sprite).material.map?.version ?? 0);
      });
      // Five local labels plus the one emote on the agent in trouble.
      expect(versions).toHaveLength(6);
      expect(versions.every((v) => v >= 1)).toBe(true);
    }, FRAME_WAIT);
    const groups: Object3D[] = [];
    const geometries = new Set<string>();
    scene?.traverse((o) => {
      if (o.userData.agentId !== undefined) groups.push(o);
      if ((o as Mesh).isMesh === true) geometries.add((o as Mesh).geometry.uuid);
    });
    const group = (id: string) => groups.find((g) => g.userData.agentId === id) as Object3D;
    expect(groups.map((g) => g.userData.agentId)).toEqual(["a1", "a2", "a3", "a4", "a5"]);
    // The emote is the sprite marked as decoration (`isHull`); the other sprite is the label.
    const emotesOf = (id: string): Sprite[] =>
      group(id).children.filter(
        (c): c is Sprite => c.type === "Sprite" && c.userData.isHull === true,
      );
    expect(emotesOf("a2").map((s) => s.material)).toEqual([emoteMaterial("sweat")]);
    // A request is the raised palm and nothing beside it.
    for (const id of ["a1", "a3", "a4", "a5"]) expect(emotesOf(id)).toHaveLength(0);
    for (const { id } of AGENTS) {
      expect([id, raisesPalm(group(id)), showsTrouble(group(id))]).toEqual([
        id,
        id === "a4",
        id === "a2",
      ]);
    }
    // The emote and the label stay clear of the robot: one beside the helmet, one above it.
    const [emote] = emotesOf("a2");
    const label = group("a2").children.find(
      (c) => c.type === "Sprite" && c.userData.isHull !== true,
    );
    expect((emote?.center.x ?? 0) * (emote?.scale.x ?? 0)).toBeGreaterThan(1.2);
    expect((label?.position.y ?? 0) - (label?.scale.y ?? 0) / 2).toBeGreaterThan(
      createRobot("courier").crown,
    );
    // For each of the two kinds the robot, its head, chest and collar, what stands out of head
    // and chest, and the five shapes the pointer hits on its limbs; then a palm, the three things
    // a hand can hold, and the ring around a4.
    expect(geometries.size).toBeLessThanOrEqual(27);
    expect(group("a5").scale.x).toBeCloseTo(agentScale("subagent"));
    if (CAPTURE) {
      await page
        .getByTestId("stage")
        .screenshot({ path: "../../../../../docs/tasks/M3.05/agents.png" });
    }
  }, 30_000);

  it("freezes the work-loop pose under reduced motion and animates it otherwise", async () => {
    const worker = (): AgentView[] => [
      agent({ id: "w1", displayName: "Ada", activity: "implementing" }, 0),
    ];
    const stage = async (reducedMotion: boolean) => {
      let state: RootState | undefined;
      const screen = await render(
        <div style={{ width: 200, height: 150 }}>
          <Canvas
            frameloop="never"
            camera={{ position: [0, 1.5, 3], fov: 40 }}
            onCreated={(s) => {
              state = s;
            }}
          >
            <AgentsLayer agents={worker()} reducedMotion={reducedMotion} />
          </Canvas>
        </div>,
      );
      await vi.waitFor(
        () => expect(state?.scene.children.some((o) => o.userData.agentId === "w1")).toBe(true),
        FRAME_WAIT,
      );
      return { state: state as RootState, screen };
    };
    /**
     * Drives `seconds` of 20 ms frames by hand (`frameloop="never"`: `advance` sets the clock and
     * draws), so a starved requestAnimationFrame cannot thin the samples. Records where the hand
     * with the hammer is after each frame.
     */
    const sampleHand = (state: RootState, seconds: number) => {
      const body = state.scene.children.find((o) => o.userData.agentId === "w1") as Object3D;
      const hand = robotIn(body).skeleton.getBoneByName("handRight") as Object3D;
      const t0 = state.clock.elapsedTime;
      const f0 = state.gl.info.render.frame;
      const samples: number[] = [];
      for (let i = 1; i <= Math.round(seconds / 0.02); i++) {
        state.advance(t0 + i * 0.02);
        samples.push(hand.getWorldPosition(new Vector3()).y);
      }
      return {
        samples,
        clockAdvance: state.clock.elapsedTime - t0,
        framesDrawn: state.gl.info.render.frame - f0,
      };
    };
    const spread = (samples: number[]) => Math.max(...samples) - Math.min(...samples);

    const still = await stage(true);
    const frozen = sampleHand(still.state, 0.8);
    await still.screen.unmount();
    // The clock ran and frames were drawn, and nothing moved.
    expect(frozen.clockAdvance).toBeGreaterThan(0.5);
    expect(frozen.framesDrawn).toBe(frozen.samples.length);
    expect(spread(frozen.samples)).toBeLessThan(1e-9);

    const moving = await stage(false);
    const live = sampleHand(moving.state, 0.8);
    await moving.screen.unmount();
    expect(live.clockAdvance).toBeGreaterThan(0.5);
    expect(live.framesDrawn).toBe(live.samples.length);
    // The hand travels about 0.9 m per loop; 0.8 s covers most of a 1.2 s loop.
    expect(spread(live.samples)).toBeGreaterThan(0.5);
  }, 30_000);
});

describe("AgentsLayer at a workstation", () => {
  // M11.30: the city stands a session toward its building; it is drawn front to the viewer.
  it("draws whoever works there the way the place says", async () => {
    const slot = CITY_LAYOUT.slots[1] as (typeof CITY_LAYOUT.slots)[number];
    let scene: Scene | undefined;
    const screen = await render(
      <Canvas
        onCreated={(state) => {
          scene = state.scene;
        }}
      >
        <AgentsLayer
          agents={[
            {
              ...agent({ id: "w1" }, 0),
              placement: { x: slot.x, y: 0, z: slot.z, heading: slot.facing },
            },
          ]}
          onLabels={() => {}}
        />
      </Canvas>,
    );
    await vi.waitFor(() => {
      const ground = scene?.getObjectByName("ground");
      const front = ground?.getWorldDirection(new Vector3());
      expect(front?.x).toBeCloseTo(Math.sin(slot.turned), 5);
      expect(front?.z).toBeCloseTo(Math.cos(slot.turned), 5);
    }, FRAME_WAIT);
    await screen.unmount();
  }, 30_000);
});
