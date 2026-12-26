import { describe, expect, it } from "vitest";
import {
  mixed,
  projectTint,
  publishProjectNames,
  TINTS,
} from "../../../src/overlays/project-picker/registry.ts";
import { resolveTokens, THEMES } from "../../../src/themes/core/index.ts";

// M11.18: the colour a project's cards, lines and filter carry. All data is synthetic.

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

describe("project tints", () => {
  it("reads at 4.5 to 1 on the surface of every theme, day and night", () => {
    for (const theme of THEMES) {
      for (const time of ["day", "night"] as const) {
        const tokens = resolveTokens(theme, time);
        const surface = channels(tokens["--tv-surface"]);
        for (const tint of TINTS) {
          const colour = mixed(channels(tint), channels(tokens["--tv-text"]));
          expect(contrast(colour, surface), `${tint} ${theme.id} ${time}`).toBeGreaterThanOrEqual(
            4.5,
          );
        }
      }
    }
  });

  it("gives each known project its own tint, the same whatever order it was told in", () => {
    const projects = ["lantern-shoal", "kite-fen", "unsorted"].map((id) => ({ id, name: id }));
    publishProjectNames(projects);
    const told = projects.map(({ id }) => projectTint(id));
    expect(new Set(told).size).toBe(3);
    publishProjectNames([...projects].reverse());
    expect(projects.map(({ id }) => projectTint(id))).toEqual(told);
  });

  it("still gives a project nobody has named a tint", () => {
    publishProjectNames([]);
    expect(projectTint("elsewhere")).toBe(projectTint("elsewhere"));
    expect(projectTint("elsewhere")).toContain("color-mix");
  });
});
