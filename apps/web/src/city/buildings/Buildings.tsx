import { useEffect, useMemo } from "react";
import {
  BoxGeometry,
  type BufferGeometry,
  Color,
  CylinderGeometry,
  ExtrudeGeometry,
  Float32BufferAttribute,
  LatheGeometry,
  MeshLambertMaterial,
  Shape,
  SphereGeometry,
  Vector2,
  Vector3,
  type WebGLProgramParametersWithUniforms,
} from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import type { CityLayout } from "../layout/index.ts";
import { duskShare } from "../lighting/emissive.ts";
import { Instances } from "./Instances.tsx";
import { type CityMaterials, useEmissiveLevel } from "./materials.ts";
import {
  type BuildingPart,
  buildingParts,
  DARK_PANE,
  type PartShape,
  windowSites,
} from "./parts.ts";

const DOME_SEGMENTS = 48;
const DOME_ROWS = 8;
/** The dome's flat facets, round and up: each catches the light as one. */
const DOME_FACETS = { round: 12, up: 4 };

function solid(shape: PartShape, door: boolean): BufferGeometry {
  switch (shape) {
    case "sawtooth":
    case "skylight-cap": {
      const cap = shape === "skylight-cap";
      const section = new Shape();
      section.moveTo(-0.5, -0.5);
      section.lineTo(0.5, cap ? 0.36 : -0.5);
      section.lineTo(0.5, 0.5);
      if (cap) section.lineTo(-0.5, -0.36);
      section.closePath();
      return new ExtrudeGeometry(section, { depth: 1, bevelEnabled: false });
    }
    case "dome":
      return new SphereGeometry(0.5, DOME_SEGMENTS, DOME_ROWS, 0, Math.PI * 2, 0, Math.PI / 2);
    case "drum":
      return new CylinderGeometry(0.5, 0.5, 1, 20);
    case "dish": {
      const profile = [
        [0, 0],
        [0.16, 0],
        [0.34, 0.08],
        [0.5, 0.24],
        [0.5, 0.265],
        [0.455, 0.265],
        [0.35, 0.17],
        [0.17, 0.085],
        [0, 0.065],
      ];
      return new LatheGeometry(
        profile.map(([r, y]) => new Vector2(r, y)),
        20,
      )
        .rotateX(0.5)
        .rotateZ(-0.23);
    }
    case "roof-light":
    case "coping":
    case "floor":
    case "panel":
    case "eave-light":
    case "box":
      return door ? new BoxGeometry(1, 1, 1, 6, 3, 1) : new BoxGeometry(1, 1, 1);
    case "door-frame":
      return new BoxGeometry(1, 1, 1, 20, 8, 1);
    case "door-plinth":
      return new BoxGeometry(1, 1, 1, 32, 1, 8);
  }
}

/** Fit a primitive to the size of its part, centered on the origin. */
function fitted(geometry: BufferGeometry, dimensions: BuildingPart["size"]): BufferGeometry {
  geometry.center();
  const size = geometry.boundingBox?.getSize(new Vector3()) ?? new Vector3(1, 1, 1);
  return geometry.scale(dimensions.x / size.x, dimensions.y / size.y, dimensions.z / size.z);
}

/** The distinct corners of a part as drawn. Domes and sloped roofs don't fill their box. */
export function partCorners({ position, size, shape }: BuildingPart): Vector3[] {
  const box = shape === "door-frame" || shape === "door-plinth";
  const geometry = fitted(solid(box ? "box" : shape, false), size);
  const vertices = geometry.getAttribute("position");
  const corners = new Map<string, Vector3>();
  for (let i = 0; i < vertices.count; i++) {
    const corner = new Vector3().fromBufferAttribute(vertices, i).add(position);
    corners.set(
      corner
        .toArray()
        .map((n) => n.toFixed(4))
        .join(),
      corner,
    );
  }
  geometry.dispose();
  return [...corners.values()];
}

/**
 * Give every triangle of a facet the facet's own normal, so that the dome is shaded in flat
 * plates while its outline stays round. The geometry has its own corners for every triangle.
 */
function facet(geometry: BufferGeometry): void {
  const normals = geometry.getAttribute("normal");
  const uv = geometry.getAttribute("uv");
  const keys: number[] = [];
  const sums = new Map<number, Vector3>();
  const normal = new Vector3();
  for (let face = 0; face < normals.count; face += 3) {
    const u = (uv.getX(face) + uv.getX(face + 1) + uv.getX(face + 2)) / 3;
    const v = (uv.getY(face) + uv.getY(face + 1) + uv.getY(face + 2)) / 3;
    const key =
      Math.min(DOME_FACETS.round - 1, Math.floor(u * DOME_FACETS.round)) * DOME_FACETS.up +
      Math.min(DOME_FACETS.up - 1, Math.floor((1 - v) * DOME_FACETS.up));
    keys.push(key);
    const sum = sums.get(key) ?? new Vector3();
    for (let i = face; i < face + 3; i++) sum.add(normal.fromBufferAttribute(normals, i));
    sums.set(key, sum);
  }
  for (const sum of sums.values()) sum.normalize();
  keys.forEach((key, face) => {
    const flat = sums.get(key) as Vector3;
    for (let i = face * 3; i < face * 3 + 3; i++) normals.setXYZ(i, flat.x, flat.y, flat.z);
  });
}

/** Bake procedural solids and palette colors into one draw call per landmark. */
function mergeParts(parts: readonly BuildingPart[], materials: CityMaterials): BufferGeometry {
  const { roof, accent, glass, door } = materials.lambert;
  const glazing = roof.color.clone().lerp(glass.color, 0.34);
  const doorGlass = door.color.clone().lerp(glass.color, 0.2);
  const fascia = roof.color.clone().lerp(accent.color, 0.45);
  const coping = roof.color.clone().lerp(accent.color, 0.7);
  const rib = glazing.clone().multiplyScalar(1.7);
  const doorFrame = parts.find(({ shape }) => shape === "door-frame");
  const geometries = parts.map(({ position, size: dimensions, shape, tone, glow, role }) => {
    const edged =
      role === "roof" ||
      (role === "trim" && tone === "accent") ||
      (role === "feature" && tone === "roof" && shape === "box");
    const wallDoor = role === "body" && tone === "wall" ? doorFrame : undefined;
    const primitive = wallDoor
      ? new BoxGeometry(1, 1, 1, 24, 24, 1)
      : solid(shape, role === "door");
    const geometry = primitive.index ? primitive.toNonIndexed() : primitive;
    if (geometry !== primitive) primitive.dispose();
    fitted(geometry, dimensions);
    if (shape === "dome") facet(geometry);

    const base = materials.lambert[tone].color;
    const positions = geometry.getAttribute("position");
    const normals = geometry.getAttribute("normal");
    const uv = geometry.getAttribute("uv");
    const colors: number[] = [];
    const emission = new Float32Array(positions.count * 3);
    // Doors and windows may have a day level of their own. What a building shows on its roof,
    // the beacon and the dish among it, follows the clock with the street lamps.
    const onTheClock = shape === "eave-light" || (role === "feature" && shape !== "sawtooth");
    for (let i = 0; i < positions.count; i++) {
      const face = i - (i % 3);
      let color = base;
      let shade = 1;
      let strength = glow;
      let dayGlow = 0;
      if (shape === "coping") {
        color = coping;
        shade = normals.getY(i) > 0.5 ? 1.3 : 0.9;
      } else if (shape === "floor" || shape === "panel" || shape === "skylight-cap") {
        // The palette's own roof color, or its dark: deeper on a flat floor than on a slope.
        const own =
          shape === "panel" ? (materials.roofPanel ?? materials.roofTop) : materials.roofTop;
        color = own ?? base;
        shade = own === undefined && shape !== "skylight-cap" ? 0.7 : 1;
      } else if (role === "door" && normals.getZ(i) > 0.99) {
        // Both glass panes pick up the seam, with less light toward the jambs and canopy.
        const across = (2 * Math.abs(positions.getX(i))) / dimensions.x;
        const up = positions.getY(i) / dimensions.y + 0.5;
        color = doorGlass;
        shade = 1 - 0.22 * across;
        strength = (0.66 - 0.46 * across) * (1 - 0.38 * up);
      } else if (shape === "door-frame" && normals.getZ(i) > 0.99) {
        // The bounce is strongest at the pane edges and falls off toward the outer jambs.
        const across = (2 * Math.abs(positions.getX(i))) / dimensions.x;
        const inward = Math.min(1, 5 * (1 - across));
        const up = positions.getY(i) / dimensions.y + 0.5;
        strength = 0.29 * inward ** 2 * (1 - 0.58 * up) * (1 - 0.3 * across);
      } else if (shape === "sawtooth" && normals.getX(i) > 0.99) {
        color = glass.color;
        strength = 0.86;
        dayGlow = 1.9;
      } else if (shape === "roof-light" && Math.abs(normals.getY(i)) < 0.5) {
        // Keep the daylight stripe on the vertical faces below each cap.
        dayGlow = 1.4;
      } else if (shape === "dome") {
        // One narrow strip per meridian group makes the ribs part of the shell.
        const u = (uv.getX(face) + uv.getX(face + 1) + uv.getX(face + 2)) / 3;
        const segment = Math.floor(u * DOME_SEGMENTS);
        const stride = DOME_SEGMENTS / 6;
        color = segment % stride === 0 ? rib : glazing;
        // Neighbors round the dome differ a little, as panes of glass do.
        shade = segment % stride === 0 ? 1 : Math.floor((u * DOME_FACETS.round) % 2) ? 0.8 : 1.25;
      } else if (shape === "dish") {
        // The fourth and fifth rings of the lathe profile are the outer edge and its lip.
        const v = (uv.getY(face) + uv.getY(face + 1) + uv.getY(face + 2)) / 3;
        const rim = v > 0.375 && v < 0.625;
        color = rim ? glass.color : roof.color;
        strength = rim ? 1.5 : 0;
      } else if (edged && normals.getY(i) < 0.5) {
        color = fascia;
        shade = normals.getY(i) < -0.5 ? 0.58 : 1.22;
      } else if (role === "body" && tone === "wall" && normals.getY(i) < 0.5) {
        // Keep the wall's contact shading continuous after subdividing it for the light falloff.
        shade = 0.775 + (0.11 * positions.getY(i)) / dimensions.y;
        if (wallDoor && normals.getZ(i) > 0.99) {
          const localX = positions.getX(i);
          const across = (localX + position.x - wallDoor.position.x) / 1.48;
          const up = (positions.getY(i) + position.y - wallDoor.position.y) / 1.1;
          const falloff = Math.max(0, 1 - across ** 2 - up ** 2);
          // End the bounce at the corner, including beside Review's off-center frame.
          const corner = Math.max(0, dimensions.x / 2 - Math.abs(localX));
          strength = 0.28 * falloff ** 2 * Math.min(1, corner / 0.16);
        }
      }
      if (shape === "door-plinth" && doorFrame) {
        // Light reaches the upper lip immediately below the door and fades down to the paving.
        const across =
          Math.abs(positions.getX(i) + position.x - doorFrame.position.x) /
          (doorFrame.size.x * 0.8);
        const falloff = Math.max(0, 1 - across ** 2);
        if (normals.getZ(i) > 0.99) {
          strength = 0.21 * falloff ** 2 * (positions.getY(i) / dimensions.y + 0.5);
        } else if (normals.getY(i) > 0.99) {
          const depth = dimensions.z / 2 - positions.getZ(i);
          strength = 0.21 * falloff ** 2 * Math.max(0, 1 - depth / 0.23);
        }
      }
      colors.push(color.r * shade, color.g * shade, color.b * shade);
      emission[i * 3] = onTheClock ? 0 : strength;
      emission[i * 3 + 1] = dayGlow;
      emission[i * 3 + 2] = onTheClock ? strength : 0;
    }
    geometry.setAttribute("color", new Float32BufferAttribute(colors, 3));
    geometry.setAttribute("cityEmission", new Float32BufferAttribute(emission, 3));
    geometry.translate(position.x, position.y, position.z);
    return geometry;
  });
  const merged = mergeGeometries(geometries, false);
  for (const geometry of geometries) geometry.dispose();
  return merged;
}

/** Faded facades share the live illumination colors with the original. */
class FacadeMaterial extends MeshLambertMaterial {
  private glow: Color;
  private roofDayGlow: Color;
  private lamp: Color;

  constructor(glow = new Color(0), roofDayGlow = new Color(0), lamp = new Color(0)) {
    super({ vertexColors: true });
    this.glow = glow;
    this.roofDayGlow = roofDayGlow;
    this.lamp = lamp;
  }

  override copy(source: FacadeMaterial): this {
    super.copy(source);
    this.glow = source.glow;
    this.roofDayGlow = source.roofDayGlow;
    this.lamp = source.lamp;
    return this;
  }

  override onBeforeCompile(shader: WebGLProgramParametersWithUniforms): void {
    shader.uniforms.cityGlow = { value: this.glow };
    shader.uniforms.roofDayGlow = { value: this.roofDayGlow };
    shader.uniforms.cityLamp = { value: this.lamp };
    shader.vertexShader = shader.vertexShader
      .replace(
        "#include <common>",
        "#include <common>\nattribute vec3 cityEmission;\nvarying vec3 vCityEmission;",
      )
      .replace("#include <begin_vertex>", "#include <begin_vertex>\nvCityEmission = cityEmission;");
    shader.fragmentShader = shader.fragmentShader
      .replace(
        "#include <common>",
        "#include <common>\nuniform vec3 cityGlow;\nuniform vec3 roofDayGlow;\nuniform vec3 cityLamp;\nvarying vec3 vCityEmission;",
      )
      .replace(
        "#include <emissivemap_fragment>",
        "#include <emissivemap_fragment>\ntotalEmissiveRadiance += cityGlow * vCityEmission.x + roofDayGlow * vCityEmission.y + cityLamp * vCityEmission.z;",
      );
  }
}

/** Trim follows the walls and roof, except where it is a wall itself. */
export const shapesBuilding = ({ role, tone }: BuildingPart): boolean =>
  role !== "trim" || tone === "wall";

/**
 * The six work-area buildings: one merged mesh each (tones as vertex colors), plus every window
 * drawn as one instanced mesh. Each mesh lists its main envelopes in `userData.boxes` for the hover glow.
 */
export function Buildings({ layout, materials }: { layout: CityLayout; materials: CityMaterials }) {
  const windowGeometry = useMemo(() => new BoxGeometry(0.27, 0.44, 0.055), []);
  const material = useMemo(
    () => new FacadeMaterial(materials.doorGlow, materials.roofDayGlow, materials.lampGlow.color),
    [materials],
  );
  const parts = useMemo(
    () => layout.areas.map((area) => ({ id: area.id, parts: buildingParts(area) })),
    [layout],
  );
  // Tone colors are baked in, so a new palette (new materials) rebuilds the geometry.
  const buildings = useMemo(
    () =>
      parts.map((building) => ({
        id: building.id,
        boxes: building.parts
          .filter(shapesBuilding)
          .map(({ position, size }) => ({ position, size })),
        geometry: mergeParts(building.parts, materials),
      })),
    [parts, materials],
  );
  useEffect(
    () => () => {
      for (const building of buildings) building.geometry.dispose();
    },
    [buildings],
  );
  useEffect(() => () => material.dispose(), [material]);
  useEffect(() => () => windowGeometry.dispose(), [windowGeometry]);
  // The same list for as long as the layout: placing it again would show a faded building's
  // windows, which the fader has scaled to nothing.
  const windows = useMemo(() => windowSites(layout), [layout]);
  // More windows come on as the evening does. Only their colors change.
  const dusk = duskShare(useEmissiveLevel());
  const panes = useMemo(() => {
    const dark = new Color(DARK_PANE);
    return windows.map(({ color, byDay }) =>
      byDay ? new Color(color) : dark.clone().lerp(new Color(color), dusk),
    );
  }, [windows, dusk]);
  return (
    <group name="buildings" matrixAutoUpdate={false}>
      {buildings.map((building) => (
        <group key={building.id} name={`building-${building.id}`} matrixAutoUpdate={false}>
          <mesh
            geometry={building.geometry}
            material={material}
            userData={{ boxes: building.boxes }}
            matrixAutoUpdate={false}
          />
        </group>
      ))}
      <Instances
        geometry={windowGeometry}
        material={materials.windowGlow}
        items={windows}
        tints={panes}
      />
    </group>
  );
}
