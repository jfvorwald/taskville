import { useEffect, useMemo } from "react";
import { BoxGeometry, Color } from "three";
import type { CityLayout } from "../layout/index.ts";
import { flatLitMaterial } from "./flatLit.ts";
import { Instances, type InstanceTransform } from "./Instances.tsx";
import type { CityMaterials } from "./materials.ts";

const SLAB_THICKNESS = 0.26;
const STREET_HEIGHT = 0.014;
/** A road's own depth: none to speak of. Sides it would show are a part of a pixel, and dot. */
const FLAT = 1e-6;
export const PLAZA_HEIGHT = 0.08;
/** How far a building's painted apron reaches past its footprint: short of anyone standing. */
const APRON = 0.3;
const PLANTER = { width: 0.78, height: 0.14 };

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
      // A road of the outer ring runs on to the far side of the one it meets, so that the two
      // make a corner. The others end inside the ring.
      const corner = Math.abs(s.at) >= s.to ? s.width : 0;
      const length = s.to - s.from + corner;
      const mid = (s.from + s.to) / 2;
      const y = STREET_HEIGHT;
      return s.axis === "x"
        ? { x: s.at, y, z: mid, scale: { x: s.width, y: FLAT, z: length } }
        : { x: mid, y, z: s.at, scale: { x: length, y: FLAT, z: s.width } };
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
    // A rim round the raised square.
    const half = (plaza.half * 1.7) / 2;
    const rims: InstanceTransform[] = [];
    for (const side of [-1, 1]) {
      const at = side * (half - 0.07);
      const top = PLAZA_HEIGHT + 0.004;
      rims.push(
        {
          x: plaza.cx + at,
          y: top,
          z: plaza.cz,
          scale: { x: 0.14, y: 0.008, z: half * 2 - 0.28 },
        },
        { x: plaza.cx, y: top, z: plaza.cz + at, scale: { x: half * 2, y: 0.008, z: 0.14 } },
      );
    }
    // Round each building, a paler step on the ground with an edge to it: the plinth's foot.
    // Strips, not one sheet: nothing is painted under the building.
    const aprons: InstanceTransform[] = [];
    const edges: InstanceTransform[] = [];
    for (const {
      footprint: { cx, cz, halfX, halfZ },
    } of layout.areas) {
      const ring = (list: InstanceTransform[], out: number, wide: number, height: number) => {
        const x = halfX + out;
        const z = halfZ + out;
        for (const side of [-1, 1]) {
          list.push(
            {
              x: cx,
              y: height / 2,
              z: cz + side * (z - wide / 2),
              scale: { x: x * 2, y: height, z: wide },
            },
            {
              x: cx + side * (x - wide / 2),
              y: height / 2,
              z: cz,
              scale: { x: wide, y: height, z: (z - wide) * 2 },
            },
          );
        }
      };
      ring(aprons, APRON, APRON, 0.008);
      ring(edges, APRON, 0.08, 0.012);
    }
    const planters = layout.props.trees.map(
      (tree): InstanceTransform => ({
        x: tree.x,
        y: (PLANTER.height * tree.scale) / 2,
        z: tree.z,
        scale: {
          x: PLANTER.width * tree.scale,
          y: PLANTER.height * tree.scale,
          z: PLANTER.width * tree.scale,
        },
      }),
    );
    // A single batch of curb strips, broken lane lines and four pairs of zebra crossings.
    const lines: InstanceTransform[] = [];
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
        lines.push(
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
        if (Math.abs(Math.abs(along) - Math.abs(line.at)) > 2.3) mark(0, along, 0.075, 0.62);
      }
      for (const side of [-1, 1]) {
        const along = side * (Math.abs(line.at) - 1.56);
        for (let i = -2; i <= 2; i++) mark(i * 0.28, along, 0.16, 0.6);
      }
    }
    return { slab, streets, square, marks, paint, lines, border, rims, aprons, edges, planters };
  }, [layout]);
  // Every part of the ground is a box in one flat color, so one mesh draws them all.
  const pieces = useMemo(() => {
    const colored = (list: readonly InstanceTransform[], color: Color) =>
      list.map((item) => ({ ...item, color }));
    const { ground, street, plaza, plazaMark, dark, accent } = materials.lambert;
    const pale = (from: Color, amount: number) => from.clone().lerp(accent.color, amount);
    // Road paint is read from across the city, so it is paler than the accent it is mixed from.
    const roadPaint = accent.color.clone().lerp(new Color(1, 1, 1), 0.5);
    return [
      ...colored(items.slab, ground.color),
      ...colored(items.streets, street.color),
      ...colored(items.square, plaza.color),
      ...colored(items.marks, plazaMark.color.clone().multiplyScalar(1.35)),
      ...colored(items.border, dark.color),
      ...colored(items.paint, accent.color),
      ...colored(items.lines, roadPaint),
      ...colored(items.rims, pale(plaza.color, 0.7)),
      ...colored(items.aprons, pale(ground.color, 0.42)),
      ...colored(items.edges, pale(ground.color, 1).multiplyScalar(1.2)),
      ...colored(items.planters, pale(ground.color, 0.65)),
    ];
  }, [items, materials]);
  // The ground is most of the picture, and all of it flat: lit once per corner, not per pixel.
  const white = useMemo(() => flatLitMaterial(), []);
  useEffect(() => () => white.dispose(), [white]);
  return (
    // Drawn after the buildings and everyone standing: what they cover is then not shaded twice.
    <group name="ground" renderOrder={1} matrixAutoUpdate={false}>
      <Instances geometry={unit} material={white} items={pieces} />
    </group>
  );
}
