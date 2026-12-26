import { useEffect, useLayoutEffect, useMemo, useSyncExternalStore } from "react";
import { Color, MeshBasicMaterial, MeshLambertMaterial } from "three";
import { DAY_EMISSIVE } from "../lighting/emissive.ts";
import type { CityPalette } from "./palette.ts";

type ExtraColor = "roofDayGlow" | "windowDay" | "lampDay" | "halo" | "shade" | "rim";

export interface CityMaterials {
  lambert: Record<keyof Omit<CityPalette, ExtraColor>, MeshLambertMaterial>;
  windowGlow: MeshBasicMaterial;
  lampGlow: MeshBasicMaterial;
  roofDayGlow: Color;
}

const dayColor = new Color();

function glowColor(target: Color, night: string, day: string | undefined, level: number): void {
  if (day === undefined) {
    target.set(night).multiplyScalar(level);
    return;
  }
  const t = Math.min(1, Math.max(0, (level - DAY_EMISSIVE) / (1 - DAY_EMISSIVE)));
  target.set(night).lerp(dayColor.set(day), 1 - t);
}

/**
 * Set the window and lamp glow to the palette color scaled by `level` (0..1, the shared emissive
 * level), or, for a theme with its own day colors, to a mix that goes from the day color at the
 * day level to the palette color at night. Always computed from the palette, never the current
 * color, so repeated calls do not drift; level 1 is the palette hex. Allocation free, so it is
 * safe to call as the level changes.
 */
export function applyEmissiveLevel(
  materials: Pick<CityMaterials, "windowGlow" | "lampGlow">,
  level: number,
  palette: CityPalette,
): void {
  glowColor(materials.windowGlow.color, palette.windowGlow, palette.windowDay, level);
  glowColor(materials.lampGlow.color, palette.lampGlow, palette.lampDay, level);
}

// The one shared emissive level. `DayNightLighting` publishes it; every city material set reads
// it. Full until the lighting publishes, so a city without lighting keeps the palette glow.
let sharedEmissiveLevel = 1;
const emissiveListeners = new Set<() => void>();

/** Publish the shared emissive level; the glow materials follow on the next commit. */
export function setSharedEmissiveLevel(level: number): void {
  if (level === sharedEmissiveLevel) return;
  sharedEmissiveLevel = level;
  for (const listener of emissiveListeners) listener();
}

function subscribeEmissiveLevel(listener: () => void): () => void {
  emissiveListeners.add(listener);
  return () => {
    emissiveListeners.delete(listener);
  };
}

const readEmissiveLevel = () => sharedEmissiveLevel;

/** Shared materials for the whole city, created once per palette and disposed on change. */
export function useCityMaterials(palette: CityPalette): CityMaterials {
  const materials = useMemo(() => {
    const { roofDayGlow, windowDay, lampDay, halo, shade, rim, ...surfaceColors } = palette;
    const lambert = {} as CityMaterials["lambert"];
    for (const key of Object.keys(surfaceColors) as Array<keyof typeof surfaceColors>) {
      lambert[key] = new MeshLambertMaterial({ color: surfaceColors[key] });
    }
    return {
      lambert,
      windowGlow: new MeshBasicMaterial({ color: palette.windowGlow }),
      lampGlow: new MeshBasicMaterial({ color: palette.lampGlow }),
      roofDayGlow: new Color(roofDayGlow ?? 0),
    };
  }, [palette]);
  const level = useSyncExternalStore(subscribeEmissiveLevel, readEmissiveLevel);
  // A layout effect: materials made for a new palette are scaled before their first paint.
  useLayoutEffect(() => {
    applyEmissiveLevel(materials, level, palette);
    // The daylight tint tapers as the existing nighttime illumination takes over.
    materials.roofDayGlow.set(palette.roofDayGlow ?? 0).multiplyScalar(1 - level);
  }, [materials, level, palette]);
  useEffect(
    () => () => {
      for (const m of Object.values(materials.lambert)) m.dispose();
      materials.windowGlow.dispose();
      materials.lampGlow.dispose();
    },
    [materials],
  );
  return materials;
}
