import { useCallback, useEffect, useMemo } from "react";
import {
  AdditiveBlending,
  CanvasTexture,
  Color,
  type InstancedMesh,
  Matrix4,
  MeshBasicMaterial,
  PlaneGeometry,
  type WebGLProgramParametersWithUniforms,
} from "three";
import type { CityLayout } from "../layout/index.ts";
import { DAY_EMISSIVE, duskShare, openLevel } from "../lighting/emissive.ts";
import { LAMP_POLE_HEIGHT } from "./BreakProps.tsx";
import { type CityMaterials, useEmissiveLevel } from "./materials.ts";
import { doorThreshold } from "./parts.ts";
import { POLE_HEIGHT } from "./Scenery.tsx";

interface Halo {
  x: number;
  y: number;
  z: number;
  /** Across, in meters. */
  size: number;
  strength: number;
}

/** `door` is how bright a door's light is beside a lamp's, `street` how far the lamps are on. */
function halos(layout: CityLayout, door: number, street: number): Halo[] {
  const posts = layout.breakSites.flatMap(({ props }) => props.filter((p) => p.kind === "lamp"));
  return [
    ...layout.props.lamps.map(({ x, z }) => ({
      x,
      y: POLE_HEIGHT + 0.1,
      z,
      size: 2.1,
      strength: street,
    })),
    ...posts.map(({ x, z }) => ({
      x,
      y: LAMP_POLE_HEIGHT + 0.15,
      z,
      size: 2.1,
      strength: street,
    })),
    ...layout.areas.map((area) => {
      const { x, z } = doorThreshold(area);
      // Low and no wider than the door's surround: the canopy above it is seen.
      return { x, y: 0.55, z: z + 0.1, size: 2.3, strength: 0.7 * door };
    }),
  ];
}

function glowTexture(): CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = 64;
  canvas.height = 64;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    const gradient = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
    for (const [at, alpha] of [
      [0, 1],
      [0.19, 0.72],
      [0.39, 0.34],
      [0.6, 0.13],
      [0.8, 0.03],
      [1, 0],
    ] as const)
      gradient.addColorStop(at, `rgba(255,255,255,${alpha})`);
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, 64, 64);
  }
  return new CanvasTexture(canvas);
}

/** Each quad turns to the camera about its own middle, which is then pulled toward the viewer so
 * that the lamp head or door it surrounds does not cut it in half. */
function faceCamera(shader: WebGLProgramParametersWithUniforms): void {
  shader.vertexShader = shader.vertexShader.replace(
    "#include <project_vertex>",
    `vec4 mvPosition = modelViewMatrix * instanceMatrix * vec4( 0.0, 0.0, 0.0, 1.0 );
mvPosition.xy += position.xy * length( instanceMatrix[ 0 ].xyz );
mvPosition.z += 0.45;
gl_Position = projectionMatrix * mvPosition;`,
  );
}

/** The light in the air around every lamp and door, one instanced mesh for all of them. */
export function Halos({ layout, materials }: { layout: CityLayout; materials: CityMaterials }) {
  const level = useEmissiveLevel();
  // 1 wherever the palette gives doors no day level of their own: the halos then stay put.
  const door = openLevel(level, materials.openDay) / Math.max(level, DAY_EMISSIVE);
  const street = duskShare(level);
  const items = useMemo(() => halos(layout, door, street), [layout, door, street]);
  const resources = useMemo(() => {
    const map = glowTexture();
    const material = new MeshBasicMaterial({
      map,
      transparent: true,
      opacity: 0.45,
      depthWrite: false,
      blending: AdditiveBlending,
    });
    material.onBeforeCompile = faceCamera;
    material.customProgramCacheKey = () => "city-halo";
    return { map, material, quad: new PlaneGeometry(1, 1) };
  }, []);
  useEffect(
    () => () => {
      resources.map.dispose();
      resources.material.dispose();
      resources.quad.dispose();
    },
    [resources],
  );
  const place = useCallback(
    (mesh: InstancedMesh | null) => {
      if (!mesh) return;
      mesh.updateMatrix();
      const matrix = new Matrix4();
      const tint = new Color();
      items.forEach(({ x, y, z, size, strength }, i) => {
        mesh.setMatrixAt(i, matrix.makeScale(size, size, size).setPosition(x, y, z));
        mesh.setColorAt(i, tint.setScalar(strength));
      });
      mesh.instanceMatrix.needsUpdate = true;
      // A layout of the same size keeps the mesh, and its strengths are sent only when marked.
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      mesh.computeBoundingSphere();
    },
    [items],
  );
  // The lamps' own live color, so the halos follow the clock and the theme.
  resources.material.color = materials.lampGlow.color;
  return (
    <group name="halos" matrixAutoUpdate={false}>
      <instancedMesh
        ref={place}
        args={[resources.quad, resources.material, items.length]}
        raycast={() => {}}
        frustumCulled={false}
        matrixAutoUpdate={false}
      />
    </group>
  );
}
