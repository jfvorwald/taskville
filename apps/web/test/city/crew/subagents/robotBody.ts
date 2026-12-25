import { BufferAttribute, BufferGeometry, Vector3 } from "three";
import { ROLES, type RobotKind } from "../../../../src/city/agents/robot/geometry.ts";
import { createRobot } from "../../../../src/city/agents/robot/robot.ts";

/**
 * The robot as drawn standing, without its contact shadow and outlines, in the coordinates of its
 * agent group at scale 1.
 */
export function standingBody(kind: RobotKind): BufferGeometry {
  const { root, mesh, bone } = createRobot(kind);
  root.updateMatrixWorld(true);
  const { geometry } = mesh;
  const skin = geometry.getAttribute("skinIndex");
  const names = mesh.skeleton.bones.map(({ name }) => name);
  const index = geometry.index;
  if (index === null) throw new Error("The robot geometry has no index");
  const used = new Set<number>();
  geometry.groups.forEach(({ start, count }, role) => {
    if (["shadow", "outline", "warning"].includes(ROLES[role] as string)) return;
    for (let i = start; i < start + count; i++) used.add(index.getX(i));
  });
  const points: number[] = [];
  const at = new Vector3();
  for (const i of used) {
    // Props and the palm are folded away to a point.
    const name = names[skin.getX(i)] as Parameters<typeof bone>[0];
    if (bone(name).scale.x === 0) continue;
    mesh.getVertexPosition(i, at).applyMatrix4(mesh.matrixWorld);
    points.push(at.x, at.y, at.z);
  }
  return new BufferGeometry().setAttribute(
    "position",
    new BufferAttribute(new Float32Array(points), 3),
  );
}
