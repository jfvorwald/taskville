import { Matrix4, OrthographicCamera, Vector3 } from "three";
import { describe, expect, it, vi } from "vitest";
import { createRig } from "../../../src/city/effects/Celebrations.tsx";
import { CITY_CAMERA, CITY_LAYOUT, cameraPosition } from "../../../src/city/layout/index.ts";
import { agentAnchorId } from "../../../src/city/movement/index.ts";
import { createAnchorSource } from "../../../src/overlays/host/index.ts";
import { gitMerge, handoff, taskCompleted, testGreen } from "./events.ts";

// Review finding 1, rig level: `createRig(anchors).play(celebration, event, nowMs)` returns true
// when the celebration was drawn and false when it could not be (an agent without an anchor).
// Merge burst and shimmer need no agent, so they always return true.

function setup(placed: readonly string[] = []) {
  const anchors = createAnchorSource();
  for (const id of placed) anchors.setAnchor(agentAnchorId(id), [1, 0, 2]);
  const rig = createRig(anchors);
  return { rig, anchors };
}

describe("createRig(...).play reports whether it drew", () => {
  it("confetti: false when the agent is not placed, true when it is", () => {
    const { rig } = setup(["a1"]);
    const confetti = (agentId: string) =>
      ({ kind: "confetti", agentId, particles: 40, durationMs: 1200 }) as const;
    expect(rig.play(confetti("ghost"), taskCompleted("ghost"), 1000)).toBe(false);
    expect(rig.play(confetti("a1"), taskCompleted("a1"), 1000)).toBe(true);
    rig.dispose();
  });

  it("high-five: false when either agent is not placed, true when both are", () => {
    const { rig } = setup(["a1", "a2"]);
    const hf = (fromAgentId: string, toAgentId: string) =>
      ({ kind: "high-five", fromAgentId, toAgentId }) as const;
    expect(rig.play(hf("a1", "ghost"), handoff("a1", "ghost"), 1000)).toBe(false);
    expect(rig.play(hf("ghost", "a2"), handoff("ghost", "a2"), 1000)).toBe(false);
    expect(rig.play(hf("a1", "a2"), handoff("a1", "a2"), 1000)).toBe(true);
    rig.dispose();
  });

  it("merge burst and shimmer always draw", () => {
    const { rig } = setup();
    expect(rig.play({ kind: "merge-burst", area: "archives" }, gitMerge(), 1000)).toBe(true);
    expect(rig.play({ kind: "shimmer", area: "test-lab" }, testGreen("a1"), 1000)).toBe(true);
    rig.dispose();
  });

  it("reduced-motion sparkle over an agent: false when not placed, true when placed", () => {
    const { rig } = setup(["a1"]);
    const sparkle = (agentId: string) =>
      ({ kind: "sparkle", source: "confetti", agentId }) as const;
    expect(rig.play(sparkle("ghost"), taskCompleted("ghost"), 1000)).toBe(false);
    expect(rig.play(sparkle("a1"), taskCompleted("a1"), 1000)).toBe(true);
    rig.dispose();
  });

  it("reduced-motion sparkle for a handoff: false when an agent is not placed, true when both are", () => {
    const { rig } = setup(["a1", "a2"]);
    const sparkle = { kind: "sparkle", source: "high-five" } as const;
    expect(rig.play(sparkle, handoff("a1", "ghost"), 1000)).toBe(false);
    expect(rig.play(sparkle, handoff("a1", "a2"), 1000)).toBe(true);
    rig.dispose();
  });

  it("reduced-motion sparkle for a merge or a shimmer always draws", () => {
    const { rig } = setup();
    expect(rig.play({ kind: "sparkle", source: "merge-burst" }, gitMerge(), 1000)).toBe(true);
    expect(rig.play({ kind: "sparkle", source: "shimmer" }, testGreen("a1"), 1000)).toBe(true);
    rig.dispose();
  });

  it("an undrawn celebration leaves nothing in the played history", () => {
    const { rig } = setup();
    rig.play(
      { kind: "confetti", agentId: "ghost", particles: 40, durationMs: 1200 },
      taskCompleted("ghost"),
      1000,
    );
    expect(rig.history.entries()).toHaveLength(0);
    rig.dispose();
  });
});

// M11.19: an effect stays clear of whoever asks. A burst that could reach them is not thrown; the
// still sparkle above the source says it happened.
describe("an effect beside a request", () => {
  const confetti = { kind: "confetti", agentId: "a1", particles: 40, durationMs: 1200 } as const;
  const kinds = (rig: ReturnType<typeof createRig>) => rig.history.entries().map((e) => e.kind);

  /** `a1` stands at [1, 0, 2]; `asking` is where the figures with a request stand. */
  function beside(...asking: [number, number, number][]) {
    const anchors = createAnchorSource();
    anchors.setAnchor(agentAnchorId("a1"), [1, 0, 2]);
    anchors.setAnchor(agentAnchorId("a2"), [1, 0, 3]);
    return createRig(anchors, () => asking);
  }

  // Breaks if a burst is thrown over the figure next to it.
  it("throws no confetti that could reach a figure that asks", () => {
    const rig = beside([2.5, 0, 2]);
    expect(rig.play(confetti, taskCompleted("a1"), 1000)).toBe(true);
    expect(kinds(rig)).toEqual(["sparkle"]);
    rig.dispose();
  });

  it("throws it where nobody who asks is near", () => {
    const rig = beside([8, 0, 2]);
    expect(rig.play(confetti, taskCompleted("a1"), 1000)).toBe(true);
    expect(kinds(rig)).toEqual(["confetti"]);
    rig.dispose();
  });

  it("keeps the high five and the merge burst clear the same way", () => {
    const archives = CITY_LAYOUT.areas.find((a) => a.id === "archives")?.footprint;
    if (archives === undefined) throw new Error("no archives");
    const near = beside([1.5, 0, 2.5], [archives.cx + 4, 0, archives.cz]);
    near.play({ kind: "high-five", fromAgentId: "a1", toAgentId: "a2" }, handoff("a1", "a2"), 1000);
    near.play({ kind: "merge-burst", area: "archives" }, gitMerge(), 4000);
    expect(kinds(near)).toEqual(["sparkle", "sparkle"]);
    near.dispose();

    const far = beside([archives.cx + 12, 0, archives.cz]);
    far.play({ kind: "merge-burst", area: "archives" }, gitMerge(), 1000);
    expect(kinds(far)).toEqual(["merge-burst"]);
    far.dispose();
  });
});

// M11.19: clear on the ground is not yet clear on screen. The city is seen from above and to one
// side, and a burst thrown behind a figure falls across it.
describe("an effect thrown behind a figure that asks", () => {
  const confetti = { kind: "confetti", agentId: "a1", particles: 40, durationMs: 1200 } as const;
  const SIZE = { width: 800, height: 600 };

  /** The city's own camera, as the anchors hold it once it has drawn. */
  function looked() {
    const camera = new OrthographicCamera(-20, 20, 15, -15, 0.1, 220);
    const at = cameraPosition(CITY_CAMERA);
    camera.position.set(at.x, at.y, at.z);
    camera.lookAt(CITY_CAMERA.target.x, CITY_CAMERA.target.y, CITY_CAMERA.target.z);
    camera.updateMatrixWorld();
    camera.updateProjectionMatrix();
    return new Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
  }

  /** `a1`'s label stands `behind` metres farther from the camera than the figure that asks. */
  function scene(behind: number, asking: boolean) {
    const anchors = createAnchorSource();
    anchors.setProjection(looked().elements, SIZE);
    const aside = behind / Math.SQRT2;
    anchors.setAnchor(agentAnchorId("a1"), [-aside, 4.4, -aside]);
    const rig = createRig(anchors, () => (asking ? [[0, 4.4, 0]] : []));
    return { anchors, rig };
  }

  /** Whether any piece in flight is ever drawn over the head of who stands at the middle. */
  function falls({ anchors, rig }: ReturnType<typeof scene>): boolean {
    const on = (p: [number, number, number]) => anchors.projectPoint(p) as { x: number; y: number };
    // The head: from the shoulders to the crown, as wide as the helmet.
    const middle = on([0, 2.9, 0]);
    const half = { x: on([0.4, 2.9, -0.4]).x - middle.x, y: middle.y - on([0, 3.4, 0]).y };
    // Pieces as a throw can send them: each asks for a direction, a spread and a launch, and
    // these all go toward the camera, far, and low.
    let step = 0;
    vi.spyOn(Math, "random").mockImplementation(() => [0.125, 0.99, 0][step++ % 3] as number);
    rig.play(confetti, taskCompleted("a1"), 1000);
    const camera = { quaternion: new OrthographicCamera().quaternion };
    const piece = new Matrix4();
    const where = new Vector3();
    const size = new Vector3();
    let over = false;
    for (let now = 1000; now <= 2200; now += 20) {
      rig.update(now, camera);
      for (const mesh of rig.group.children) {
        if (!("isInstancedMesh" in mesh) || !mesh.visible) continue;
        const burst = mesh as unknown as import("three").InstancedMesh;
        for (let i = 0; i < burst.count; i += 1) {
          burst.getMatrixAt(i, piece);
          if (size.setFromMatrixScale(piece).x === 0) continue;
          const at = on(where.setFromMatrixPosition(piece).toArray());
          over ||= Math.abs(at.x - middle.x) < half.x && Math.abs(at.y - middle.y) < half.y;
        }
      }
    }
    vi.restoreAllMocks();
    return over;
  }

  it("would fall across the head from behind, though clear of it on the ground", () => {
    const unasked = scene(2.4, false);
    expect(falls(unasked)).toBe(true);
    unasked.rig.dispose();
  });

  // Breaks if only the ground distance is asked.
  it("shows the still star there instead", () => {
    const behind = scene(2.4, true);
    expect(falls(behind)).toBe(false);
    expect(behind.rig.history.entries().map((e) => e.kind)).toEqual(["sparkle"]);
    behind.rig.dispose();
  });

  it("throws it where it is nowhere near on screen either", () => {
    const far = scene(14, true);
    expect(falls(far)).toBe(false);
    expect(far.rig.history.entries().map((e) => e.kind)).toEqual(["confetti"]);
    far.rig.dispose();
  });
});
