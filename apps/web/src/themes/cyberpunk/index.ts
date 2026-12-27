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
  "--tv-city-wall": "#45597f",
  "--tv-city-roof": "#34527f",
  "--tv-city-accent": "#7186a0",
  "--tv-city-dark": "#293952",
  "--tv-city-glass": "#5aaec7",
  "--tv-city-roof-day-glow": "#00a8ff",
  "--tv-city-roof-top": "#526892",
  "--tv-city-roof-panel": "#3d4d70",
  "--tv-city-door": "#2a5371",
  "--tv-city-ground": "#3b4e74",
  "--tv-city-street": "#33456a",
  "--tv-city-plaza": "#40557b",
  "--tv-city-plaza-mark": "#35d6ff",
  "--tv-city-lamp-pole": "#263750",
  "--tv-city-lamp-glow": "#86dcff",
  "--tv-city-tree-trunk": "#2b394c",
  "--tv-city-tree-crown": "#34746d",
  "--tv-city-bar-counter": "#8a5c46",
  "--tv-city-bar-stool": "#b47a50",
  "--tv-city-smoke-bench": "#9a6a50",
  "--tv-city-window-glow": "#ffffff",
  "--tv-city-open-day": "0.6",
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
  "--tv-city-wall": "#324772",
  "--tv-city-roof": "#2b477c",
  "--tv-city-roof-top": "#506897",
  "--tv-city-roof-panel": "#3b4c70",
  "--tv-city-ground": "#34496f",
  "--tv-city-street": "#2c3e62",
  "--tv-city-plaza": "#304569",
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
