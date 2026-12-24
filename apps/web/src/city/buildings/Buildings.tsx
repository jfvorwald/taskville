import { useEffect, useMemo } from "react";
import {
  BoxGeometry,
  type BufferGeometry,
  CylinderGeometry,
  ExtrudeGeometry,
  Float32BufferAttribute,
  LatheGeometry,
  MeshLambertMaterial,
  Shape,
  SphereGeometry,
  Vector2,
  Vector3,
} from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import type { CityLayout } from "../layout/index.ts";
import { Instances } from "./Instances.tsx";
import type { CityMaterials } from "./materials.ts";
import { type BuildingPart, buildingParts, type PartShape, windowSites } from "./parts.ts";

function solid(shape: PartShape): BufferGeometry {
  switch (shape) {
    case "sawtooth": {
      const section = new Shape();
      section.moveTo(-0.5, -0.5);
      section.lineTo(0.5, -0.5);
      section.lineTo(0.5, 0.5);
      section.closePath();
      return new ExtrudeGeometry(section, { depth: 1, bevelEnabled: false });
    }
    case "dome":
      return new SphereGeometry(0.5, 20, 9, 0, Math.PI * 2, 0, Math.PI / 2);
    case "drum":
      return new CylinderGeometry(0.5, 0.5, 1, 20);
    case "dish": {
      const profile = [
        [0, 0],
        [0.16, 0],
        [0.34, 0.08],
        [0.5, 0.24],
        [0.5, 0.265],
        [0.47, 0.265],
        [0.35, 0.17],
        [0.17, 0.085],
        [0, 0.065],
      ];
      return new LatheGeometry(
        profile.map(([r, y]) => new Vector2(r, y)),
        20,
      )
        .rotateX(0.5)
        .rotateZ(-0.23);
    }
    case "box":
      return new BoxGeometry(1, 1, 1);
  }
}

/** Bake procedural solids and palette colors into one draw call per landmark. */
function mergeParts(parts: readonly BuildingPart[], materials: CityMaterials): BufferGeometry {
  const size = new Vector3();
  const geometries = parts.map(({ position, size: dimensions, shape, tone }) => {
    const primitive = solid(shape);
    const geometry = primitive.index ? primitive.toNonIndexed() : primitive;
    if (geometry !== primitive) primitive.dispose();
    geometry.center();
    geometry.boundingBox?.getSize(size);
    geometry.scale(dimensions.x / size.x, dimensions.y / size.y, dimensions.z / size.z);
    geometry.computeBoundingBox();

    const base = materials.lambert[tone].color;
    const glass = materials.lambert.glass.color;
    const roof = materials.lambert.roof.color;
    const positions = geometry.getAttribute("position");
    const normals = geometry.getAttribute("normal");
    const uv = geometry.getAttribute("uv");
    const colors: number[] = [];
    for (let i = 0; i < positions.count; i++) {
      const skylight = shape === "sawtooth" && normals.getX(i) > 0.99;
      const dishRim = shape === "dish" && uv.getY(i) >= 0.49 && uv.getY(i) <= 0.63;
      const color = skylight ? glass : dishRim ? roof : base;
      const domeShade = shape === "dome" ? 0.73 + 0.27 * Math.abs(normals.getX(i)) : 1;
      colors.push(color.r * domeShade, color.g * domeShade, color.b * domeShade);
    }
    geometry.setAttribute("color", new Float32BufferAttribute(colors, 3));
    geometry.translate(position.x, position.y, position.z);
    return geometry;
  });
  const merged = mergeGeometries(geometries, false);
  for (const geometry of geometries) geometry.dispose();
  return merged;
}

/**
 * The six work-area buildings: one merged mesh each (tones as vertex colors), plus every window
 * drawn as one instanced mesh. Each mesh lists its part envelopes in `userData.boxes` for the hover glow.
 */
export function Buildings({ layout, materials }: { layout: CityLayout; materials: CityMaterials }) {
  const windowGeometry = useMemo(() => new BoxGeometry(0.27, 0.44, 0.055), []);
  // White, so the vertex colors show as they are; the fade clones it per building.
  const material = useMemo(() => new MeshLambertMaterial({ vertexColors: true }), []);
  const parts = useMemo(
    () => layout.areas.map((area) => ({ id: area.id, parts: buildingParts(area) })),
    [layout],
  );
  // Tone colors are baked in, so a new palette (new materials) rebuilds the geometry.
  const buildings = useMemo(
    () =>
      parts.map((building) => ({
        id: building.id,
        boxes: building.parts.map((p) => ({ position: p.position, size: p.size })),
        geometry: mergeParts(building.parts, materials),
      })),
    [parts, materials],
  );
  useEffect(
    () => () => {
      for (const building of buildings) building.geometry.dispose();
    },
    [buildings],
  );
  useEffect(
    () => () => {
      material.dispose();
      windowGeometry.dispose();
    },
    [material, windowGeometry],
  );
  const windows = useMemo(() => windowSites(layout), [layout]);
  return (
    <group name="buildings" matrixAutoUpdate={false}>
      {buildings.map((building) => (
        <group key={building.id} name={`building-${building.id}`} matrixAutoUpdate={false}>
          <mesh
            geometry={building.geometry}
            material={material}
            userData={{ boxes: building.boxes }}
            matrixAutoUpdate={false}
          />
        </group>
      ))}
      <Instances geometry={windowGeometry} material={materials.windowGlow} items={windows} />
    </group>
  );
}
