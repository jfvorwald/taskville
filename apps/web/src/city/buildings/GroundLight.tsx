import { useThree } from "@react-three/fiber";
import { useEffect, useLayoutEffect, useMemo } from "react";
import {
  AdditiveBlending,
  CanvasTexture,
  MeshBasicMaterial,
  PlaneGeometry,
  type Scene,
} from "three";
import type { CityLayout } from "../layout/index.ts";
import { LAMP_POLE_HEIGHT } from "./BreakProps.tsx";
import { shapesBuilding } from "./Buildings.tsx";
import { PLAZA_HEIGHT } from "./Ground.tsx";
import { Instances, type InstanceTransform } from "./Instances.tsx";
import type { CityMaterials } from "./materials.ts";
import { buildingParts, doorThreshold } from "./parts.ts";
import { CROWN_SIZE, POLE_HEIGHT, TRUNK_HEIGHT } from "./Scenery.tsx";

type LightPosition = readonly [x: number, y: number, z: number];
const FALLBACK_KEY: LightPosition = [-0.44, 1, 0.34];
const SHADOW_Y = PLAZA_HEIGHT + 0.002;
const sceneKeys = new WeakMap<
  Scene,
  { position: LightPosition; listeners: Set<(position: LightPosition) => void> }
>();

function keyFor(scene: Scene) {
  let key = sceneKeys.get(scene);
  if (!key) {
    key = { position: FALLBACK_KEY, listeners: new Set() };
    sceneKeys.set(scene, key);
  }
  return key;
}

/** Project onto the paving when this scene's key changes, including on a history seek. */
export function setGroundLightKey(scene: Scene, position = FALLBACK_KEY): void {
  const key = keyFor(scene);
  key.position = position;
  for (const listener of key.listeners) listener(position);
}

function textureCanvas(size: number): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  return canvas;
}

function canvasTexture(
  size: number,
  paint: (ctx: CanvasRenderingContext2D) => void,
): CanvasTexture {
  const canvas = textureCanvas(size);
  const ctx = canvas.getContext("2d");
  if (ctx) paint(ctx);
  return new CanvasTexture(canvas);
}

const breakLamps = (layout: CityLayout) =>
  layout.breakSites.flatMap(({ props }) => props.filter(({ kind }) => kind === "lamp"));

/** The silhouettes share one slab-sized texture, redrawn only when the projection changes. */
function groundShadows(layout: CityLayout) {
  const size = 512;
  const { minX, minZ, maxX, maxZ } = layout.bounds;
  const parts = layout.areas.flatMap((area) => buildingParts(area).filter(shapesBuilding));
  const canvas = textureCanvas(size);
  const texture = new CanvasTexture(canvas);
  const ctx = canvas.getContext("2d");
  let lastX = Number.NaN;
  let lastZ = Number.NaN;

  function project([x, y, z]: LightPosition) {
    // One step moves the tip of Dispatch's shadow by about one texel.
    const alongX = Math.round((-128 * x) / y) / 128;
    const alongZ = Math.round((-128 * z) / y) / 128;
    if (!ctx || (alongX === lastX && alongZ === lastZ)) return;
    lastX = alongX;
    lastZ = alongZ;
    ctx.resetTransform();
    ctx.clearRect(0, 0, size, size);
    ctx.scale(size / (maxX - minX), size / (maxZ - minZ));
    ctx.translate(-minX, -minZ);
    const directionX = Math.sign(alongX) || 1;
    const directionZ = Math.sign(alongZ) || -1;
    const silhouette = (
      x: number,
      z: number,
      w: number,
      d: number,
      bottom: number,
      top: number,
    ) => {
      const from = Math.max(0, bottom - SHADOW_Y);
      const rise = top - SHADOW_Y - from;
      const nearX = x - (directionX * w) / 2 + alongX * from;
      const farX = nearX + directionX * w;
      const farZ = z + (directionZ * d) / 2 + alongZ * from;
      const nearZ = farZ - directionZ * d;
      const dx = alongX * rise;
      const dz = alongZ * rise;
      ctx.moveTo(nearX, farZ);
      ctx.lineTo(nearX + dx, farZ + dz);
      ctx.lineTo(farX + dx, farZ + dz);
      ctx.lineTo(farX + dx, nearZ + dz);
      ctx.lineTo(farX, nearZ);
      ctx.lineTo(nearX, nearZ);
      ctx.closePath();
    };

    ctx.filter = "blur(1.5px)";
    ctx.fillStyle = "rgba(255, 255, 255, 0.44)";
    ctx.beginPath();
    for (const { position, size } of parts) {
      silhouette(
        position.x,
        position.z,
        size.x,
        size.z,
        position.y - size.y / 2,
        position.y + size.y / 2,
      );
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
    for (const { x, z, halfX, halfZ } of breakLamps(layout)) {
      silhouette(x, z, halfX * 2, halfZ * 2, 0, LAMP_POLE_HEIGHT);
    }
    ctx.fill();

    // A soft dark foot all round each building, on the side the light falls from too.
    ctx.filter = "blur(7px)";
    ctx.fillStyle = "rgba(255, 255, 255, 0.34)";
    ctx.beginPath();
    for (const { footprint } of layout.areas) {
      const { cx, cz, halfX, halfZ } = footprint;
      ctx.rect(cx - halfX - 0.55, cz - halfZ - 0.55, halfX * 2 + 1.1, halfZ * 2 + 1.1);
    }
    ctx.fill();

    // Keep the stronger contact near the footing, with a shorter, sharper projected edge.
    ctx.filter = "blur(1.1px)";
    ctx.fillStyle = "rgba(255, 255, 255, 0.36)";
    ctx.beginPath();
    for (const { footprint } of layout.areas) {
      const { cx, cz, halfX, halfZ } = footprint;
      silhouette(cx, cz, halfX * 2 + 0.24, halfZ * 2 + 0.24, 0, 0.58);
    }
    ctx.fill();
    texture.needsUpdate = true;
  }

  return { texture, project };
}

/** Projected contact shadows and two batches of local light on the ground. */
export function GroundLight({
  layout,
  materials,
}: {
  layout: CityLayout;
  materials: CityMaterials;
}) {
  const scene = useThree((state) => state.scene);
  const shadows = useMemo(() => groundShadows(layout), [layout]);
  useLayoutEffect(() => {
    const key = keyFor(scene);
    shadows.project(key.position);
    key.listeners.add(shadows.project);
    return () => {
      key.listeners.delete(shadows.project);
    };
  }, [scene, shadows]);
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
      gradient.addColorStop(0.56, "rgba(255,255,255,0.27)");
      gradient.addColorStop(1, "rgba(255,255,255,0)");
      ctx.fillStyle = gradient;
      ctx.fillRect(-32, -16, 64, 64);
    });
    const plane = new PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
    const contact = new MeshBasicMaterial({
      map: shadows.texture,
      color: "#06101d",
      transparent: true,
      opacity: 0.73,
      depthWrite: false,
    });
    const spill = new MeshBasicMaterial({
      map: spillMap,
      transparent: true,
      opacity: 0.3,
      depthWrite: false,
      blending: AdditiveBlending,
    });
    const thresholds = spill.clone();
    thresholds.map = thresholdMap;
    thresholds.opacity = 0.82;
    return { spillMap, thresholdMap, plane, contact, spill, thresholds };
  }, [shadows]);
  useEffect(
    () => () => {
      shadows.texture.dispose();
      resources.spillMap.dispose();
      resources.thresholdMap.dispose();
      resources.plane.dispose();
      resources.contact.dispose();
      resources.spill.dispose();
      resources.thresholds.dispose();
    },
    [resources, shadows],
  );

  const items = useMemo(() => {
    const { minX, minZ, maxX, maxZ } = layout.bounds;
    const contacts: InstanceTransform[] = [
      {
        x: (minX + maxX) / 2,
        y: SHADOW_Y,
        z: (minZ + maxZ) / 2,
        scale: { x: maxX - minX, y: 1, z: maxZ - minZ },
      },
    ];
    const thresholds = layout.areas.map((area): InstanceTransform => {
      const door = doorThreshold(area);
      return {
        x: door.x,
        y: 0.086,
        z: door.z + 0.96,
        scale: { x: 3.7, y: 1, z: 3.8 },
      };
    });
    const spills: InstanceTransform[] = [];
    for (const lamp of [...layout.props.lamps, ...breakLamps(layout)]) {
      spills.push({ x: lamp.x, y: 0.085, z: lamp.z, scale: { x: 2.7, y: 1, z: 2.7 } });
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
