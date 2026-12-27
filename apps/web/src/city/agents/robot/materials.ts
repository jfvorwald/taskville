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
  /** `#rrggbb`: the project's color, on the suit, the strap and the clasp. */
  readonly suit: string;
  readonly trouble?: boolean;
  /** 0 to 1. */
  readonly opacity?: number;
}

const lists = new Map<string, Material[]>();
const shared = new Map<string, Material>();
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
 * Light of their own, which does not follow the sun: whatever a shell or a suit is left short of
 * its own color by the lights is made up to this share of the way. At night people are then the
 * brightest thing in the city after a request, the dark visor stays dark, and by day, when the
 * sun already gives most of it, nothing burns out.
 */
const FLOOR = { shell: 0.76, suit: 0.55 } as const;

/** One function per floor, so that a copy compiles as its source does. */
function withFloor(floor: number) {
  return (shader: Parameters<MeshStandardMaterial["onBeforeCompile"]>[0]) => {
    shader.uniforms.ownLight = { value: floor };
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", "#include <common>\nuniform float ownLight;")
      .replace(
        "#include <opaque_fragment>",
        "outgoingLight += ownLight * max(min(diffuseColor.rgb, 1.0) - outgoingLight, 0.0);\n#include <opaque_fragment>",
      );
  };
}

const FLOORS = { shell: withFloor(FLOOR.shell), suit: withFloor(FLOOR.suit) } as const;

function lit(m: MeshStandardMaterial, part: keyof typeof FLOORS): MeshStandardMaterial {
  m.onBeforeCompile = FLOORS[part];
  m.customProgramCacheKey = floorKey;
  // three.js leaves both out of a copy, and Crew view fades copies.
  m.clone = () => lit(new MeshStandardMaterial().copy(m), part);
  return m;
}

const floorKey = () => "robot-own-light";

function make(role: Role, suit: string, trouble: boolean, step: number): Material {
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
        return lit(
          new MeshStandardMaterial({
            vertexColors: true,
            // A little over white: enamel stays pale at night, and the dark visor stays dark.
            color: new Color(1.18, 1.18, 1.18),
            roughness: 0.42,
            metalness: 0.06,
            ...fading,
          }),
          "shell",
        );
      });
    case "suit":
    case "mark":
      return sharedMaterial(`${role}:${suit}:${step}`, () => {
        return lit(
          new MeshStandardMaterial({
            // The strap and the clasp are the suit's color exactly; the suit is shaded by part.
            vertexColors: role === "suit",
            color: suit,
            roughness: 0.4,
            metalness: 0.05,
            ...fading,
          }),
          "suit",
        );
      });
    case "light":
      return sharedMaterial(`light:${step}`, () => {
        return new MeshBasicMaterial({ vertexColors: true, toneMapped: false, ...fading });
      });
  }
}

/** The shared materials for a look, one per group of `robotGeometry`. */
export function robotMaterials({ suit, trouble = false, opacity = 1 }: RobotLook): Material[] {
  const step = Math.round(Math.min(1, Math.max(0, opacity)) * FADE_STEPS);
  const key = `${suit}:${trouble}:${step}`;
  let list = lists.get(key);
  if (list === undefined) {
    list = ROLES.map((role) => make(role, suit, trouble, step));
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
