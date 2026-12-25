import { type BufferGeometry, MeshStandardMaterial } from "three";
import {
  chestGeometry,
  collarGeometry,
  disposeRobotGeometry,
  helmetGeometry,
  legsGeometry,
  type RobotKind,
} from "./robot/geometry.ts";
import { disposeRobotMaterials } from "./robot/materials.ts";

// Pooled GPU resources. Every bot of a kind shares its geometry, and materials are cached by
// color, so adding the hundredth bot allocates no geometry and only a new color costs materials.

const materials = new Map<string, MeshStandardMaterial>();

/** The plain shapes beside a robot's skinned body. */
export interface BodyShapes {
  /** Never drawn: what the pointer hits and the hover glow outlines. */
  readonly torso: BufferGeometry;
  readonly head: BufferGeometry;
  readonly legs: BufferGeometry;
  /** The collar, drawn in the color of the team or the parent. */
  readonly scarf: BufferGeometry;
}

export function sharedGeometries(kind: RobotKind = "courier"): BodyShapes {
  return {
    torso: chestGeometry(kind),
    head: helmetGeometry(kind),
    legs: legsGeometry(),
    scarf: collarGeometry(kind),
  };
}

export function colorMaterial(hex: string): MeshStandardMaterial {
  let m = materials.get(hex);
  if (m === undefined) {
    m = new MeshStandardMaterial({ color: hex, roughness: 0.8, metalness: 0 });
    materials.set(hex, m);
  }
  return m;
}

/** Drops every pooled resource. For tests and a full scene teardown. */
export function disposeAgentResources(): void {
  disposeRobotGeometry();
  disposeRobotMaterials();
  for (const m of materials.values()) m.dispose();
  materials.clear();
}
