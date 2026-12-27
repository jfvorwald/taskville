import type { Tone } from "./parts.ts";

/**
 * Colors for the city's shared materials. Theme tickets supply their own palette; this default
 * is a calm neutral one. One material per entry is created and shared by every mesh.
 */
export interface CityPalette extends Record<Tone, string> {
  ground: string;
  street: string;
  plaza: string;
  plazaMark: string;
  lampPole: string;
  lampGlow: string;
  treeTrunk: string;
  treeCrown: string;
  barCounter: string;
  barStool: string;
  smokeBench: string;
  windowGlow: string;
  roofDayGlow?: string;
  /** The light behind the city, the shadow under its slab, and the rim on its far side. */
  halo?: string;
  shade?: string;
  rim?: string;
  /** A roof's top inside its rim, and the skylights' slopes. Without it, dark. */
  roofTop?: string;
  /** A raised panel in the middle of a roof. Without it, as the top around it. */
  roofPanel?: string;
  /** The level windows and doors show in full day, 0 to 1. Without it they follow the lamps. */
  openDay?: number;
}

export const DEFAULT_CITY_PALETTE: CityPalette = {
  wall: "#aab3c2",
  roof: "#7d8798",
  accent: "#6ea8d9",
  dark: "#4b5565",
  glass: "#8fd0e8",
  door: "#39414f",
  ground: "#68758b",
  street: "#3b4453",
  plaza: "#8a97ad",
  plazaMark: "#6ea8d9",
  lampPole: "#2a303a",
  lampGlow: "#f2d48a",
  treeTrunk: "#5b4a3a",
  treeCrown: "#5f9a6a",
  barCounter: "#7a5a46",
  barStool: "#c9893f",
  smokeBench: "#8a6f52",
  windowGlow: "#e8d9a8",
};
