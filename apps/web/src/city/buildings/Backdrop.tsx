import { useEffect, useMemo } from "react";
import { BufferGeometry, Color, Float32BufferAttribute, MeshBasicMaterial } from "three";
import type { CityLayout } from "../layout/index.ts";
import type { CityPalette } from "./palette.ts";

/** Points along one rounded corner of a ring. */
const CORNER_STEPS = 6;

/** The slab's outline, `out` meters further out, at height `y`. */
function ring({ minX, minZ, maxX, maxZ }: CityLayout["bounds"], out: number, y: number) {
  const corners = [
    [maxX, maxZ],
    [minX, maxZ],
    [minX, minZ],
    [maxX, minZ],
  ] as const;
  return corners.flatMap(([x, z], corner) =>
    Array.from({ length: CORNER_STEPS + 1 }, (_, step) => {
      const angle = ((corner + step / CORNER_STEPS) * Math.PI) / 2;
      // An inset ring keeps the rectangle's own corners.
      return out < 0
        ? [x - Math.sign(x) * -out, y, z - Math.sign(z) * -out]
        : [x + Math.cos(angle) * out, y, z + Math.sin(angle) * out];
    }),
  );
}

interface Stop {
  out: number;
  alpha: number;
}

/**
 * Three flat washes under the slab, in the order they are painted: a broad light behind the city,
 * the shadow the slab throws, and a thin glow along its foot. They set the city off from its
 * ground without a second pass over the picture, in one draw call.
 */
function washes(layout: CityLayout, palette: CityPalette): BufferGeometry {
  const position: number[] = [];
  const colors: number[] = [];
  const color = new Color();
  const wash = (hex: string, y: number, stops: readonly Stop[]) => {
    color.set(hex);
    const rings = stops.map(({ out }) => ring(layout.bounds, out, y));
    const push = (at: readonly number[], alpha: number) => {
      position.push(...at);
      colors.push(color.r, color.g, color.b, alpha);
    };
    // The middle of the first ring is filled, then each pair of rings is a band.
    const first = rings[0] as number[][];
    const { minX, minZ, maxX, maxZ } = layout.bounds;
    const middle = [(minX + maxX) / 2, y, (minZ + maxZ) / 2];
    for (let i = 0; i < first.length; i++) {
      const next = (i + 1) % first.length;
      push(middle, stops[0]?.alpha ?? 0);
      push(first[next] as number[], stops[0]?.alpha ?? 0);
      push(first[i] as number[], stops[0]?.alpha ?? 0);
    }
    for (let band = 1; band < rings.length; band++) {
      const inner = rings[band - 1] as number[][];
      const outer = rings[band] as number[][];
      const near = stops[band - 1]?.alpha ?? 0;
      const far = stops[band]?.alpha ?? 0;
      for (let i = 0; i < inner.length; i++) {
        const next = (i + 1) % inner.length;
        push(inner[i] as number[], near);
        push(inner[next] as number[], near);
        push(outer[i] as number[], far);
        push(outer[i] as number[], far);
        push(inner[next] as number[], near);
        push(outer[next] as number[], far);
      }
    }
  };
  const halo = palette.halo ?? palette.ground;
  wash(halo, -2.6, [
    { out: 0, alpha: 0.85 },
    { out: 3, alpha: 0.5 },
    { out: 7, alpha: 0.2 },
    { out: 13, alpha: 0 },
  ]);
  wash(palette.shade ?? "#050a14", -2.1, [
    { out: -1.2, alpha: 0.8 },
    { out: 0.6, alpha: 0.4 },
    { out: 2.8, alpha: 0 },
  ]);
  wash(palette.rim ?? "#6fa8f0", -1.04, [
    { out: 0, alpha: 0.5 },
    { out: 0.35, alpha: 0.18 },
    { out: 1.1, alpha: 0 },
  ]);
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new Float32BufferAttribute(position, 3));
  geometry.setAttribute("color", new Float32BufferAttribute(colors, 4));
  return geometry;
}

/** What the city stands against. It is never picked: it is only light and shade. */
export function Backdrop({ layout, palette }: { layout: CityLayout; palette: CityPalette }) {
  const geometry = useMemo(() => washes(layout, palette), [layout, palette]);
  const material = useMemo(
    () => new MeshBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false }),
    [],
  );
  useEffect(() => () => geometry.dispose(), [geometry]);
  useEffect(() => () => material.dispose(), [material]);
  return (
    <mesh
      name="backdrop"
      geometry={geometry}
      material={material}
      raycast={() => {}}
      renderOrder={-1}
      matrixAutoUpdate={false}
    />
  );
}
