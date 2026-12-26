import { useEffect, useMemo } from "react";
import { BoxGeometry, type Color, MeshLambertMaterial } from "three";
import type { CityLayout } from "../layout/index.ts";
import { Instances, type InstanceTransform } from "./Instances.tsx";
import type { CityMaterials } from "./materials.ts";

const SLAB_THICKNESS = 0.26;
const STREET_HEIGHT = 0.014;
export const PLAZA_HEIGHT = 0.08;

/** The ground slab, the streets and the plaza as flat boxes, in one instanced mesh. */
export function Ground({ layout, materials }: { layout: CityLayout; materials: CityMaterials }) {
  const unit = useMemo(() => new BoxGeometry(1, 1, 1), []);
  const items = useMemo(() => {
    const { bounds, plaza } = layout;
    const slab: InstanceTransform[] = [
      {
        x: (bounds.minX + bounds.maxX) / 2,
        y: -SLAB_THICKNESS / 2,
        z: (bounds.minZ + bounds.maxZ) / 2,
        scale: { x: bounds.maxX - bounds.minX, y: SLAB_THICKNESS, z: bounds.maxZ - bounds.minZ },
      },
    ];
    const streets = layout.streets.map((s): InstanceTransform => {
      const length = s.to - s.from;
      const mid = (s.from + s.to) / 2;
      return s.axis === "x"
        ? {
            x: s.at,
            y: STREET_HEIGHT / 2,
            z: mid,
            scale: { x: s.width, y: STREET_HEIGHT, z: length },
          }
        : {
            x: mid,
            y: STREET_HEIGHT / 2,
            z: s.at,
            scale: { x: length, y: STREET_HEIGHT, z: s.width },
          };
    });
    const square: InstanceTransform[] = [
      {
        x: plaza.cx,
        y: PLAZA_HEIGHT / 2,
        z: plaza.cz,
        scale: { x: plaza.half * 1.7, y: PLAZA_HEIGHT, z: plaza.half * 1.7 },
      },
    ];
    const width = bounds.maxX - bounds.minX;
    const depth = bounds.maxZ - bounds.minZ;
    const border: InstanceTransform[] = [
      {
        x: slab[0].x,
        y: -0.63,
        z: slab[0].z,
        scale: { x: width - 0.06, y: 0.74, z: depth - 0.06 },
      },
    ];
    const marks: InstanceTransform[] = [
      { x: plaza.cx, y: PLAZA_HEIGHT + 0.003, z: plaza.cz, scale: { x: 1.04, y: 0.006, z: 1.04 } },
    ];
    const paint: InstanceTransform[] = [];
    // Inlaid outline around the luminous square at the four-way safe stop.
    for (const side of [-0.82, 0.82]) {
      paint.push(
        {
          x: plaza.cx + side,
          y: PLAZA_HEIGHT + 0.003,
          z: plaza.cz,
          scale: { x: 0.055, y: 0.006, z: 1.64 },
        },
        {
          x: plaza.cx,
          y: PLAZA_HEIGHT + 0.003,
          z: plaza.cz + side,
          scale: { x: 1.64, y: 0.006, z: 0.055 },
        },
      );
    }
    // A single batch of curb strips, broken lane lines and four pairs of zebra crossings.
    for (const x of [bounds.minX + 0.12, bounds.maxX - 0.12]) {
      paint.push({ x, y: 0.01, z: slab[0].z, scale: { x: 0.045, y: 0.012, z: depth - 0.24 } });
    }
    for (const z of [bounds.minZ + 0.12, bounds.maxZ - 0.12]) {
      paint.push({ x: slab[0].x, y: 0.01, z, scale: { x: width - 0.24, y: 0.012, z: 0.045 } });
    }
    for (const line of layout.streets) {
      // Leave the outer pavement and the crossing approaches clear.
      if (Math.abs(line.at) >= Math.abs(line.to)) continue;
      const mark = (offset: number, along: number, w: number, length: number) =>
        paint.push(
          line.axis === "x"
            ? {
                x: line.at + offset,
                y: STREET_HEIGHT + 0.008,
                z: along,
                scale: { x: w, y: 0.012, z: length },
              }
            : {
                x: along,
                y: STREET_HEIGHT + 0.008,
                z: line.at + offset,
                scale: { x: length, y: 0.012, z: w },
              },
        );
      for (let along = line.from + 1.25; along < line.to; along += 1.5) {
        if (Math.abs(Math.abs(along) - Math.abs(line.at)) > 2.3) mark(0, along, 0.045, 0.52);
      }
      for (const side of [-1, 1]) {
        const along = side * (Math.abs(line.at) - 1.56);
        for (let i = -2; i <= 2; i++) mark(i * 0.28, along, 0.13, 0.52);
      }
    }
    return { slab, streets, square, marks, paint, border };
  }, [layout]);
  // Every part of the ground is a box in one flat color, so one mesh draws them all.
  const pieces = useMemo(() => {
    const colored = (list: readonly InstanceTransform[], color: Color) =>
      list.map((item) => ({ ...item, color }));
    const { ground, street, plaza, plazaMark, dark, accent } = materials.lambert;
    return [
      ...colored(items.slab, ground.color),
      ...colored(items.streets, street.color),
      ...colored(items.square, plaza.color),
      ...colored(items.marks, plazaMark.color),
      ...colored(items.border, dark.color),
      ...colored(items.paint, accent.color),
    ];
  }, [items, materials]);
  const white = useMemo(() => new MeshLambertMaterial(), []);
  useEffect(() => () => white.dispose(), [white]);
  return (
    // Drawn after the buildings and everyone standing: what they cover is then not shaded twice.
    <group name="ground" renderOrder={1} matrixAutoUpdate={false}>
      <Instances geometry={unit} material={white} items={pieces} />
    </group>
  );
}
