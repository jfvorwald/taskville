import { type InstancedMesh, Matrix4, Object3D, Scene, Vector3 } from "three";
import { describe, expect, it } from "vitest";
import { agentScale } from "../../../src/city/agents/scale.ts";
import { addGroundRing, type GroundRing } from "../../../src/city/attention/rings.ts";
import { PLAZA_HEIGHT } from "../../../src/city/buildings/Ground.tsx";

/** What the renderer does before it draws. */
function beforeDraw(scene: Scene): void {
  scene.updateMatrixWorld();
  (scene.onBeforeRender as () => void)();
}

const mesh = (scene: Scene, kind: "quiet" | "request") =>
  scene.getObjectByName(`ground-rings-${kind}`) as InstancedMesh;

function placeOf(rings: InstancedMesh, i: number): Vector3 {
  const matrix = new Matrix4();
  rings.getMatrixAt(i, matrix);
  return new Vector3().setFromMatrixPosition(matrix);
}

function lay(scene: Scene, ring: Partial<GroundRing> = {}) {
  const root = new Object3D();
  scene.add(root);
  const laid: GroundRing = { root, color: "#09ae82", request: null, ...ring };
  return { root, laid, remove: addGroundRing(scene, laid) };
}

describe("the ground rings", () => {
  it.each(["session", "subagent"] as const)("lie on top of the raised plaza for a %s", (kind) => {
    const scene = new Scene();
    const { root, laid, remove } = lay(scene);
    root.scale.setScalar(agentScale(kind));
    for (const request of [null, 1]) {
      laid.request = request;
      beforeDraw(scene);
      const { y } = placeOf(mesh(scene, request === null ? "quiet" : "request"), 0);
      expect(y).toBeGreaterThan(PLAZA_HEIGHT + 0.01);
      expect(y).toBeLessThan(PLAZA_HEIGHT + 0.05);
    }
    remove();
  });

  it("draws none for a body that is out of sight, and weakens a dimmed or fading one", () => {
    const scene = new Scene();
    const one = lay(scene);
    const two = lay(scene);
    const alphaOf = (i: number) => mesh(scene, "quiet").geometry.getAttribute("ringAlpha").getX(i);
    beforeDraw(scene);
    const full = alphaOf(0);
    one.root.userData.dimmed = true;
    two.root.userData.fade = 0.5;
    beforeDraw(scene);
    expect(alphaOf(0)).toBeLessThan(full / 2);
    expect(alphaOf(1)).toBeCloseTo(full / 2, 5);
    one.root.visible = false;
    two.root.removeFromParent();
    beforeDraw(scene);
    expect(mesh(scene, "quiet").count).toBe(0);
    one.remove();
    two.remove();
  });

  it("make room for more people than they started with, and leave nothing behind", () => {
    const scene = new Scene();
    const before = scene.onBeforeRender;
    const all = Array.from({ length: 70 }, () => lay(scene));
    beforeDraw(scene);
    expect(mesh(scene, "quiet").count).toBe(70);
    for (const one of all) one.remove();
    expect(mesh(scene, "quiet")).toBeUndefined();
    expect(mesh(scene, "request")).toBeUndefined();
    expect(scene.onBeforeRender).toBe(before);
  });
});
