import { frontRoofEdge, windowSites } from "../../city/buildings/parts.ts";
import { CITY_LAYOUT } from "../../city/layout/index.ts";
import type { ThemeAccent, ThemeDefinition, ThemeTokens } from "../core/contract.ts";

/**
 * Frutiger Aero (docs/ui/01-minimal-3d-city.png, bottom right): a pale sky-blue world, white
 * buildings with glassy cyan panels, a bright blue water plaza, soft green trees.
 */
const tokens: ThemeTokens = {
  "--tv-scene-bg": "#cfe9fb",
  "--tv-surface": "#eaf6ff",
  "--tv-text": "#0f3f73",
  "--tv-text-muted": "#385c7e",
  "--tv-accent": "#1873b3",
  "--tv-focus": "#a16410",
  "--tv-ok": "#1f7a4d",
  "--tv-neon": "#5fd8ff",
  "--tv-radius": "14px",
  "--tv-font": '"Segoe UI", "Frutiger", "Avenir Next", system-ui, sans-serif',
  "--tv-city-wall": "#ffffff",
  "--tv-city-roof": "#eef6fd",
  "--tv-city-accent": "#46b4ee",
  "--tv-city-roof-top": "#46b4ee",
  "--tv-city-dark": "#9fb9d0",
  "--tv-city-glass": "#5cc8f4",
  "--tv-city-door": "#58b6e6",
  "--tv-city-ground": "#d6e8f8",
  "--tv-city-street": "#bdd7ee",
  "--tv-city-plaza": "#2fa0f0",
  "--tv-city-plaza-mark": "#bfeaff",
  "--tv-city-lamp-pole": "#8fb2cc",
  "--tv-city-lamp-glow": "#e6fbff",
  "--tv-city-tree-trunk": "#6b8a78",
  "--tv-city-tree-crown": "#3fae6a",
  "--tv-city-bar-counter": "#c09468",
  "--tv-city-bar-stool": "#e08a5c",
  "--tv-city-smoke-bench": "#b8a27a",
  "--tv-city-window-glow": "#fff4c2",
  "--tv-city-open-day": "0.6",
  "--tv-city-halo": "#f6fcff",
  "--tv-city-shade": "#86acce",
  "--tv-city-rim": "#9fe2ff",
};

/** Night: a deeper dusk blue, the water and glass glow. */
const night: Partial<ThemeTokens> = {
  "--tv-scene-bg": "#1a3a63",
  "--tv-surface": "#16314f",
  "--tv-text": "#dff2ff",
  "--tv-text-muted": "#9cc2e4",
  "--tv-accent": "#40a2e6",
  "--tv-focus": "#ff9f1a",
  "--tv-ok": "#5fb98a",
  "--tv-neon": "#8ae8ff",
  "--tv-city-wall": "#aec4da",
  "--tv-city-roof": "#92a9c2",
  "--tv-city-glass": "#7fe0ff",
  "--tv-city-ground": "#6d89a8",
  "--tv-city-street": "#5b7998",
  "--tv-city-plaza": "#2d8fe0",
  "--tv-city-plaza-mark": "#9fe4ff",
  "--tv-city-lamp-glow": "#fffbe0",
  "--tv-city-window-glow": "#ffeaa0",
  "--tv-city-halo": "#31649c",
  "--tv-city-shade": "#08182e",
  "--tv-city-rim": "#86d8ff",
};

const SKIRT = 1.65;

/** Glass panels either side of the door (clear of its 0.7 m half width) and a bright roof edge. */
function glassAccents(): ThemeAccent[] {
  const accents: ThemeAccent[] = [];
  const glazed = new Set(windowSites(CITY_LAYOUT).map((site) => site.areaId));
  for (const area of CITY_LAYOUT.areas) {
    const { halfX, halfZ } = area.footprint;
    const h = area.height;
    const panelH = h - SKIRT - 0.14;
    const panelX = halfX - 0.75;
    // Between the wall and the window plates, so the lit panes stay in front of the glass.
    const behind = glazed.has(area.id);
    for (const side of [-1, 1]) {
      accents.push({
        id: `${area.id}-glass-${side < 0 ? "l" : "r"}`,
        areas: [area.id],
        tone: "glass",
        glow: false,
        x: side * panelX,
        y: SKIRT + panelH / 2,
        z: halfZ - (behind ? 0.06 : 0.03),
        sx: 1.0,
        sy: panelH,
        sz: behind ? 0.04 : 0.08,
      });
    }
    const edge = frontRoofEdge(area);
    const edgeHeight = 0.07;
    accents.push({
      id: `${area.id}-roof-edge`,
      areas: [area.id],
      tone: "neon",
      glow: true,
      x: 0,
      y: edge.y + (area.id === "security" ? edgeHeight / 2 : 0.04),
      z: edge.z - 0.06,
      sx: halfX * 2 - 0.3,
      sy: edgeHeight,
      sz: 0.1,
    });
  }
  return accents;
}

export const aeroTheme: ThemeDefinition = {
  id: "aero",
  name: "Frutiger Aero",
  tokens,
  night,
  history: { tint: "#8fb8d8", desaturate: 0.3 },
  accents: glassAccents(),
  voice: { phrases: {} },
};
