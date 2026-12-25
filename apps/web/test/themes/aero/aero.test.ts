import { describe, expect, it } from "vitest";
import { windowSites } from "../../../src/city/buildings/parts.ts";
import { CITY_LAYOUT } from "../../../src/city/layout/index.ts";
import { aeroTheme } from "../../../src/themes/aero/index.ts";
import {
  CITY_PALETTE_KEYS,
  cityPaletteFromTokens,
  resolveTokens,
  validateAccents,
  validateTheme,
} from "../../../src/themes/core/contract.ts";

const lum = (hex: string) => {
  const n = Number.parseInt(hex.slice(1), 16);
  return ((n >> 16) & 255) + ((n >> 8) & 255) + (n & 255);
};

describe("aero theme", () => {
  it("satisfies the theme contract", () => {
    expect(aeroTheme.id).toBe("aero");
    expect(validateTheme(aeroTheme)).toEqual([]);
    expect(validateAccents(CITY_LAYOUT, aeroTheme.accents)).toEqual([]);
  });

  it("is a bright, glassy blue day theme with a darker night", () => {
    const day = resolveTokens(aeroTheme, "day");
    const night = resolveTokens(aeroTheme, "night");
    expect(lum(day["--tv-scene-bg"])).toBeGreaterThan(600);
    expect(lum(night["--tv-scene-bg"])).toBeLessThan(lum(day["--tv-scene-bg"]));
    // Blue-led: the plaza is the water, blue channel dominates.
    const plaza = Number.parseInt(day["--tv-city-plaza"].slice(1), 16);
    expect(plaza & 255).toBeGreaterThan((plaza >> 16) & 255);
  });

  it("gives every palette entry a hex color", () => {
    const palette = cityPaletteFromTokens(resolveTokens(aeroTheme, "night"));
    for (const key of CITY_PALETTE_KEYS) expect(palette[key]).toMatch(/^#[0-9a-f]{6}$/);
  });

  it("keeps the panes and their plates in front of the glass panels", () => {
    for (const w of windowSites(CITY_LAYOUT).filter((site) => site.yaw === 0)) {
      const area = CITY_LAYOUT.areas.find((a) => a.id === w.areaId);
      if (!area) throw new Error(`Missing ${w.areaId}`);
      const [x, z] = [w.x - area.footprint.cx, w.z - area.footprint.cz];
      for (const a of aeroTheme.accents) {
        if (a.tone !== "glass" || a.areas === "all" || !a.areas.includes(area.id)) continue;
        if (Math.abs(a.x - x) >= (a.sx + 0.42) / 2 || Math.abs(a.y - w.y) >= (a.sy + 0.58) / 2)
          continue;
        // The plate behind a pane ends 0.014 m behind the pane's center.
        expect(a.z + a.sz / 2, `${a.id} at ${x.toFixed(2)}, ${w.y}`).toBeLessThan(z + 0.014);
      }
    }
  });

  it("adds glass panels to every building and has a soft history tint", () => {
    for (const area of CITY_LAYOUT.areas) {
      const own = aeroTheme.accents.filter((a) => a.areas === "all" || a.areas.includes(area.id));
      expect(own.length).toBeGreaterThan(0);
    }
    expect(aeroTheme.history.desaturate).toBeGreaterThan(0);
    expect(aeroTheme.history.desaturate).toBeLessThan(0.5);
  });
});
