import { type Mesh, Vector3 } from "three";
import { createRobot } from "../agents/robot/robot.ts";

// How far the boots of a standing robot reach from the middle of it, measured on the robot as it
// is drawn, at full size. The selection ring goes outside this.

let reach: number | undefined;

export function bootReach(): number {
  if (reach !== undefined) return reach;
  reach = 0;
  const vertex = new Vector3();
  for (const kind of ["courier", "pip"] as const) {
    const robot = createRobot(kind);
    robot.update({
      x: 0,
      z: 0,
      heading: 0,
      work: undefined,
      asking: false,
      carrying: false,
      seconds: 0,
      still: true,
    });
    robot.root.updateMatrixWorld(true);
    for (const name of ["footLeft", "footRight"] as const) {
      for (const boot of robot.bone(name).children) {
        const { position } = (boot as Mesh).geometry.attributes;
        for (let i = 0; i < (position?.count ?? 0); i++) {
          vertex.set(position?.getX(i) ?? 0, position?.getY(i) ?? 0, position?.getZ(i) ?? 0);
          boot.localToWorld(vertex);
          reach = Math.max(reach, Math.hypot(vertex.x, vertex.z));
        }
      }
    }
    robot.dispose();
  }
  return reach;
}
