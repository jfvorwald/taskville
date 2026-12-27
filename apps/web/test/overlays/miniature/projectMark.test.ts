import { describe, expect, it } from "vitest";
import { PROJECT_HUES, presentProjects, projectColor } from "../../../src/city/agents/identity.ts";
import { MARK_SHARE, tinted } from "../../../src/overlays/miniature/faces.tsx";
import type { Card } from "../../../src/overlays/miniature/model.ts";
import { resolveTokens, THEMES } from "../../../src/themes/core/index.ts";

// M11.30: a card's mark and line are the colour of the suit they belong to. All data is synthetic.

const channels = (hex: string) => [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16));

const luminance = (rgb: readonly number[]) => {
  const [r, g, b] = rgb.map((c) => {
    const s = c / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

const contrast = (a: readonly number[], b: readonly number[]) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
};

describe("a card's mark and line", () => {
  it("are mostly the suit's own colour, not the text's half-and-half tint", () => {
    presentProjects(["lantern-shoal"]);
    const style = tinted({ projectId: "lantern-shoal" } as Card) as Record<string, string>;
    expect(MARK_SHARE).toBeGreaterThanOrEqual(0.75);
    expect(style["--tv-project-mark"]).toBe(
      `color-mix(in srgb, ${projectColor("lantern-shoal")} ${MARK_SHARE * 100}%, var(--tv-text))`,
    );
  });

  it("read at 3 to 1 on the surface of every theme, day and night", () => {
    for (const theme of THEMES) {
      for (const time of ["day", "night"] as const) {
        const tokens = resolveTokens(theme, time);
        const surface = channels(tokens["--tv-surface"]);
        const text = channels(tokens["--tv-text"]);
        for (const hue of PROJECT_HUES) {
          const colour = channels(hue).map(
            (c, i) => MARK_SHARE * c + (1 - MARK_SHARE) * (text[i] ?? 0),
          );
          expect(contrast(colour, surface), `${hue} ${theme.id} ${time}`).toBeGreaterThanOrEqual(3);
        }
      }
    }
  });
});
