import { describe, expect, it } from "vitest";
import { assignColours, PROJECT_HUES } from "../../../src/city/agents/identity.ts";

// M11.30: a project's colour is its people's suit, so two projects have to look clearly apart, to
// eyes with red-green and blue-yellow colour blindness too. Calculated on the colours themselves:
// Machado's matrices for full protanopia, deuteranopia and tritanopia, and CIEDE2000.

const SIGHT: Record<string, readonly (readonly number[])[] | null> = {
  normal: null,
  protan: [
    [0.152286, 1.052583, -0.204868],
    [0.114503, 0.786281, 0.099216],
    [-0.003882, -0.048116, 1.051998],
  ],
  deutan: [
    [0.367322, 0.860646, -0.227968],
    [0.280085, 0.672501, 0.047413],
    [-0.01182, 0.04294, 0.968881],
  ],
  tritan: [
    [1.255528, -0.076749, -0.178779],
    [-0.078411, 0.930809, 0.147602],
    [0.004733, 0.691367, 0.3039],
  ],
};

const linear = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);

function lab(hex: string, matrix: (typeof SIGHT)[string]): [number, number, number] {
  let rgb = [1, 3, 5].map((i) => linear(Number.parseInt(hex.slice(i, i + 2), 16) / 255));
  if (matrix) {
    const seen = rgb;
    rgb = matrix.map((row) =>
      Math.min(
        1,
        Math.max(
          0,
          row.reduce((sum, m, j) => sum + m * (seen[j] as number), 0),
        ),
      ),
    );
  }
  const [r, g, b] = rgb as [number, number, number];
  const f = (t: number) => (t > 216 / 24389 ? Math.cbrt(t) : ((24389 / 27) * t + 16) / 116);
  const x = f((0.4124564 * r + 0.3575761 * g + 0.1804375 * b) / 0.95047);
  const y = f(0.2126729 * r + 0.7151522 * g + 0.072175 * b);
  const z = f((0.0193339 * r + 0.119192 * g + 0.9503041 * b) / 1.08883);
  return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
}

const degrees = (radians: number) => ((radians * 180) / Math.PI + 360) % 360;
const cos = (d: number) => Math.cos((d * Math.PI) / 180);
const sin = (d: number) => Math.sin((d * Math.PI) / 180);

function deltaE(one: [number, number, number], two: [number, number, number]): number {
  const [l1, a1, b1] = one;
  const [l2, a2, b2] = two;
  const chroma = (Math.hypot(a1, b1) + Math.hypot(a2, b2)) / 2;
  const g = 0.5 * (1 - Math.sqrt(chroma ** 7 / (chroma ** 7 + 25 ** 7)));
  const c1 = Math.hypot(a1 * (1 + g), b1);
  const c2 = Math.hypot(a2 * (1 + g), b2);
  const h1 = degrees(Math.atan2(b1, a1 * (1 + g)));
  const h2 = degrees(Math.atan2(b2, a2 * (1 + g)));
  const turn = c1 * c2 === 0 ? 0 : ((h2 - h1 + 540) % 360) - 180;
  const dH = 2 * Math.sqrt(c1 * c2) * sin(turn / 2);
  const l = (l1 + l2) / 2;
  const c = (c1 + c2) / 2;
  let h = h1 + h2;
  if (c1 * c2 !== 0) h = Math.abs(h1 - h2) <= 180 ? h / 2 : (h < 360 ? h + 360 : h - 360) / 2;
  const t =
    1 - 0.17 * cos(h - 30) + 0.24 * cos(2 * h) + 0.32 * cos(3 * h + 6) - 0.2 * cos(4 * h - 63);
  const rt =
    -sin(60 * Math.exp(-(((h - 275) / 25) ** 2))) * 2 * Math.sqrt(c ** 7 / (c ** 7 + 25 ** 7));
  const dl = (l2 - l1) / (1 + (0.015 * (l - 50) ** 2) / Math.sqrt(20 + (l - 50) ** 2));
  const dc = (c2 - c1) / (1 + 0.045 * c);
  const dh = dH / (1 + 0.015 * c * t);
  return Math.sqrt(dl ** 2 + dc ** 2 + dh ** 2 + rt * dc * dh);
}

/** The closest pair among the first `count` hues, as the worst of the four ways of seeing. */
function closest(count: number): number {
  let least = Number.POSITIVE_INFINITY;
  const hues = PROJECT_HUES.slice(0, count);
  for (const matrix of Object.values(SIGHT))
    for (const [i, one] of hues.entries())
      for (const two of hues.slice(i + 1))
        least = Math.min(least, deltaE(lab(one, matrix), lab(two, matrix)));
  return least;
}

describe("the project colours", () => {
  it("gives the first project teal, the second violet, and the rest in order", () => {
    const held = assignColours(new Map(), [], ["kite", "lantern"]);
    expect([held.get("kite"), held.get("lantern")]).toEqual([0, 1]);
    const more = assignColours(held, ["kite", "lantern"], ["aaa", "kite", "lantern"]);
    expect(more.get("aaa")).toBe(2);
    // Teal and violet, as approved: the hue in degrees.
    const hue = (hex: string) => {
      const [r, g, b] = [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16)) as [
        number,
        number,
        number,
      ];
      return degrees(Math.atan2(Math.sqrt(3) * (g - b), 2 * r - g - b));
    };
    expect(hue(PROJECT_HUES[0])).toBeGreaterThan(150);
    expect(hue(PROJECT_HUES[0])).toBeLessThan(180);
    expect(hue(PROJECT_HUES[1])).toBeGreaterThan(245);
    expect(hue(PROJECT_HUES[1])).toBeLessThan(270);
  });

  // ARCHITECTURE 2.2: red and amber belong to "trouble" and "needs you".
  it("has no hue that could be taken for a request or for trouble", () => {
    for (const hex of PROJECT_HUES) {
      const [r, g, b] = [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16)) as [
        number,
        number,
        number,
      ];
      const hue = degrees(Math.atan2(Math.sqrt(3) * (g - b), 2 * r - g - b));
      expect(hue > 55 && hue < 340, `${hex} at ${hue}`).toBe(true);
    }
  });

  it.each([
    [2, 30],
    [3, 22],
    [5, 15],
  ])("keeps %i projects at least %i apart, colour blind or not", (count, least) => {
    expect(closest(count)).toBeGreaterThanOrEqual(least);
  });
});
