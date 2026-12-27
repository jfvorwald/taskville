import { useEffect, useLayoutEffect, useMemo, useSyncExternalStore } from "react";
import { Color, MeshBasicMaterial, MeshLambertMaterial } from "three";
import { duskShare, openLevel, paneBoost } from "../lighting/emissive.ts";
import type { CityPalette } from "./palette.ts";

/** Palette entries that no lit material is made from. */
type ExtraColor = "roofDayGlow" | "halo" | "shade" | "rim" | "roofTop" | "roofPanel" | "openDay";

export interface CityMaterials {
  lambert: Record<keyof Omit<CityPalette, ExtraColor>, MeshLambertMaterial>;
  windowGlow: MeshBasicMaterial;
  lampGlow: MeshBasicMaterial;
  /** The heads of the street lamps: unlit by day, the color of their poles. */
  streetGlow: MeshBasicMaterial;
  /** The lamps' color at the level of windows and doors: the light on and around a door. */
  doorGlow: Color;
  openDay: number | undefined;
  /** The palette's own color for roof tops inside their rims, where it has one. */
  roofTop: Color | undefined;
  roofPanel: Color | undefined;
  roofDayGlow: Color;
}

/**
 * Set the window and lamp glow to the palette color scaled by `level` (0..1, the shared emissive
 * level). Always computed from the palette, never the current color, so repeated calls do not
 * drift; level 1 is the palette hex. Allocation free, so it is safe to call as the level changes.
 */
export function applyEmissiveLevel(
  materials: Pick<CityMaterials, "windowGlow" | "lampGlow">,
  level: number,
  palette: CityPalette,
): void {
  materials.windowGlow.color
    .set(palette.windowGlow)
    .multiplyScalar(openLevel(level, palette.openDay));
  materials.lampGlow.color.set(palette.lampGlow).multiplyScalar(level);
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

/** The shared emissive level, for what is colored by more than the two glow materials. */
export function useEmissiveLevel(): number {
  return useSyncExternalStore(subscribeEmissiveLevel, readEmissiveLevel);
}

/** Shared materials for the whole city, created once per palette and disposed on change. */
export function useCityMaterials(palette: CityPalette): CityMaterials {
  const materials = useMemo(() => {
    const { roofDayGlow, halo, shade, rim, roofTop, roofPanel, openDay, ...surfaceColors } =
      palette;
    const lambert = {} as CityMaterials["lambert"];
    for (const key of Object.keys(surfaceColors) as Array<keyof typeof surfaceColors>) {
      lambert[key] = new MeshLambertMaterial({ color: surfaceColors[key] });
    }
    return {
      lambert,
      windowGlow: new MeshBasicMaterial({ color: palette.windowGlow }),
      lampGlow: new MeshBasicMaterial({ color: palette.lampGlow }),
      streetGlow: new MeshBasicMaterial({ color: palette.lampPole }),
      doorGlow: new Color(palette.lampGlow),
      openDay,
      roofTop: roofTop === undefined ? undefined : new Color(roofTop),
      roofPanel: roofPanel === undefined ? undefined : new Color(roofPanel),
      roofDayGlow: new Color(roofDayGlow ?? 0),
    };
  }, [palette]);
  const level = useEmissiveLevel();
  // A layout effect: materials made for a new palette are scaled before their first paint.
  useLayoutEffect(() => {
    applyEmissiveLevel(materials, level, palette);
    // Panes are lifted by day here, on the one material they share: a light change then leaves
    // the window instances alone, and those of a faded building stay hidden. A palette with a
    // day level of its own for them is taken at its word.
    const open = openLevel(level, palette.openDay);
    if (palette.openDay === undefined) materials.windowGlow.color.multiplyScalar(paneBoost(open));
    materials.doorGlow.set(palette.lampGlow).multiplyScalar(open);
    materials.streetGlow.color
      .set(palette.lampPole)
      .lerp(materials.lampGlow.color, duskShare(level));
    // The daylight tint tapers as the existing nighttime illumination takes over.
    materials.roofDayGlow.set(palette.roofDayGlow ?? 0).multiplyScalar(1 - level);
  }, [materials, level, palette]);
  useEffect(
    () => () => {
      for (const m of Object.values(materials.lambert)) m.dispose();
      materials.windowGlow.dispose();
      materials.lampGlow.dispose();
      materials.streetGlow.dispose();
    },
    [materials],
  );
  return materials;
}
