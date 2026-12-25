import {
  BoxGeometry,
  type BufferGeometry,
  CanvasTexture,
  MeshStandardMaterial,
  SphereGeometry,
  SpriteMaterial,
  SRGBColorSpace,
} from "three";
import { colorMaterial } from "../../agents/resources.ts";
import { FADE_STEPS } from "../../agents/robot/materials.ts";

// Pooled GPU resources for the crew beside the robot itself: the result cube, the dot, the
// stepped materials of a fading collar and the pills. Nothing is allocated per frame.

interface CrewGeometries {
  /** The result cube a returning bot carries. */
  cube: BufferGeometry;
  dot: BufferGeometry;
}

let geometries: CrewGeometries | undefined;
const fadeMaterials = new Map<string, MeshStandardMaterial>();
const labelMaterials = new Map<string, SpriteMaterial>();

export function crewGeometries(): CrewGeometries {
  geometries ??= {
    cube: new BoxGeometry(0.6, 0.6, 0.6),
    dot: new SphereGeometry(0.16, 12, 8),
  };
  return geometries;
}

/** The collar's material at `opacity`: the shared opaque one when solid, a stepped one while fading. */
export function crewMaterial(hex: string, opacity: number): MeshStandardMaterial {
  const step = Math.round(Math.min(1, Math.max(0, opacity)) * FADE_STEPS);
  if (step >= FADE_STEPS) return colorMaterial(hex);
  const key = `${hex}:${step}`;
  let m = fadeMaterials.get(key);
  if (m === undefined) {
    m = new MeshStandardMaterial({
      color: hex,
      roughness: 0.8,
      metalness: 0,
      transparent: true,
      opacity: step / FADE_STEPS,
      depthWrite: false,
    });
    fadeMaterials.set(key, m);
  }
  return m;
}

const W = 192;
const H = 64;

/**
 * A small dark pill with `text` on it, one shared material per distinct text and fill. `fill`
 * (a `#rrggbb`) paints the pill that color instead, for a pill that carries an attention signal.
 */
export function pillMaterial(text: string, fill?: string): SpriteMaterial {
  const key = fill === undefined ? text : `${fill}|${text}`;
  let m = labelMaterials.get(key);
  if (m === undefined) {
    const canvas = document.createElement("canvas");
    canvas.width = W;
    canvas.height = H;
    const ctx = canvas.getContext("2d");
    if (ctx !== null) {
      ctx.fillStyle = fill ?? "rgba(20, 24, 33, 0.82)";
      ctx.beginPath();
      ctx.roundRect(2, 2, W - 4, H - 4, H / 2 - 2);
      ctx.fill();
      ctx.fillStyle = fill === undefined ? "#e6e9ef" : "#141821";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.font = "700 30px system-ui, sans-serif";
      ctx.fillText(text, W / 2, H / 2 + 1, W - 24);
    }
    const texture = new CanvasTexture(canvas);
    texture.colorSpace = SRGBColorSpace;
    m = new SpriteMaterial({ map: texture, transparent: true, depthTest: false });
    labelMaterials.set(key, m);
  }
  return m;
}

/** World size of a pill sprite. */
export const PILL_SIZE: readonly [number, number] = [1.5, 0.5];

/** Drops every pooled resource. For tests and a full scene teardown. */
export function disposeCrewResources(): void {
  if (geometries !== undefined) {
    for (const g of Object.values(geometries)) g.dispose();
    geometries = undefined;
  }
  for (const m of fadeMaterials.values()) m.dispose();
  fadeMaterials.clear();
  for (const m of labelMaterials.values()) {
    m.map?.dispose();
    m.dispose();
  }
  labelMaterials.clear();
}
