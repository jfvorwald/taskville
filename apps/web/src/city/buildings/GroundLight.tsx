import { useThree } from "@react-three/fiber";
import { useEffect, useLayoutEffect, useMemo } from "react";
import {
  AdditiveBlending,
  BufferAttribute,
  BufferGeometry,
  CanvasTexture,
  Color,
  DynamicDrawUsage,
  MeshBasicMaterial,
  PlaneGeometry,
  type Scene,
} from "three";
import type { CityLayout } from "../layout/index.ts";
import { duskShare } from "../lighting/emissive.ts";
import { LAMP_POLE_HEIGHT } from "./BreakProps.tsx";
import { shapesBuilding } from "./Buildings.tsx";
import { PLAZA_HEIGHT } from "./Ground.tsx";
import { Instances, type InstanceTransform } from "./Instances.tsx";
import { type CityMaterials, useEmissiveLevel } from "./materials.ts";
import { buildingParts, doorThreshold } from "./parts.ts";
import { CROWN_SIZE, CROWN_TIERS, POLE_HEIGHT, TRUNK_HEIGHT } from "./Scenery.tsx";

type LightPosition = readonly [x: number, y: number, z: number];
const FALLBACK_KEY: LightPosition = [-0.44, 1, 0.34];
const SHADOW_Y = PLAZA_HEIGHT + 0.002;
/** As the spill's own color has it. */
const PLAZA_TINT = new Color(1, 1, 1);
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

/** The shadow texture is laid in cells of this many across the slab. */
const CELLS = 64;

/** An empty list of quads that can be laid again. */
function quadList(most: number) {
  const positions = new BufferAttribute(new Float32Array(most * 12), 3).setUsage(DynamicDrawUsage);
  const uvs = new BufferAttribute(new Float32Array(most * 8), 2).setUsage(DynamicDrawUsage);
  const index = new Uint16Array(most * 6);
  for (let q = 0; q < most; q++) {
    const v = q * 4;
    index.set([v, v + 2, v + 1, v + 2, v + 3, v + 1], q * 6);
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", positions);
  geometry.setAttribute("uv", uvs);
  geometry.setIndex(new BufferAttribute(index, 1));
  return { geometry, positions, uvs };
}

/**
 * Quads over the cells that hold any shadow, a row's neighbors joined. A transparent sheet over
 * the whole slab costs every pixel of the city, and most of it shows nothing. The cells wholly
 * under a building are listed by themselves, one list each: they are drawn only while that
 * building is faded and the ground it stands on shows.
 */
function shadowCells(layout: CityLayout) {
  const { minX, minZ, maxX, maxZ } = layout.bounds;
  const most = CELLS * Math.ceil(CELLS / 2);
  const open = quadList(most);
  const under = layout.areas.map(() => quadList(most));

  const cellW = (maxX - minX) / CELLS;
  const cellD = (maxZ - minZ) / CELLS;
  /** The building each cell is wholly under, or -1. */
  const owner = Array.from({ length: CELLS * CELLS }, (_, i) => {
    const west = minX + (i % CELLS) * cellW;
    const north = minZ + Math.floor(i / CELLS) * cellD;
    return layout.areas.findIndex(
      ({ footprint: { cx, cz, halfX, halfZ } }) =>
        west >= cx - halfX &&
        west + cellW <= cx + halfX &&
        north >= cz - halfZ &&
        north + cellD <= cz + halfZ,
    );
  });

  function lay(pixels: Uint8ClampedArray, size: number) {
    const texels = size / CELLS;
    const shaded = (column: number, row: number) => {
      for (let y = row * texels; y < (row + 1) * texels; y++) {
        for (let x = column * texels; x < (column + 1) * texels; x++) {
          // One step of 255 is no shadow anybody sees.
          if ((pixels[(y * size + x) * 4 + 3] as number) > 1) return true;
        }
      }
      return false;
    };
    const fill = ({ geometry, positions, uvs }: ReturnType<typeof quadList>, whose: number) => {
      const own = (column: number, row: number) =>
        owner[row * CELLS + column] === whose && shaded(column, row);
      let quads = 0;
      for (let row = 0; row < CELLS; row++) {
        for (let column = 0; column < CELLS; column++) {
          if (!own(column, row)) continue;
          const from = column;
          while (column + 1 < CELLS && own(column + 1, row)) column++;
          for (let corner = 0; corner < 4; corner++) {
            const u = (corner % 2 ? column + 1 : from) / CELLS;
            const down = (corner < 2 ? row : row + 1) / CELLS;
            const v = quads * 4 + corner;
            positions.setXYZ(v, minX + u * (maxX - minX), SHADOW_Y, minZ + down * (maxZ - minZ));
            uvs.setXY(v, u, 1 - down);
          }
          quads++;
        }
      }
      geometry.setDrawRange(0, quads * 6);
      positions.needsUpdate = true;
      uvs.needsUpdate = true;
    };
    fill(open, -1);
    under.forEach(fill);
  }

  return { geometry: open.geometry, under: under.map((list) => list.geometry), lay };
}

/** The silhouettes share one slab-sized texture, redrawn only when the projection changes. */
function groundShadows(layout: CityLayout) {
  const size = 512;
  const { minX, minZ, maxX, maxZ } = layout.bounds;
  const parts = layout.areas.flatMap((area) => buildingParts(area).filter(shapesBuilding));
  const canvas = textureCanvas(size);
  const texture = new CanvasTexture(canvas);
  // Read back after every redraw, to lay the cells.
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  const cells = shadowCells(layout);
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
      silhouette(tree.x, tree.z, 0.25 * tree.scale, 0.25 * tree.scale, 0, trunk);
      let from = trunk;
      for (const { height, width } of CROWN_TIERS) {
        const across = CROWN_SIZE * width * tree.scale;
        silhouette(tree.x, tree.z, across, across, from, from + height * tree.scale);
        from += height * tree.scale;
      }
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
    cells.lay(ctx.getImageData(0, 0, size, size).data, size);
  }

  return { texture, geometry: cells.geometry, under: cells.under, project };
}

/**
 * After the backdrop and before everything else that is see-through, a faded wall above all. Left
 * to depth, the order turns on the middle of a shape whose unused points lie at the origin.
 */
const SHADOW_ORDER = -0.5;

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
      shadows.geometry.dispose();
      for (const geometry of shadows.under) geometry.dispose();
      resources.spillMap.dispose();
      resources.thresholdMap.dispose();
      resources.plane.dispose();
      resources.contact.dispose();
      resources.spill.dispose();
      resources.thresholds.dispose();
    },
    [resources, shadows],
  );

  // The street lamps' pools come with the evening. The plaza's own light is on all day.
  const street = duskShare(useEmissiveLevel());
  const pools = useMemo(() => new Color().setScalar(street), [street]);
  const items = useMemo(() => {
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
      spills.push({
        x: lamp.x,
        y: 0.085,
        z: lamp.z,
        scale: { x: 2.7, y: 1, z: 2.7 },
      });
    }
    spills.push({
      x: layout.plaza.cx,
      y: 0.095,
      z: layout.plaza.cz,
      scale: { x: 4.8, y: 1, z: 4.8 },
    });
    const tints = spills.map((_, i) => (i < spills.length - 1 ? pools : PLAZA_TINT));
    return { spills, thresholds, tints };
  }, [layout, pools]);

  // Live colors, so that the light follows the same clock and palette: the lamps' own under the
  // lamps, the doors' on the steps.
  resources.spill.color = materials.lampGlow.color;
  resources.thresholds.color = materials.doorGlow;
  return (
    <group name="ground-light" matrixAutoUpdate={false}>
      {/* The cells move with the light, so the bounds they were first given are not theirs. */}
      <mesh
        geometry={shadows.geometry}
        material={resources.contact}
        renderOrder={SHADOW_ORDER}
        frustumCulled={false}
        matrixAutoUpdate={false}
      />
      <Instances
        geometry={resources.plane}
        material={resources.spill}
        items={items.spills}
        tints={items.tints}
      />
      <Instances
        geometry={resources.plane}
        material={resources.thresholds}
        items={items.thresholds}
      />
      {/* The ground under each building, shown by the fader while that building is see-through. */}
      <group matrixAutoUpdate={false}>
        {layout.areas.map((area, i) => (
          <mesh
            key={area.id}
            name={`under-${area.id}`}
            visible={false}
            geometry={shadows.under[i] as BufferGeometry}
            material={resources.contact}
            renderOrder={SHADOW_ORDER}
            frustumCulled={false}
            matrixAutoUpdate={false}
          />
        ))}
      </group>
    </group>
  );
}
