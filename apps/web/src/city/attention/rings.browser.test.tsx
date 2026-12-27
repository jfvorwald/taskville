import { Canvas, type RootState } from "@react-three/fiber";
import type { InstancedMesh, Object3D } from "three";
import { describe, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";
import { AgentsLayer } from "../agents/AgentsLayer.tsx";
import { NO_PROJECT } from "../agents/identity.ts";
import { agentScale } from "../agents/scale.ts";
import type { AgentView } from "../agents/types.ts";
import { REQUEST } from "./resources.ts";
import { ringsAt } from "./testRings.ts";

// M11.30: a ring for everyone. A thin quiet one in the project's color under each person, a thick
// amber one in its place under whoever asks, each kind drawn in one instanced draw.

const WAIT = { timeout: 10_000 };

function view(id: string, x: number, extra: Partial<AgentView> = {}): AgentView {
  return {
    id,
    kind: "session",
    activity: "idle",
    placement: { x, y: 0, z: 0, heading: 0 },
    ...extra,
  };
}

const ASKS = { level: "needs_you", kind: "permission", sinceMs: 0 } as const;

let root: RootState | undefined;

function Stage({ agents }: { agents: AgentView[] }) {
  return (
    <div style={{ width: 240, height: 180 }}>
      <Canvas
        camera={{ position: [0, 4, 8], fov: 40 }}
        onCreated={(s) => {
          root = s;
        }}
      >
        <AgentsLayer agents={agents} reducedMotion={true} onLabels={() => {}} />
      </Canvas>
    </div>
  );
}

const held = () => root as RootState;
const scene = () => held().scene;
const body = (id: string) => scene().children.find((o) => o.userData.agentId === id) as Object3D;
const under = (id: string) => ringsAt(body(id));
const kinds = (id: string) => under(id).map((r) => r.kind);
const meshes = () =>
  scene().children.filter((o) => o.name.startsWith("ground-rings-")) as InstancedMesh[];

describe("ground rings", () => {
  it("puts one quiet ring under each person and the amber one under whoever asks", async () => {
    root = undefined;
    const people = [
      view("a", -3),
      view("b", 0, { attention: ASKS }),
      view("c", 3, { kind: "subagent" }),
    ];
    const screen = await render(<Stage agents={people} />);
    await vi.waitFor(() => expect(kinds("b")).toEqual(["request"]), WAIT);
    await vi.waitFor(() => expect([kinds("a"), kinds("c")]).toEqual([["quiet"], ["quiet"]]), WAIT);
    // One instanced draw for each kind, however many people.
    expect(meshes().map((m) => [m.name, m.isInstancedMesh, m.count])).toEqual([
      ["ground-rings-quiet", true, 2],
      ["ground-rings-request", true, 1],
    ]);
    // Also as the renderer counts it: a see-through material with two sides is otherwise drawn
    // once for each.
    const { gl, camera } = held().get();
    const draw = gl.renderBufferDirect;
    const drawn: string[] = [];
    gl.renderBufferDirect = (...args) => {
      if (args[4].name.startsWith("ground-rings-")) drawn.push(args[4].name);
      draw(...args);
    };
    gl.render(scene(), camera);
    gl.renderBufferDirect = draw;
    expect(drawn.sort()).toEqual(["ground-rings-quiet", "ground-rings-request"]);
    const [quiet, asked, helper] = [under("a")[0], under("b")[0], under("c")[0]];
    expect(quiet?.color).toBe(NO_PROJECT);
    expect(asked?.color).toBe(REQUEST);
    // The amber one is clearly the stronger: fuller, and on a bigger shape.
    expect(asked?.alpha ?? 0).toBeGreaterThan(quiet?.alpha ?? 1);
    expect(quiet?.scale).toBeCloseTo(agentScale("session"), 5);
    expect(helper?.scale).toBeCloseTo(agentScale("subagent"), 5);

    await screen.rerender(<Stage agents={[view("a", -3), view("b", 0)]} />);
    await vi.waitFor(() => expect(kinds("b")).toEqual(["quiet"]), WAIT);
    expect(meshes().map((m) => m.count)).toEqual([2, 0]);

    // Nobody left: nothing is left in the scene.
    await screen.rerender(<Stage agents={[]} />);
    await vi.waitFor(() => expect(meshes()).toEqual([]), WAIT);
    await screen.unmount();
  }, 30_000);
});
