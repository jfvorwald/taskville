import { Canvas, type RootState } from "@react-three/fiber";
import type { Material, Mesh, Object3D, Sprite } from "three";
import { describe, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";
import { AgentsLayer } from "../agents/AgentsLayer.tsx";
import { ROLES } from "../agents/robot/geometry.ts";
import { materialsOf, raisesPalm, showsTrouble } from "../agents/robot/testRobot.ts";
import type { AgentView } from "../agents/types.ts";
import { ringMaterial } from "./resources.ts";

// The attention marks' lifecycle on a live agent: the ring shows for needs-you, hides when the
// attention clears or turns to waiting or trouble, comes back on the same object, and is taken off
// the agent when it unmounts. The robot raises its palm for needs-you and wears a steady outline
// in trouble. An unparseable `since` gives a steady ring, not a frozen trough.

const FRAME_WAIT = { timeout: 10_000 };
const ID = "a1";

type Attn = AgentView["attention"];

function view(attention: Attn): AgentView {
  return {
    id: ID,
    kind: "session",
    activity: "idle",
    placement: { x: 0, y: 0, z: 0, heading: 0 },
    ...(attention === undefined ? {} : { attention }),
  };
}

let root: RootState | undefined;

function Stage({ agents, reducedMotion }: { agents: AgentView[]; reducedMotion: boolean }) {
  return (
    <div style={{ width: 240, height: 180 }}>
      <Canvas
        camera={{ position: [0, 1.5, 3], fov: 40 }}
        onCreated={(s) => {
          root = s;
        }}
      >
        <AgentsLayer agents={agents} reducedMotion={reducedMotion} onLabels={() => {}} />
      </Canvas>
    </div>
  );
}

async function mount(attention: Attn, reducedMotion: boolean) {
  root = undefined;
  const screen = await render(<Stage agents={[view(attention)]} reducedMotion={reducedMotion} />);
  await vi.waitFor(() => expect(agentGroup()).toBeDefined(), FRAME_WAIT);
  return {
    set: (next: Attn) =>
      screen.rerender(<Stage agents={[view(next)]} reducedMotion={reducedMotion} />),
    remove: () => screen.rerender(<Stage agents={[]} reducedMotion={reducedMotion} />),
    unmount: () => screen.unmount(),
  };
}

function agentGroup(): Object3D | undefined {
  return root?.scene.children.find((o) => o.userData.agentId === ID);
}

/** Waits until `n` more frames were drawn, so the per-frame marks update has run on new props. */
async function frames(n: number): Promise<void> {
  const target = (root?.gl.info.render.frame ?? 0) + n;
  await vi.waitFor(() => expect(root?.gl.info.render.frame).toBeGreaterThanOrEqual(target), {
    timeout: 10_000,
  });
}

function ringOf(g: Object3D | undefined): Mesh | undefined {
  return g?.children.find(
    (c): c is Mesh => c.userData.isHull === true && (c as Mesh).geometry?.type === "RingGeometry",
  );
}

function emoteOf(g: Object3D | undefined): Sprite | undefined {
  return g?.children.find((c): c is Sprite => c.type === "Sprite" && c.userData.isHull === true);
}

describe("attention marks on a live agent", () => {
  it("shows for needs-you, hides when the attention clears or turns to waiting, and reuses its objects", async () => {
    const stage = await mount({ level: "needs_you", kind: "permission", sinceMs: 0 }, true);
    await vi.waitFor(() => expect(ringOf(agentGroup())).toBeDefined(), FRAME_WAIT);
    await frames(2);
    const ring = ringOf(agentGroup()) as Mesh;
    expect(ring.visible).toBe(true);

    await stage.set({ level: "waiting", kind: "turn_ended", sinceMs: 0 });
    await frames(3);
    expect(ring.visible).toBe(false);

    await stage.set({ level: "needs_you", kind: "permission", sinceMs: 0 });
    await frames(3);
    expect(ring.visible).toBe(true);
    // Shown again on the very same objects: nothing is rebuilt.
    expect(ringOf(agentGroup())).toBe(ring);

    await stage.set(undefined);
    await frames(3);
    expect(ring.visible).toBe(false);
    await stage.unmount();
  }, 30_000);

  it("lowers the palm and puts on a steady outline when needs-you becomes trouble", async () => {
    const stage = await mount({ level: "needs_you", kind: "permission", sinceMs: 0 }, false);
    await vi.waitFor(() => expect(ringOf(agentGroup())).toBeDefined(), FRAME_WAIT);
    await frames(2);
    const group = agentGroup() as Object3D;
    const ring = ringOf(group) as Mesh;
    expect([raisesPalm(group), showsTrouble(group), ring.visible]).toEqual([true, false, true]);

    await stage.set({ level: "trouble", kind: "silent", sinceMs: 0 });
    await frames(3);
    expect([raisesPalm(group), showsTrouble(group), ring.visible]).toEqual([false, true, false]);
    const outline = materialsOf(group)[ROLES.indexOf("warning")] as Material;
    const { opacity } = outline;
    await frames(12);
    expect(materialsOf(group)[ROLES.indexOf("warning")]).toBe(outline);
    expect(outline.opacity).toBe(opacity);
    await stage.unmount();
  }, 30_000);

  it("keeps the suit during a request and in trouble", async () => {
    const stage = await mount(undefined, true);
    await vi.waitFor(() => expect(agentGroup()).toBeDefined(), FRAME_WAIT);
    await frames(2);
    const group = agentGroup() as Object3D;
    const suit = () => materialsOf(group)[ROLES.indexOf("suit")];
    const own = suit();
    for (const level of ["needs_you", "trouble", "waiting"] as const) {
      await stage.set({ level, kind: "permission", sinceMs: 0 });
      await frames(3);
      expect(suit()).toBe(own);
    }
    await stage.unmount();
  }, 30_000);

  it("takes the ring and the emote off the agent when it unmounts", async () => {
    const stage = await mount({ level: "needs_you", kind: "permission", sinceMs: 0 }, true);
    await vi.waitFor(() => expect(ringOf(agentGroup())).toBeDefined(), FRAME_WAIT);
    const group = agentGroup() as Object3D;
    const ring = ringOf(group) as Mesh;
    await stage.set({ level: "trouble", kind: "silent", sinceMs: 0 });
    await vi.waitFor(() => expect(emoteOf(group)).toBeDefined(), FRAME_WAIT);
    const emote = emoteOf(group) as Sprite;
    expect(emote).toBeDefined();

    await stage.remove();
    await vi.waitFor(() => expect(agentGroup()).toBeUndefined(), FRAME_WAIT);
    expect(ring.parent).toBeNull();
    expect(emote.parent).toBeNull();
  }, 30_000);

  it("keeps a steady, visible ring for needs-you when since does not parse", async () => {
    // No `sinceMs`, motion allowed: the pulse must not freeze at its trough.
    const stage = await mount({ level: "needs_you", kind: "permission" }, false);
    await vi.waitFor(() => expect(ringOf(agentGroup())).toBeDefined(), FRAME_WAIT);
    await frames(2);
    const ring = ringOf(agentGroup()) as Mesh;
    const trough = ringMaterial(0).opacity;
    const samples: number[] = [];
    for (let i = 0; i < 4; i++) {
      samples.push((ring.material as Material).opacity);
      await frames(8);
    }
    expect(ring.visible).toBe(true);
    expect(new Set(samples).size).toBe(1);
    expect(samples[0]).toBeGreaterThan(trough);
    await stage.unmount();
  }, 30_000);
});
