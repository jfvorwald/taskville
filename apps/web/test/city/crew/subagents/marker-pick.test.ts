import { BoxGeometry, Group, Mesh, OrthographicCamera, Raycaster, Sprite, Vector2 } from "three";
import { describe, expect, it } from "vitest";
import { onTopOfScene, PILL_SIZE } from "../../../../src/city/crew/subagents/resources.ts";
import { createPicker } from "../../../../src/city/interaction/pick.ts";

// The "+N crew" pill is drawn over the buildings, so a click on it means the pill.

function scene() {
  const camera = new OrthographicCamera(-5, 5, 5, -5, 0.1, 100);
  camera.position.set(0, 0, 20);
  camera.updateMatrixWorld(true);
  const building = new Group();
  building.name = "building-workshop";
  building.add(new Mesh(new BoxGeometry(4, 4, 4)));
  const pill = new Sprite();
  pill.userData.crewControl = true;
  pill.raycast = onTopOfScene;
  // Behind the building.
  pill.position.z = -6;
  pill.scale.set(...PILL_SIZE, 1);
  for (const o of [building, pill]) o.updateMatrixWorld(true);
  return { camera, building, pill };
}

describe("picking the +N crew pill", () => {
  it("finds the pill where it shows through a building", () => {
    const { camera, building, pill } = scene();
    const picker = createPicker();
    expect(picker.pick(0, 0, camera, [building, pill])).toBeNull();
    expect(picker.control).toBe(pill);
  });

  it("finds the pill drawn on top where two overlap, in any order", () => {
    const { camera, building, pill } = scene();
    const top = pill.clone();
    top.raycast = onTopOfScene;
    const picker = createPicker();
    // Nearer, or as near and added later: three.js draws that one last.
    for (const z of [-5, -6]) {
      top.position.z = z;
      top.updateMatrixWorld(true);
      for (const order of [
        [building, pill, top],
        [building, top, pill],
      ]) {
        picker.pick(0, 0, camera, order);
        expect(picker.control, `z ${z}`).toBe(top);
      }
    }
  });

  it("lets every pointer through a pill whose crew is out of sight", () => {
    const { camera, pill } = scene();
    const family = new Group().add(pill);
    const ray = new Raycaster();
    ray.setFromCamera(new Vector2(0, 0), camera);
    expect(ray.intersectObject(pill)).toHaveLength(1);
    family.visible = false;
    expect(ray.intersectObject(pill)).toHaveLength(0);
  });

  it("finds the building beside the pill, and where the pill is hidden", () => {
    const { camera, building, pill } = scene();
    const picker = createPicker();
    // The clear corner outside its round end is not the pill.
    expect(picker.pick(0.145, 0.045, camera, [building, pill])).toBe("area:workshop");
    expect(picker.pick(0.145, 0, camera, [building, pill])).toBeNull();
    // Nor is the clear edge around it.
    expect(picker.pick(0, 0.0485, camera, [building, pill])).toBe("area:workshop");
    expect(picker.pick(0.3, 0, camera, [building, pill])).toBe("area:workshop");
    pill.visible = false;
    expect(picker.pick(0, 0, camera, [building, pill])).toBe("area:workshop");
    expect(picker.control).toBeNull();
  });
});
