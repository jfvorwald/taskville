import { useCallback, useLayoutEffect, useRef } from "react";
import {
  type BufferGeometry,
  Color,
  type ColorRepresentation,
  type InstancedMesh,
  type Material,
  Object3D,
} from "three";

export interface InstanceTransform {
  x: number;
  y: number;
  z: number;
  yaw?: number;
  color?: ColorRepresentation;
  /** One number for a uniform scale, or per-axis sizes for a stretched unit box. */
  scale?: number | { x: number; y: number; z: number };
}

const scratch = new Object3D();
const tint = new Color();

/**
 * One instanced mesh for a repeated part (windows, lamps, trees). Transforms are written once
 * when the list changes; nothing is allocated per frame. A new geometry or material is set on the
 * same mesh, so that what somebody wrote to it since stays (a faded building's windows).
 */
export function Instances({
  geometry,
  material,
  items,
  tints,
}: {
  geometry: BufferGeometry;
  material: Material;
  items: readonly InstanceTransform[];
  /** Colors that change while the items stay put, one for each item. */
  tints?: readonly Color[];
}) {
  const placed = useRef<InstancedMesh | null>(null);
  // A ref callback, not an effect: a new count rebuilds the mesh and React calls it with that one.
  const place = useCallback(
    (mesh: InstancedMesh | null) => {
      placed.current = mesh;
      if (!mesh) return;
      // Static: the mesh sits at the origin, so its matrix is composed once and never again.
      mesh.updateMatrix();
      const colored = mesh.instanceColor !== null || items.some(({ color }) => color !== undefined);
      items.forEach((item, i) => {
        scratch.position.set(item.x, item.y, item.z);
        scratch.rotation.set(0, item.yaw ?? 0, 0);
        const scale = item.scale ?? 1;
        if (typeof scale === "number") scratch.scale.setScalar(scale);
        else scratch.scale.set(scale.x, scale.y, scale.z);
        scratch.updateMatrix();
        mesh.setMatrixAt(i, scratch.matrix);
        if (colored) mesh.setColorAt(i, tint.set(item.color ?? 0xffffff));
      });
      mesh.count = items.length;
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      mesh.computeBoundingSphere();
    },
    [items],
  );
  // The colors alone are written again: the transforms keep what was done to them since.
  useLayoutEffect(() => {
    const mesh = placed.current;
    if (!mesh || !tints) return;
    tints.forEach((color, i) => {
      mesh.setColorAt(i, color);
    });
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  }, [tints]);
  return (
    <instancedMesh
      key={items.length}
      ref={place}
      // Props, not constructor arguments: a palette change then keeps the mesh.
      args={[undefined, undefined, Math.max(items.length, 1)]}
      geometry={geometry}
      material={material}
      frustumCulled={false}
      matrixAutoUpdate={false}
    />
  );
}
