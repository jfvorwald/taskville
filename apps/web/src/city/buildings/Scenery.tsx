import { useMemo } from "react";
import { BoxGeometry, Color } from "three";
import type { CityLayout } from "../layout/index.ts";
import { Instances, type InstanceTransform } from "./Instances.tsx";
import type { CityMaterials } from "./materials.ts";

export const POLE_HEIGHT = 2.2;
export const TRUNK_HEIGHT = 0.8;
export const CROWN_SIZE = 1.1;
const HEAD_TINT = new Color("#edf6ff").multiplyScalar(2.1);

/** Lamps and trees, every repeated part drawn with one instanced mesh per shape. */
export function Scenery({ layout, materials }: { layout: CityLayout; materials: CityMaterials }) {
  const geometry = useMemo(
    () => ({
      pole: new BoxGeometry(1, 1, 1),
      head: new BoxGeometry(0.32, 0.2, 0.32),
      trunk: new BoxGeometry(0.25, TRUNK_HEIGHT, 0.25),
      crown: new BoxGeometry(CROWN_SIZE, CROWN_SIZE, CROWN_SIZE),
    }),
    [],
  );
  const items = useMemo(() => {
    const poles: InstanceTransform[] = [];
    const heads: InstanceTransform[] = [];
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
    const trunks: InstanceTransform[] = [];
    const crowns: InstanceTransform[] = [];
    for (const tree of layout.props.trees) {
      trunks.push({ x: tree.x, y: (TRUNK_HEIGHT * tree.scale) / 2, z: tree.z, scale: tree.scale });
      crowns.push({
        x: tree.x,
        y: TRUNK_HEIGHT * tree.scale + (CROWN_SIZE * tree.scale) / 2,
        z: tree.z,
        scale: tree.scale,
      });
    }
    return { poles, heads, trunks, crowns };
  }, [layout, materials]);
  return (
    <group name="scenery" matrixAutoUpdate={false}>
      <Instances
        geometry={geometry.pole}
        material={materials.lambert.lampPole}
        items={items.poles}
      />
      <Instances geometry={geometry.head} material={materials.lampGlow} items={items.heads} />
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
