import {
  BoxGeometry,
  type BufferGeometry,
  CanvasTexture,
  type Intersection,
  MeshStandardMaterial,
  type Object3D,
  type Raycaster,
  SphereGeometry,
  Sprite,
  SpriteMaterial,
  SRGBColorSpace,
} from "three";
import { colorMaterial } from "../../agents/resources.ts";
import { FADE_STEPS } from "../../agents/robot/materials.ts";
import { BODY_SCALE } from "../../agents/robot/robot.ts";
import { EMOTE_Y } from "../../attention/marks.ts";
import { CITY_CAMERA } from "../../layout/index.ts";

// Pooled GPU resources for the crew beside the robot itself: the result cube, the dot, the
// stepped materials of a fading cube and the pills. Nothing is allocated per frame.

interface CrewGeometries {
  /** The result cube a returning bot carries. */
  cube: BufferGeometry;
  dot: BufferGeometry;
}

/** Side of the result cube: 0.6 m on a full-size robot. */
const CUBE = 0.6 / BODY_SCALE;

let geometries: CrewGeometries | undefined;
const fadeMaterials = new Map<string, MeshStandardMaterial>();
const labelMaterials = new Map<string, SpriteMaterial>();

export function crewGeometries(): CrewGeometries {
  geometries ??= {
    // Placed with `Robot.follow`, which scales it like the robot.
    cube: new BoxGeometry(CUBE, CUBE, CUBE),
    dot: new SphereGeometry(0.16, 12, 8),
  };
  return geometries;
}

/** The result cube's material at `opacity`: the shared opaque one when solid, a stepped one while fading. */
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
/** Clear pixels around the pill. */
const EDGE = 2;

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
      ctx.roundRect(EDGE, EDGE, W - 2 * EDGE, H - 2 * EDGE, H / 2 - EDGE);
      ctx.fill();
      ctx.fillStyle = fill === undefined ? "#e6e9ef" : "#141821";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.font = "700 42px system-ui, sans-serif";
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

/** Between a robot's middle and the near end of its pills, at scale 1: past the vane. */
const PILL_ASIDE = 1.2;
/** From the middle of an emote up to the middle of a pill, so that both can show. */
const PILL_ABOVE_EMOTE = 0.74;
/** From a robot toward the viewer to its "+N crew" pill: this, and this much more at scale 1. */
const MARKER_AHEAD = 1.1;
const MARKER_AHEAD_OF_BODY = 1.6;
/** How far it moves on when a helper stands there, and how often. */
const MARKER_STEP = 0.8;
const MARKER_TRIES = 6;
/** What a meter of ground toward the viewer measures up and down the picture. */
const GROUND_IN_PICTURE = Math.sin((CITY_CAMERA.elevation * Math.PI) / 180);
/** The room a helper takes in the picture around the middle of its feet, in meters. */
const HELPER_IN_PICTURE = { half: 0.76, above: 2.5, below: 0.72 } as const;

/**
 * Puts a pill beside the top of the helmet of a robot of `scale`, on the viewer's left or right:
 * over the emote and the raised palm, under the name. `viewer` is where the viewer looks from.
 */
export function placePill(
  sprite: Sprite,
  side: "left" | "right",
  scale: number,
  viewer: number,
): void {
  const [width, height] = PILL_SIZE;
  const aside = PILL_ASIDE * scale + width / 2;
  sprite.scale.set(width, height, 1);
  placeAside(sprite, side === "left" ? -aside : aside, viewer);
  sprite.position.y = EMOTE_Y * scale + PILL_ABOVE_EMOTE;
}

/**
 * Puts the "+N crew" pill on the ground before a robot of `scale`, under its feet in the picture,
 * or a little lower where one of the helpers standing at `spots` around it is in the way.
 */
export function placeMarker(
  sprite: Sprite,
  scale: number,
  viewer: number,
  spots: readonly { readonly angle: number; readonly radius: number }[],
): void {
  let ahead = MARKER_AHEAD + MARKER_AHEAD_OF_BODY * scale;
  for (let tries = 0; tries < MARKER_TRIES && markerCovered(ahead, viewer, spots); tries++)
    ahead += MARKER_STEP;
  sprite.scale.set(PILL_SIZE[0], PILL_SIZE[1], 1);
  sprite.position.set(Math.sin(viewer) * ahead, 0, Math.cos(viewer) * ahead);
}

/** The `raycast` of a pill that is drawn over the buildings: in front of them for the pointer too. */
export function onTopOfScene(this: Sprite, raycaster: Raycaster, hits: Intersection[]): void {
  for (let o: Object3D | null = this; o !== null; o = o.parent) if (!o.visible) return;
  const others = hits.length;
  Sprite.prototype.raycast.call(this, raycaster, hits);
  const hit = hits[others];
  if (hit === undefined) return;
  // Before everything else, and two pills still in the order they are drawn in.
  // three.js draws the nearer one last, and of two at the same depth the one with the higher id.
  hit.distance = hit.distance * 1e-6 - this.id * 1e-15;
  // The picture is clear outside the pill, in the pixels `pillMaterial` draws.
  const x = Math.abs((hit.uv?.x ?? 0.5) - 0.5) * W - (W - H) / 2;
  const y = ((hit.uv?.y ?? 0.5) - 0.5) * H;
  if (Math.hypot(Math.max(0, x), y) > H / 2 - EDGE) hits.length = others;
}

/** Whether a helper at one of `spots` hides a pill `ahead` of the robot's middle. */
function markerCovered(
  ahead: number,
  viewer: number,
  spots: Parameters<typeof placeMarker>[3],
): boolean {
  for (const { angle, radius } of spots) {
    const across = Math.sin(angle - viewer) * radius;
    const up = (ahead - Math.cos(angle - viewer) * radius) * GROUND_IN_PICTURE;
    if (
      Math.abs(across) < PILL_SIZE[0] / 2 + HELPER_IN_PICTURE.half &&
      up > -PILL_SIZE[1] / 2 - HELPER_IN_PICTURE.above &&
      up < PILL_SIZE[1] / 2 + HELPER_IN_PICTURE.below
    )
      return true;
  }
  return false;
}

/** Moves `object` by `aside` along the picture's horizontal, to the right of a `viewerOf` heading. */
function placeAside(object: Object3D, aside: number, viewer: number, x = 0, z = 0): void {
  object.position.x = x + Math.cos(viewer) * aside;
  object.position.z = z - Math.sin(viewer) * aside;
}

const DOT_ASIDE = 0.85;
const DOT_Y = 3.35;

/** Puts a dot beside the helmet of a robot of `scale` at (x, z), on the viewer's right. */
export function placeDot(dot: Object3D, x: number, z: number, scale: number, viewer: number): void {
  placeAside(dot, DOT_ASIDE * scale, viewer, x, z);
  dot.position.y = DOT_Y * scale;
}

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
