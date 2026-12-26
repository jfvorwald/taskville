import type { ThemeDefinition, ThemeTokens } from "../core/contract.ts";

/**
 * Cyberpunk (docs/ui/01-minimal-3d-city.png, top left): a deep navy night city, slate-blue
 * buildings, cyan neon strips on corners and roof edges, warm window lights.
 */
const tokens: ThemeTokens = {
  "--tv-scene-bg": "#152236",
  "--tv-surface": "#17263b",
  "--tv-text": "#d8e6ff",
  "--tv-text-muted": "#b8c2db",
  "--tv-accent": "#35d6ff",
  "--tv-focus": "#ffb84d",
  "--tv-ok": "#5fb98a",
  "--tv-neon": "#35d6ff",
  "--tv-radius": "4px",
  "--tv-font": '"Avenir Next", "Segoe UI", system-ui, sans-serif',
  "--tv-city-wall": "#596c89",
  "--tv-city-roof": "#4f6281",
  "--tv-city-accent": "#7186a0",
  "--tv-city-dark": "#293952",
  "--tv-city-glass": "#5aaec7",
  "--tv-city-roof-day-glow": "#00a8ff",
  "--tv-city-door": "#2a5371",
  "--tv-city-ground": "#455674",
  "--tv-city-street": "#3b4d69",
  "--tv-city-plaza": "#495e7c",
  "--tv-city-plaza-mark": "#35d6ff",
  "--tv-city-lamp-pole": "#263750",
  "--tv-city-lamp-glow": "#86dcff",
  "--tv-city-tree-trunk": "#2b394c",
  "--tv-city-tree-crown": "#34746d",
  "--tv-city-bar-counter": "#415576",
  "--tv-city-bar-stool": "#667489",
  "--tv-city-smoke-bench": "#566b87",
  "--tv-city-window-glow": "#ffffff",
  // A night city by day too: its windows and lamps stay lit, as in the approved pictures.
  "--tv-city-window-day": "#e8f4ff",
  "--tv-city-lamp-day": "#8fdcff",
  "--tv-city-halo": "#2b4470",
  "--tv-city-shade": "#060d1c",
  "--tv-city-rim": "#6fa8f5",
};

/** Night: deeper sky, dimmer walls, brighter neon and lights. */
const night: Partial<ThemeTokens> = {
  "--tv-scene-bg": "#0c1629",
  "--tv-text-muted": "#c5d1e7",
  "--tv-neon": "#7df4ff",
  "--tv-accent": "#7df4ff",
  "--tv-city-wall": "#485a78",
  "--tv-city-roof": "#465779",
  "--tv-city-ground": "#4e6080",
  "--tv-city-street": "#445575",
  "--tv-city-plaza": "#445878",
  "--tv-city-plaza-mark": "#7df4ff",
  "--tv-city-lamp-glow": "#82d9ff",
  "--tv-city-window-glow": "#ffffff",
  "--tv-city-halo": "#1c3058",
  "--tv-city-shade": "#02050e",
  "--tv-city-rim": "#5e93ee",
};

export const cyberpunkTheme: ThemeDefinition = {
  id: "cyberpunk",
  name: "Cyberpunk",
  tokens,
  night,
  history: { tint: "#4aa8e8", desaturate: 0.3 },
  accents: [
    {
      id: "dispatch-beacon",
      areas: ["dispatch"],
      tone: "neon",
      glow: true,
      x: 0,
      y: 9.6,
      z: 0,
      sx: 0.16,
      sy: 0.1,
      sz: 0.16,
    },
  ],
  voice: { phrases: {} },
};
