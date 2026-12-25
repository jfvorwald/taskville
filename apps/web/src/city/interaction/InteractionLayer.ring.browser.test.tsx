import { Canvas, type RootState } from "@react-three/fiber";
import { type BufferAttribute, type Mesh, type Object3D, type RingGeometry, Vector3 } from "three";
import { describe, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";
import type { AgentView } from "../agents/index.ts";
import { AgentsLayer } from "../agents/index.ts";
import { robotIn } from "../agents/robot/testRobot.ts";
import { createCameraRig } from "./cameraRig.ts";
import { InteractionLayer } from "./InteractionLayer.tsx";
import { createSelectionStore } from "./selection.ts";

// M11.16: the selection ring lies on the ground between a standing robot's boots and the amber
// ring of a request, which begins at 1.22 m for a full-size robot.

const WAIT = { timeout: 10_000 };
const AMBER_FROM = 1.22;

describe.each(["session", "subagent"] as const)("the selection ring of a %s", (kind) => {
  it("clears the boots and stays inside the request ring", async () => {
    const store = createSelectionStore();
    const view: AgentView = {
      id: "a1",
      kind,
      displayName: "a1",
      activity: "idle",
      placement: { x: 1, y: 0, z: 1, heading: 0.4 },
    };
    let root: RootState | undefined;
    const screen = await render(
      <div style={{ width: 300, height: 200 }}>
        <Canvas
          camera={{ position: [0, 3, 6], fov: 40 }}
          onCreated={(s) => {
            root = s;
          }}
        >
          <InteractionLayer store={store} rig={createCameraRig()} reducedMotion />
          <AgentsLayer agents={[view]} reducedMotion />
        </Canvas>
      </div>,
    );
    try {
      store.select("a1");
      const ring = () =>
        root?.scene.children.find(
          (o): o is Mesh =>
            (o as Mesh).geometry?.type === "RingGeometry" && o.renderOrder === 10 && o.visible,
        );
      await vi.waitFor(() => expect(ring()).toBeDefined(), WAIT);
      const bot = root?.scene.children.find((o) => o.userData.agentId === "a1") as Object3D;
      bot.updateMatrixWorld(true);
      const { skeleton } = robotIn(bot);
      const centre = bot.getWorldPosition(new Vector3());
      let boots = 0;
      for (const name of ["footLeft", "footRight"]) {
        for (const boot of skeleton.getBoneByName(name)?.children ?? []) {
          const { position } = (boot as Mesh).geometry.attributes;
          const vertex = new Vector3();
          for (let i = 0; i < (position?.count ?? 0); i++) {
            vertex.fromBufferAttribute(position as BufferAttribute, i);
            boot.localToWorld(vertex);
            boots = Math.max(boots, Math.hypot(vertex.x - centre.x, vertex.z - centre.z));
          }
        }
      }
      expect(boots).toBeGreaterThan(0.2);
      const mesh = ring() as Mesh;
      const { innerRadius, outerRadius } = (mesh.geometry as RingGeometry).parameters;
      expect(innerRadius * mesh.scale.x).toBeGreaterThan(boots);
      expect(outerRadius * mesh.scale.x).toBeLessThan(AMBER_FROM * bot.scale.x);
    } finally {
      await screen.unmount();
    }
  }, 30_000);
});
