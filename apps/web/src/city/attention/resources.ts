import {
  BufferAttribute,
  type BufferGeometry,
  CanvasTexture,
  DoubleSide,
  MeshBasicMaterial,
  RingGeometry,
  SpriteMaterial,
  SRGBColorSpace,
} from "three";
import type { Emote } from "./emote.ts";

// Pooled GPU resources for the attention marks. The pulse is drawn by swapping a mesh between a
// few shared materials of stepped opacity, so every agent, whatever its phase, shares them and
// nothing is allocated per frame. Amber is one shared constant: it means a request in every theme.

/** Number of opacity steps between the trough and the peak of the pulse. */
export const PULSE_STEPS = 12;
const MIN_OPACITY = 0.55;
const MAX_OPACITY = 1;

/** The color of a request: the ring, the raised palm and the crew's pills. */
export const REQUEST = "#ffb657";

const ringMaterials: (MeshBasicMaterial | undefined)[] = [];
let ring: BufferGeometry | undefined;

/** The step (0..PULSE_STEPS) for an intensity in 0..1. */
export function pulseStep(intensity: number): number {
  return Math.round(Math.min(1, Math.max(0, intensity)) * PULSE_STEPS);
}

export function ringMaterial(step: number): MeshBasicMaterial {
  let m = ringMaterials[step];
  if (m === undefined) {
    m = new MeshBasicMaterial({
      color: REQUEST,
      side: DoubleSide,
      transparent: true,
      vertexColors: true,
      opacity: MIN_OPACITY + (MAX_OPACITY - MIN_OPACITY) * (step / PULSE_STEPS),
      depthWrite: false,
      toneMapped: false,
    });
    ringMaterials[step] = m;
  }
  return m;
}

// Radius and strength from the feet outwards: a warm pool of light, then the ring itself.
const RING_PROFILE = [
  [0, 0.42],
  [0.75, 0.2],
  [1.22, 0.1],
  [1.24, 1],
  [1.42, 1],
  [1.44, 0],
] as const;
const RING_SIDES = 40;

/** The ring on the ground around the feet, with its halo, at full agent size. */
export function ringGeometry(): BufferGeometry {
  if (ring === undefined) {
    ring = new RingGeometry(0, 1, RING_SIDES, RING_PROFILE.length - 1);
    const p = ring.getAttribute("position");
    const colors = new Float32Array(p.count * 4).fill(1);
    for (let i = 0; i < p.count; i++) {
      // RingGeometry lists one circle after another, from the inside out.
      const [radius, strength] = RING_PROFILE[
        Math.floor(i / (RING_SIDES + 1))
      ] as (typeof RING_PROFILE)[number];
      const angle = ((i % (RING_SIDES + 1)) / RING_SIDES) * Math.PI * 2;
      p.setXYZ(i, Math.cos(angle) * radius, Math.sin(angle) * radius, 0);
      colors[i * 4 + 3] = strength;
    }
    ring.setAttribute("color", new BufferAttribute(colors, 4));
    ring.computeBoundingSphere();
    ring.rotateX(-Math.PI / 2);
  }
  return ring;
}

const EMOTE_SIZE = 64;
const EMOTE_COLORS: Record<Emote, string> = {
  "?": "#ff8f99",
  "...": "#e6e9ef",
  zzz: "#9ec5ff",
  sweat: "#7cc6ff",
  puff: "#d5d9e0",
  mug: "#f5c451",
  sparkle: "#ffe27a",
  note: "#b7a6ff",
};
const emoteMaterials = new Map<Emote, SpriteMaterial>();

/** The break icons are drawn as shapes; returns false for the text emotes. */
function drawBreakEmote(ctx: CanvasRenderingContext2D, emote: Emote, c: number): boolean {
  switch (emote) {
    case "puff":
      for (const [dx, dy, r] of [
        [-9, 6, 8],
        [6, 8, 9],
        [-2, -6, 10],
      ] as const) {
        ctx.beginPath();
        ctx.arc(c + dx, c + dy, r, 0, Math.PI * 2);
        ctx.fill();
      }
      return true;
    case "mug":
      ctx.fillRect(c - 14, c - 12, 22, 26);
      ctx.lineWidth = 5;
      ctx.strokeStyle = EMOTE_COLORS.mug;
      ctx.beginPath();
      ctx.arc(c + 10, c + 1, 8, -Math.PI / 2, Math.PI / 2);
      ctx.stroke();
      return true;
    case "sparkle":
      ctx.beginPath();
      ctx.moveTo(c, c - 20);
      ctx.quadraticCurveTo(c, c, c + 20, c);
      ctx.quadraticCurveTo(c, c, c, c + 20);
      ctx.quadraticCurveTo(c, c, c - 20, c);
      ctx.quadraticCurveTo(c, c, c, c - 20);
      ctx.fill();
      return true;
    case "note":
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.font = "700 38px system-ui, sans-serif";
      ctx.fillText("\u266A", c, c + 1);
      return true;
    default:
      return false;
  }
}

function drawEmote(ctx: CanvasRenderingContext2D, emote: Emote): void {
  const c = EMOTE_SIZE / 2;
  ctx.clearRect(0, 0, EMOTE_SIZE, EMOTE_SIZE);
  ctx.fillStyle = "rgba(20, 24, 33, 0.78)";
  ctx.beginPath();
  ctx.arc(c, c, c - 2, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = EMOTE_COLORS[emote];
  if (emote === "sweat") {
    ctx.beginPath();
    ctx.moveTo(c, 12);
    ctx.bezierCurveTo(c + 16, 30, c + 14, 50, c, 50);
    ctx.bezierCurveTo(c - 14, 50, c - 16, 30, c, 12);
    ctx.fill();
    return;
  }
  if (drawBreakEmote(ctx, emote, c)) return;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.font = `700 ${emote === "zzz" ? 26 : 36}px system-ui, sans-serif`;
  ctx.fillText(emote, c, emote === "..." ? c - 6 : c + 1);
}

/** One shared sprite material per emote, drawn once on first use. */
export function emoteMaterial(emote: Emote): SpriteMaterial {
  let m = emoteMaterials.get(emote);
  if (m === undefined) {
    const canvas = document.createElement("canvas");
    canvas.width = EMOTE_SIZE;
    canvas.height = EMOTE_SIZE;
    const ctx = canvas.getContext("2d");
    if (ctx !== null) drawEmote(ctx, emote);
    const texture = new CanvasTexture(canvas);
    texture.colorSpace = SRGBColorSpace;
    m = new SpriteMaterial({ map: texture, transparent: true, depthTest: false });
    emoteMaterials.set(emote, m);
  }
  return m;
}

/** Drops every pooled resource. For tests and a full scene teardown. */
export function disposeAttentionResources(): void {
  for (const m of ringMaterials) m?.dispose();
  ringMaterials.length = 0;
  for (const m of emoteMaterials.values()) {
    m.map?.dispose();
    m.dispose();
  }
  emoteMaterials.clear();
  ring?.dispose();
  ring = undefined;
}
