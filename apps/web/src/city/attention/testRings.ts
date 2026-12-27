import { Color, type InstancedMesh, Matrix4, type Object3D, Quaternion, Vector3 } from "three";

/** One ground ring as it is drawn. For tests only. */
export interface DrawnRing {
  kind: "quiet" | "request";
  alpha: number;
  /** Its size against a full-size one. */
  scale: number;
  color: string;
}

/** The rings drawn under this body, read back from the two instanced meshes of its scene. */
export function ringsAt(body: Object3D): DrawnRing[] {
  let scene = body;
  while (scene.parent !== null) scene = scene.parent;
  const at = body.getWorldPosition(new Vector3());
  const matrix = new Matrix4();
  const position = new Vector3();
  const scale = new Vector3();
  const color = new Color();
  const found: DrawnRing[] = [];
  for (const kind of ["quiet", "request"] as const) {
    const mesh = scene.getObjectByName(`ground-rings-${kind}`) as InstancedMesh | undefined;
    for (let i = 0; i < (mesh?.count ?? 0); i++) {
      const rings = mesh as InstancedMesh;
      rings.getMatrixAt(i, matrix);
      matrix.decompose(position, new Quaternion(), scale);
      if (Math.hypot(position.x - at.x, position.z - at.z) > 0.01) continue;
      if (rings.instanceColor !== null) rings.getColorAt(i, color);
      else color.copy((rings.material as unknown as { color: Color }).color);
      found.push({
        kind,
        alpha: rings.geometry.getAttribute("ringAlpha").getX(i),
        scale: scale.x,
        color: `#${color.getHexString()}`,
      });
    }
  }
  return found;
}
