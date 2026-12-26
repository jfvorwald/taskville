import { useEffect, useMemo } from "react";
import {
  BufferGeometry,
  Color,
  Float32BufferAttribute,
  MeshBasicMaterial,
  SRGBColorSpace,
} from "three";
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

/** How far in under the slab the light and shadow reach: past what the camera's tilt can show. */
const HIDDEN = -3;

/** The stops' alpha at a distance out, straight between them and held before the first. */
function alphaAt(stops: readonly Stop[], out: number): number {
  const next = stops.findIndex((stop) => stop.out >= out);
  if (next === 0) return (stops[0] as Stop).alpha;
  if (next < 0) return 0;
  const near = stops[next - 1] as Stop;
  const far = stops[next] as Stop;
  return near.alpha + ((far.alpha - near.alpha) * (out - near.out)) / (far.out - near.out);
}

const HALO: readonly Stop[] = [
  { out: 0, alpha: 0.85 },
  { out: 3, alpha: 0.5 },
  { out: 7, alpha: 0.2 },
  { out: 13, alpha: 0 },
];
const SHADE: readonly Stop[] = [
  { out: -1.2, alpha: 0.8 },
  { out: 0.6, alpha: 0.4 },
  { out: 2.8, alpha: 0 },
];
const RIM: readonly Stop[] = [
  { out: -0.4, alpha: 0.5 },
  { out: 0, alpha: 0.5 },
  { out: 0.35, alpha: 0.18 },
  { out: 1.1, alpha: 0 },
];

/** Where the composed wash changes slope. */
const WASH_AT = [HIDDEN, -1.2, 0, 0.6, 2.8, 3, 7, 13];

/** A color and its alpha as the screen holds them, sRGB, which is where the layers are mixed. */
type Paint = readonly [r: number, g: number, b: number, alpha: number];

const channels = (hex: string) =>
  [1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16) / 255) as [
    number,
    number,
    number,
  ];

/**
 * The broad light behind the city with the slab's shadow over it, mixed here into one layer. The
 * same picture as two layers, and each pixel around the city is painted once instead of twice.
 */
function lightAndShadow(halo: string, shade: string, out: number): Paint {
  const under = alphaAt(HALO, out);
  const over = alphaAt(SHADE, out);
  const alpha = over + under * (1 - over);
  const h = channels(halo);
  const s = channels(shade);
  const mix = (i: 0 | 1 | 2) =>
    alpha === 0 ? h[i] : (s[i] * over + h[i] * under * (1 - over)) / alpha;
  return [mix(0), mix(1), mix(2), alpha];
}

/**
 * Two flat rings under the slab: the light and shadow that set the city off from its ground, and a
 * thin glow along its foot. Neither has a middle, which the slab always hides and which would be
 * paid for in every frame. One draw call, and no second pass over the picture.
 */
function washes(layout: CityLayout, palette: CityPalette): BufferGeometry {
  const position: number[] = [];
  const colors: number[] = [];
  const color = new Color();
  const wash = (y: number, stops: readonly number[], paint: (out: number) => Paint) => {
    const rings = stops.map((out) => ring(layout.bounds, out, y));
    const paints = stops.map(paint);
    const push = (at: readonly number[], [r, g, b, alpha]: Paint) => {
      position.push(...at);
      color.setRGB(r, g, b, SRGBColorSpace);
      colors.push(color.r, color.g, color.b, alpha);
    };
    for (let band = 1; band < rings.length; band++) {
      const inner = rings[band - 1] as number[][];
      const outer = rings[band] as number[][];
      const near = paints[band - 1] as Paint;
      const far = paints[band] as Paint;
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
  const shade = palette.shade ?? "#050a14";
  wash(-2.1, WASH_AT, (out) => lightAndShadow(halo, shade, out));
  const rim = channels(palette.rim ?? "#6fa8f0");
  wash(
    -1.04,
    RIM.map(({ out }) => out),
    (out) => [...rim, alphaAt(RIM, out)],
  );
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
