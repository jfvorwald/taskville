import { useMemo } from "react";
import { BoxGeometry, Color } from "three";
import type { CityLayout } from "../layout/index.ts";
import { LAMP_HEAD_SIZE, LAMP_POLE_HEIGHT } from "./BreakProps.tsx";
import { PLAZA_HEIGHT } from "./Ground.tsx";
import { Instances, type InstanceTransform } from "./Instances.tsx";
import type { CityMaterials } from "./materials.ts";

export const POLE_HEIGHT = 2.2;
export const TRUNK_HEIGHT = 0.8;
export const CROWN_SIZE = 1.1;
const HEAD = { x: 0.32, y: 0.2, z: 0.32 };
const HEAD_TINT = new Color("#edf6ff").multiplyScalar(1.5);
/** A tree's two tiers, together as tall as its crown; the upper is narrower and catches light. */
const LOWER = { height: 0.62, width: 1 };
const UPPER = { height: CROWN_SIZE - LOWER.height, width: 0.68 };
/** From the lowest up; `width` is a share of `CROWN_SIZE`. Their shadows are thrown from these. */
export const CROWN_TIERS = [LOWER, UPPER] as const;
const UPPER_TINT = new Color(1.5, 1.5, 1.5);

/** Lamps and trees, every repeated part drawn with one instanced mesh per shape. */
export function Scenery({ layout, materials }: { layout: CityLayout; materials: CityMaterials }) {
  const geometry = useMemo(
    () => ({
      pole: new BoxGeometry(1, 1, 1),
      head: new BoxGeometry(HEAD.x, HEAD.y, HEAD.z),
      trunk: new BoxGeometry(0.25, TRUNK_HEIGHT, 0.25),
      crown: new BoxGeometry(CROWN_SIZE, CROWN_SIZE, CROWN_SIZE),
    }),
    [],
  );
  const items = useMemo(() => {
    const poles: InstanceTransform[] = [];
    const heads: InstanceTransform[] = [];
    const frame: InstanceTransform[] = [];
    for (const lamp of layout.props.lamps) {
      poles.push(
        { ...lamp, y: POLE_HEIGHT / 2, scale: { x: 0.12, y: POLE_HEIGHT, z: 0.12 } },
        { ...lamp, y: 0.09, scale: { x: 0.23, y: 0.18, z: 0.23 } },
        {
          ...lamp,
          y: POLE_HEIGHT + 0.24,
          scale: { x: 0.41, y: 0.09, z: 0.41 },
          color: materials.lambert.accent.color.clone().lerp(materials.lambert.roof.color, 0.6),
        },
      );
      heads.push({ ...lamp, y: POLE_HEIGHT + 0.1, color: HEAD_TINT });
    }
    // The lamps of the smoke corners, a cube each.
    for (const { x, z, kind } of layout.breakSites.flatMap(({ props }) => props)) {
      if (kind !== "lamp") continue;
      heads.push({
        x,
        y: LAMP_POLE_HEIGHT + LAMP_HEAD_SIZE / 2,
        z,
        scale: {
          x: LAMP_HEAD_SIZE / HEAD.x,
          y: LAMP_HEAD_SIZE / HEAD.y,
          z: LAMP_HEAD_SIZE / HEAD.z,
        },
      });
    }
    const trunks: InstanceTransform[] = [];
    const crowns: InstanceTransform[] = [];
    for (const tree of layout.props.trees) {
      trunks.push({ x: tree.x, y: (TRUNK_HEIGHT * tree.scale) / 2, z: tree.z, scale: tree.scale });
      const tier = ({ height, width }: typeof LOWER, from: number) => ({
        x: tree.x,
        y: (TRUNK_HEIGHT + from + height / 2) * tree.scale,
        z: tree.z,
        scale: {
          x: width * tree.scale,
          y: (height / CROWN_SIZE) * tree.scale,
          z: width * tree.scale,
        },
      });
      crowns.push(tier(LOWER, 0), { ...tier(UPPER, LOWER.height), color: UPPER_TINT });
    }
    // A frame of light round the plaza's lit centre, flat: somebody may stand there.
    const { plaza } = layout;
    for (const side of [-0.6, 0.6]) {
      const y = PLAZA_HEIGHT + 0.004;
      frame.push(
        {
          x: plaza.cx + side,
          y,
          z: plaza.cz,
          scale: { x: 0.07 / HEAD.x, y: 0.04, z: 1.27 / HEAD.z },
        },
        {
          x: plaza.cx,
          y,
          z: plaza.cz + side,
          scale: { x: 1.13 / HEAD.x, y: 0.04, z: 0.07 / HEAD.z },
        },
      );
    }
    return { poles, heads, frame, trunks, crowns };
  }, [layout, materials]);
  return (
    <group name="scenery" matrixAutoUpdate={false}>
      <Instances
        geometry={geometry.pole}
        material={materials.lambert.lampPole}
        items={items.poles}
      />
      <Instances geometry={geometry.head} material={materials.streetGlow} items={items.heads} />
      {/* The plaza's frame is not a street lamp: it keeps its light by day. */}
      <Instances geometry={geometry.head} material={materials.lampGlow} items={items.frame} />
      <Instances
        geometry={geometry.trunk}
        material={materials.lambert.treeTrunk}
        items={items.trunks}
      />
      <Instances
        geometry={geometry.crown}
        material={materials.lambert.treeCrown}
        items={items.crowns}
      />
    </group>
  );
}
