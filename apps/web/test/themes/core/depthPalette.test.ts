import { describe, expect, it } from "vitest";
import {
  applyHistoryTint,
  cityPaletteFromTokens,
  resolveTokens,
  THEMES,
  validateTheme,
} from "../../../src/themes/core/index.ts";

// M11.30: every theme colors the light behind the city, its shadow and the rim on its far side.

describe("depth palette", () => {
  it("gives every theme a halo, a shade and a rim by day and by night", () => {
    for (const theme of THEMES) {
      expect(validateTheme(theme), theme.id).toEqual([]);
      for (const mode of ["day", "night"] as const) {
        const palette = cityPaletteFromTokens(resolveTokens(theme, mode));
        for (const key of ["halo", "shade", "rim"] as const)
          expect(palette[key], `${theme.id} ${mode} ${key}`).toMatch(/^#[0-9a-f]{6}$/);
      }
    }
  });

  it("tints them with the rest of the city while history is shown", () => {
    for (const theme of THEMES) {
      const palette = cityPaletteFromTokens(resolveTokens(theme, "day"));
      const tinted = applyHistoryTint(palette, "#808080", 1);
      for (const key of ["halo", "shade", "rim"] as const)
        expect(tinted[key], `${theme.id} ${key}`).not.toBe(palette[key]);
    }
  });
});
