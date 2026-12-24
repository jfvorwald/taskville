import { useEffect, useMemo } from "react";
import { AdditiveBlending, CanvasTexture, MeshBasicMaterial, PlaneGeometry } from "three";
import type { CityLayout } from "../layout/index.ts";
import { Instances, type InstanceTransform } from "./Instances.tsx";
import type { CityMaterials } from "./materials.ts";
import { buildingParts, doorThreshold } from "./parts.ts";
import { CROWN_SIZE, POLE_HEIGHT, TRUNK_HEIGHT } from "./Scenery.tsx";

function canvasTexture(
  size: number,
  paint: (ctx: CanvasRenderingContext2D) => void,
): CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (ctx) paint(ctx);
  return new CanvasTexture(canvas);
}

/** Bake the fixed diagonal of the key light into a single silhouette map clipped to the slab. */
function groundShadows(layout: CityLayout): CanvasTexture {
  const size = 512;
  const { minX, minZ, maxX, maxZ } = layout.bounds;
  return canvasTexture(size, (ctx) => {
    ctx.scale(size / (maxX - minX), size / (maxZ - minZ));
    ctx.translate(-minX, -minZ);
    const silhouette = (
      x: number,
      z: number,
      w: number,
      d: number,
      bottom: number,
      top: number,
    ) => {
      const left = x - w / 2 + 0.44 * bottom;
      const right = left + w;
      const north = z - d / 2 - 0.34 * bottom;
      const south = north + d;
      const eastward = 0.44 * (top - bottom);
      const northward = -0.34 * (top - bottom);
      ctx.moveTo(left, north);
      ctx.lineTo(left + eastward, north + northward);
      ctx.lineTo(right + eastward, north + northward);
      ctx.lineTo(right + eastward, south + northward);
      ctx.lineTo(right, south);
      ctx.lineTo(left, south);
      ctx.closePath();
    };

    ctx.filter = "blur(2px)";
    ctx.fillStyle = "rgba(255, 255, 255, 0.55)";
    ctx.beginPath();
    for (const area of layout.areas) {
      for (const { position, size, role, tone } of buildingParts(area)) {
        if (role === "trim" && tone !== "wall") continue;
        silhouette(
          position.x,
          position.z,
          size.x,
          size.z,
          position.y - size.y / 2,
          position.y + size.y / 2,
        );
      }
    }
    for (const tree of layout.props.trees) {
      const trunk = TRUNK_HEIGHT * tree.scale;
      const crown = CROWN_SIZE * tree.scale;
      silhouette(tree.x, tree.z, 0.25 * tree.scale, 0.25 * tree.scale, 0, trunk);
      silhouette(tree.x, tree.z, crown, crown, trunk, trunk + crown);
    }
    for (const lamp of layout.props.lamps) {
      silhouette(lamp.x, lamp.z, 0.12, 0.12, 0, POLE_HEIGHT);
    }
    silhouette(layout.plaza.cx, layout.plaza.cz, 1.68, 1.68, 0.08, 0.99);
    ctx.fill();

    ctx.filter = "blur(3px)";
    ctx.fillStyle = "rgba(255, 255, 255, 0.48)";
    ctx.beginPath();
    for (const { footprint } of layout.areas) {
      const { cx, cz, halfX, halfZ } = footprint;
      ctx.rect(cx - halfX - 0.19, cz - halfZ - 0.19, halfX * 2 + 0.38, halfZ * 2 + 0.38);
    }
    ctx.fill();
  });
}

/** Projected contact shadows and two batches of local light on the ground. */
export function GroundLight({
  layout,
  materials,
}: {
  layout: CityLayout;
  materials: CityMaterials;
}) {
  const shadowMap = useMemo(() => groundShadows(layout), [layout]);
  const resources = useMemo(() => {
    const spillMap = canvasTexture(64, (ctx) => {
      const gradient = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
      gradient.addColorStop(0, "rgba(255,255,255,0.94)");
      gradient.addColorStop(0.55, "rgba(255,255,255,0.42)");
      gradient.addColorStop(1, "rgba(255,255,255,0)");
      ctx.fillStyle = gradient;
      ctx.fillRect(0, 0, 64, 64);
    });
    // The brightest part meets the sill, then tapers across the paving.
    const thresholdMap = canvasTexture(64, (ctx) => {
      ctx.translate(32, 16);
      ctx.scale(1, 1.57);
      const gradient = ctx.createRadialGradient(0, 0, 0, 0, 0, 29);
      gradient.addColorStop(0, "rgba(255,255,255,0.93)");
      gradient.addColorStop(0.22, "rgba(255,255,255,0.61)");
      gradient.addColorStop(0.56, "rgba(255,255,255,0.2)");
      gradient.addColorStop(1, "rgba(255,255,255,0)");
      ctx.fillStyle = gradient;
      ctx.fillRect(-32, -16, 64, 64);
    });
    const plane = new PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
    const contact = new MeshBasicMaterial({
      map: shadowMap,
      color: "#06101d",
      transparent: true,
      opacity: 0.73,
      depthWrite: false,
    });
    const spill = new MeshBasicMaterial({
      map: spillMap,
      transparent: true,
      opacity: 0.22,
      depthWrite: false,
      blending: AdditiveBlending,
    });
    const thresholds = spill.clone();
    thresholds.map = thresholdMap;
    thresholds.opacity = 0.74;
    return { spillMap, thresholdMap, plane, contact, spill, thresholds };
  }, [shadowMap]);
  useEffect(
    () => () => {
      shadowMap.dispose();
      resources.spillMap.dispose();
      resources.thresholdMap.dispose();
      resources.plane.dispose();
      resources.contact.dispose();
      resources.spill.dispose();
      resources.thresholds.dispose();
    },
    [resources, shadowMap],
  );

  const items = useMemo(() => {
    const { minX, minZ, maxX, maxZ } = layout.bounds;
    const contacts: InstanceTransform[] = [
      {
        x: (minX + maxX) / 2,
        y: 0.082,
        z: (minZ + maxZ) / 2,
        scale: { x: maxX - minX, y: 1, z: maxZ - minZ },
      },
    ];
    const thresholds = layout.areas.map((area): InstanceTransform => {
      const door = doorThreshold(area);
      return {
        x: door.x,
        y: 0.086,
        z: door.z + 0.62,
        scale: { x: 2.18, y: 1, z: 2.36 },
      };
    });
    const spills: InstanceTransform[] = [];
    for (const lamp of layout.props.lamps) {
      spills.push({ x: lamp.x, y: 0.085, z: lamp.z, scale: { x: 1.65, y: 1, z: 1.65 } });
    }
    spills.push({
      x: layout.plaza.cx,
      y: 0.095,
      z: layout.plaza.cz,
      scale: { x: 4.8, y: 1, z: 4.8 },
    });
    return { contacts, spills, thresholds };
  }, [layout]);

  // Share the lamp material's live color so the spill follows the same clock and palette.
  resources.spill.color = materials.lampGlow.color;
  resources.thresholds.color = materials.lampGlow.color;
  return (
    <group name="ground-light" matrixAutoUpdate={false}>
      <Instances geometry={resources.plane} material={resources.contact} items={items.contacts} />
      <Instances geometry={resources.plane} material={resources.spill} items={items.spills} />
      <Instances
        geometry={resources.plane}
        material={resources.thresholds}
        items={items.thresholds}
      />
    </group>
  );
}
