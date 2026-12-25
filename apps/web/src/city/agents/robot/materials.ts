import { BackSide, Color, type Material, MeshBasicMaterial, MeshStandardMaterial } from "three";
import { ROLES, type Role } from "./geometry.ts";

// Every robot of one suit color shares one list of materials, in the order of the geometry's
// groups. A fade is a few stepped-opacity lists, so no frame allocates.

/** Steps between invisible and solid. */
export const FADE_STEPS = 8;

/** The outline of a robot in trouble. Amber belongs to the raised palm alone. */
export const TROUBLE = "#ff5d6c";
const OUTLINE = "#0b1426";

export interface RobotLook {
  /** `#rrggbb` */
  readonly suit: string;
  /** `#rrggbb` of the project, on the clasp. The suit's color without one. */
  readonly mark?: string;
  readonly trouble?: boolean;
  /** 0 to 1. */
  readonly opacity?: number;
}

const lists = new Map<string, Material[]>();
const shared = new Map<string, Material>();
const hsl = { h: 0, s: 0, l: 0 };

/**
 * An identity color as a suit: the same hue, light enough to stand out from the street at night
 * and beside the dark joints.
 */
export function suitColor(hex: string): string {
  const color = new Color(hex);
  color.getHSL(hsl);
  return `#${color.setHSL(hsl.h, Math.min(1, hsl.s * 1.15), 0.68).getHexString()}`;
}

function sharedMaterial(key: string, make: () => Material): Material {
  let m = shared.get(key);
  if (m === undefined) {
    m = make();
    shared.set(key, m);
  }
  return m;
}

function hidden(): Material {
  return sharedMaterial("hidden", () => {
    const m = new MeshBasicMaterial();
    m.visible = false;
    return m;
  });
}

/**
 * A little light of its own, in the color of each part, so that the side away from the sun still
 * stands out from the street at night while the visor stays dark. three.js adds one flat emissive
 * color otherwise.
 */
function glowInOwnColor(m: MeshStandardMaterial): MeshStandardMaterial {
  m.onBeforeCompile = tintGlow;
  m.customProgramCacheKey = glowKey;
  // three.js leaves both out of a copy, and Crew view fades copies.
  m.clone = () => glowInOwnColor(new MeshStandardMaterial().copy(m));
  return m;
}

function tintGlow(shader: { fragmentShader: string }): void {
  shader.fragmentShader = shader.fragmentShader.replace(
    "#include <emissivemap_fragment>",
    "#include <emissivemap_fragment>\n\ttotalEmissiveRadiance *= vColor.rgb;",
  );
}

const glowKey = () => "robot-glow";

function make(role: Role, suit: string, mark: string, trouble: boolean, step: number): Material {
  const solid = step >= FADE_STEPS;
  const fading = solid ? {} : { transparent: true, opacity: step / FADE_STEPS, depthWrite: false };
  switch (role) {
    case "shadow":
      return sharedMaterial(`shadow:${step}`, () => {
        return new MeshBasicMaterial({
          vertexColors: true,
          transparent: true,
          opacity: (0.55 * step) / FADE_STEPS,
          depthWrite: false,
        });
      });
    case "warning":
    case "outline": {
      // Back faces show through a faded body, so a robot that leaves drops its outline first.
      if (!solid || (role === "warning" && !trouble)) return hidden();
      const color = role === "warning" ? TROUBLE : OUTLINE;
      return sharedMaterial(role, () => {
        const m = new MeshBasicMaterial({ color, side: BackSide });
        // Copies are what Crew view fades.
        m.clone = () => {
          const copy = new MeshBasicMaterial().copy(m);
          copy.visible = false;
          return copy;
        };
        return m;
      });
    }
    case "shell":
      return sharedMaterial(`shell:${step}`, () => {
        return glowInOwnColor(
          new MeshStandardMaterial({
            vertexColors: true,
            // A little over white: enamel stays pale at night, and the dark visor stays dark.
            color: new Color(1.18, 1.18, 1.18),
            roughness: 0.42,
            metalness: 0.06,
            emissive: "#dfe9ff",
            emissiveIntensity: 0.3,
            ...fading,
          }),
        );
      });
    case "suit":
      return sharedMaterial(`suit:${suit}:${step}`, () => {
        const color = suitColor(suit);
        return new MeshStandardMaterial({
          vertexColors: true,
          color,
          roughness: 0.4,
          metalness: 0.05,
          emissive: color,
          emissiveIntensity: 0.12,
          ...fading,
        });
      });
    case "mark":
      return sharedMaterial(`mark:${mark}:${step}`, () => {
        const color = suitColor(mark);
        return new MeshStandardMaterial({
          color,
          roughness: 0.4,
          emissive: color,
          emissiveIntensity: 0.25,
          ...fading,
        });
      });
    case "light":
      return sharedMaterial(`light:${step}`, () => {
        return new MeshBasicMaterial({ vertexColors: true, toneMapped: false, ...fading });
      });
  }
}

/** The shared materials for a look, one per group of `robotGeometry`. */
export function robotMaterials({
  suit,
  mark = suit,
  trouble = false,
  opacity = 1,
}: RobotLook): Material[] {
  const step = Math.round(Math.min(1, Math.max(0, opacity)) * FADE_STEPS);
  const key = `${suit}:${mark}:${trouble}:${step}`;
  let list = lists.get(key);
  if (list === undefined) {
    list = ROLES.map((role) => make(role, suit, mark, trouble, step));
    lists.set(key, list);
  }
  return list;
}

/** For the plain shapes the pointer hits: never drawn, still hit. */
export const pointerMaterial = hidden;

export function disposeRobotMaterials(): void {
  for (const m of shared.values()) m.dispose();
  shared.clear();
  lists.clear();
}
