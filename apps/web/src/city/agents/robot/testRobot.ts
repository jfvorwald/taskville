import type { Material, Object3D, SkinnedMesh } from "three";
import { ROLES } from "./geometry.ts";

// What a browser test can see on a robot in the scene. Not a test file itself.

/** The robot drawn under an agent's group. */
export function robotIn(group: Object3D): SkinnedMesh {
  let found: SkinnedMesh | undefined;
  group.traverse((o) => {
    if ((o as SkinnedMesh).isSkinnedMesh === true) found = o as SkinnedMesh;
  });
  if (found === undefined) throw new Error("No robot in this group");
  return found;
}

export const materialsOf = (group: Object3D): Material[] => robotIn(group).material as Material[];

export const raisesPalm = (group: Object3D): boolean =>
  (robotIn(group).skeleton.getBoneByName("palm")?.scale.x ?? 0) > 0;

export const showsTrouble = (group: Object3D): boolean =>
  materialsOf(group)[ROLES.indexOf("warning")]?.visible === true;
