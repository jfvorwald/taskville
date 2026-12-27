import { Box3, Vector3 } from "three";
import { describe, expect, it } from "vitest";
import { DEFAULT_CITY_PALETTE } from "../../../src/city/buildings/index.ts";
import { buildingParts } from "../../../src/city/buildings/parts.ts";
import { CITY_LAYOUT } from "../../../src/city/layout/index.ts";
import {
  applyHistoryTint,
  CITY_PALETTE_KEYS,
  cityPaletteFromTokens,
  cityToken,
  parseHex,
  REQUIRED_TOKENS,
  resolveTokens,
  THEMES,
  type ThemeAccent,
  validateAccents,
  validateTheme,
} from "../../../src/themes/core/index.ts";
import { cyberpunkTheme } from "../../../src/themes/cyberpunk/index.ts";
import { otherTheme } from "./fixtures.ts";

describe("theme contract", () => {
  it("accepts the cyberpunk theme", () => {
    expect(validateTheme(cyberpunkTheme)).toEqual([]);
  });

  it("reports a missing token, an unknown night override and a bad color", () => {
    const { "--tv-text": _drop, ...rest } = cyberpunkTheme.tokens;
    const broken = {
      ...cyberpunkTheme,
      tokens: { ...rest, "--tv-scene-bg": "navy" },
      night: { "--tv-unknown": "#fff" },
    } as never;
    const problems = validateTheme(broken).join("\n");
    expect(problems).toContain("--tv-text");
    expect(problems).toContain("--tv-unknown");
    expect(problems).toContain("--tv-scene-bg");
  });

  it("requires every city palette key as a token", () => {
    for (const key of CITY_PALETTE_KEYS) expect(REQUIRED_TOKENS).toContain(cityToken(key));
    expect(cityToken("lampGlow")).toBe("--tv-city-lamp-glow");
  });

  it("builds the 3D palette from the same token values the DOM reads", () => {
    const tokens = resolveTokens(cyberpunkTheme, "day");
    const palette = cityPaletteFromTokens(tokens);
    for (const key of CITY_PALETTE_KEYS) expect(palette[key]).toBe(tokens[cityToken(key)]);
  });

  it("night overrides change the palette and day does not", () => {
    const day = resolveTokens(cyberpunkTheme, "day");
    const night = resolveTokens(cyberpunkTheme, "night");
    expect(night["--tv-scene-bg"]).not.toBe(day["--tv-scene-bg"]);
    expect(night["--tv-neon"]).not.toBe(day["--tv-neon"]);
    expect(Object.keys(night).sort()).toEqual(Object.keys(day).sort());
  });

  it("different themes keep the same token key set", () => {
    expect(Object.keys(otherTheme.tokens).sort()).toEqual(
      Object.keys(cyberpunkTheme.tokens).sort(),
    );
  });

  it("history tint desaturates and tints every palette color, and zero leaves it alone", () => {
    const palette = cityPaletteFromTokens(resolveTokens(cyberpunkTheme, "day"));
    expect(applyHistoryTint(palette, "#00ffff", 0)).toEqual(palette);
    const spread = (hex: string) => {
      const [r, g, b] = parseHex(hex);
      return Math.max(r, g, b) - Math.min(r, g, b);
    };
    const tinted = applyHistoryTint(palette, "#808080", 1);
    for (const key of CITY_PALETTE_KEYS) {
      expect(tinted[key]).not.toBe(palette[key]);
      expect(spread(tinted[key]), key).toBeLessThanOrEqual(spread(palette[key]));
    }
    const half = applyHistoryTint(palette, "#808080", 0.5);
    expect(half.wall).not.toBe(palette.wall);
    expect(half.wall).not.toBe(tinted.wall);
  });

  it("keeps every cyberpunk accent inside the shared footprints and out of navigation clearance", () => {
    expect(validateAccents(CITY_LAYOUT, cyberpunkTheme.accents)).toEqual([]);
  });

  it("leaves the Cyberpunk Dispatch beacon exposed beyond the opaque mast solids", () => {
    const dispatch = CITY_LAYOUT.areas.find(({ id }) => id === "dispatch");
    const beacon = cyberpunkTheme.accents.find(({ id }) => id === "dispatch-beacon");
    if (!dispatch || !beacon) throw new Error("Missing Cyberpunk Dispatch beacon");
    expect(beacon.glow).toBe(true);
    expect(beacon.areas).toContain(dispatch.id);
    const x = dispatch.footprint.cx + beacon.x;
    const z = dispatch.footprint.cz + beacon.z;

    const coveringSolids = buildingParts(dispatch).filter(({ position, size, shape }) => {
      if (Math.abs(beacon.y - position.y) + beacon.sy / 2 > size.y / 2) return false;
      const dx = (Math.abs(x - position.x) + beacon.sx / 2) / (size.x / 2);
      const dz = (Math.abs(z - position.z) + beacon.sz / 2) / (size.z / 2);
      if (shape === "box") return dx <= 1 && dz <= 1;
      // The deepest corner must also fit the drum's radial cross-section, including a small
      // inset for the faceted circumference. The landmark mesh is opaque even in glass tones.
      return shape === "drum" && Math.hypot(dx, dz) < 0.95;
    });
    expect(
      coveringSolids.map(({ tone, shape, position }) => ({ tone, shape, y: position.y })),
    ).toEqual([]);
  });

  it.each(THEMES)("leaves every roof light in view under the $id accents", ({ accents }) => {
    for (const area of CITY_LAYOUT.areas) {
      const { cx, cz } = area.footprint;
      for (const { shape, position, size } of buildingParts(area)) {
        if (shape !== "roof-light") continue;
        const light = new Box3().setFromCenterAndSize(
          new Vector3(position.x - cx, position.y, position.z - cz),
          new Vector3(size.x, size.y, size.z),
        );
        for (const accent of accents.filter(({ areas }) => areas.includes(area.id))) {
          const box = new Box3().setFromCenterAndSize(
            new Vector3(accent.x, accent.y, accent.z),
            new Vector3(accent.sx, accent.sy, accent.sz),
          );
          expect(box.containsBox(light), `${accent.id} hides a light on ${area.name}`).toBe(false);
        }
      }
    }
  });

  it("exposes the Workshop chimney light on both visible faces in Cyberpunk", () => {
    const workshop = CITY_LAYOUT.areas.find(({ id }) => id === "workshop");
    if (!workshop) throw new Error("Missing Workshop");
    const parts = buildingParts(workshop);
    const accent = cyberpunkTheme.accents.find(({ id }) => id === "workshop-chimney-light");
    // Cyberpunk may use the shared luminous collar instead of drawing a separate accent.
    const collar = parts.find(({ position, glow }) => position.y > workshop.height && glow > 0);
    const box = (center: Vector3, size: Vector3) => new Box3().setFromCenterAndSize(center, size);
    const bounds = (part: (typeof parts)[number]) =>
      box(new Vector3().copy(part.position), new Vector3().copy(part.size));
    const light = accent
      ? box(
          new Vector3(workshop.footprint.cx + accent.x, accent.y, workshop.footprint.cz + accent.z),
          new Vector3(accent.sx, accent.sy, accent.sz),
        )
      : collar && bounds(collar);
    if (!light) throw new Error("Missing Workshop chimney light");
    const solids = parts.filter((part) => accent || part !== collar).map(bounds);
    const center = light.getCenter(new Vector3());

    for (const [face, outward, along] of [
      ["east", "x", "z"],
      ["south", "z", "x"],
    ] as const) {
      const inFront = solids.filter(
        (solid) =>
          solid.max[outward] >= light.max[outward] - 1e-6 &&
          solid.min[along] <= center[along] &&
          solid.max[along] >= center[along],
      );
      // Split the face at every covering edge. The collar and cap can hide the light together.
      const edges = inFront
        .flatMap(({ min, max }) => [min.y, max.y])
        .filter((y) => y > light.min.y && y < light.max.y);
      const heights = [light.min.y, ...edges.sort((a, b) => a - b), light.max.y];
      const exposed = heights.some((bottom, index) => {
        const top = heights[index + 1];
        const middle = (bottom + top) / 2;
        return (
          top - bottom > 1e-6 && inFront.every(({ min, max }) => middle < min.y || middle > max.y)
        );
      });
      expect.soft(exposed, `Workshop chimney light has an exposed ${face} face`).toBe(true);
    }
  });

  it("rejects an accent that leaves the footprint or blocks a door", () => {
    const outside = validateAccents(CITY_LAYOUT, [
      {
        id: "far",
        areas: ["dispatch"],
        tone: "neon",
        glow: true,
        x: 9,
        y: 2,
        z: 0,
        sx: 1,
        sy: 1,
        sz: 1,
      },
    ]);
    expect(outside.join("\n")).toContain("footprint");
    const door = validateAccents(CITY_LAYOUT, [
      {
        id: "door",
        areas: "all",
        tone: "neon",
        glow: true,
        x: 0,
        y: 0.7,
        z: 2.3,
        sx: 0.4,
        sy: 1.4,
        sz: 0.1,
      },
    ]);
    expect(door.join("\n")).toContain("door");
    const sky = validateAccents(CITY_LAYOUT, [
      {
        id: "sky",
        areas: ["dispatch"],
        tone: "neon",
        glow: true,
        x: 0,
        y: 40,
        z: 0,
        sx: 1,
        sy: 1,
        sz: 1,
      },
    ]);
    expect(sky.join("\n")).toContain("height");
  });

  it("leaves the quip voice slot empty for M4.06", () => {
    expect(cyberpunkTheme.voice.phrases).toEqual({});
  });

  it("keeps the shared building footprints and heights (themes only add accents)", () => {
    expect(
      CITY_LAYOUT.areas.map((a) => ({
        id: a.id,
        cx: a.footprint.cx,
        cz: a.footprint.cz,
        halfX: a.footprint.halfX,
        halfZ: a.footprint.halfZ,
        height: a.height,
      })),
    ).toEqual([
      { id: "dispatch", cx: -10, cz: -10, halfX: 2.1, halfZ: 2, height: 7.2 },
      { id: "workshop", cx: 0, cz: -10, halfX: 3.2, halfZ: 2.3, height: 3.9 },
      { id: "test_lab", cx: -10, cz: 10, halfX: 2.15, halfZ: 2.05, height: 2.05 },
      { id: "review", cx: 10, cz: -10, halfX: 2.25, halfZ: 2.05, height: 3.7 },
      { id: "security", cx: 10, cz: 10, halfX: 2.55, halfZ: 1.7, height: 2.65 },
      { id: "archives", cx: -10, cz: 0, halfX: 2.8, halfZ: 2.15, height: 4 },
    ]);
    for (const theme of THEMES)
      expect(validateAccents(CITY_LAYOUT, theme.accents), theme.id).toEqual([]);
  });

  it("lists exactly the keys of the default city palette (CITY_PALETTE_KEYS cannot go stale)", () => {
    expect([...CITY_PALETTE_KEYS].sort()).toEqual(Object.keys(DEFAULT_CITY_PALETTE).sort());
  });

  it("reads a day level for windows and doors as a number, and history leaves it alone", () => {
    const tokens = { ...cyberpunkTheme.tokens, "--tv-city-open-day": "0.6" } as const;
    expect(validateTheme({ ...cyberpunkTheme, tokens })).toEqual([]);
    const palette = cityPaletteFromTokens(tokens);
    expect(palette.openDay).toBe(0.6);
    expect(applyHistoryTint(palette, "#4aa8e8", 0.3).openDay).toBe(0.6);
    const { "--tv-city-open-day": _, ...without } = tokens;
    expect(cityPaletteFromTokens(without).openDay).toBeUndefined();
  });

  it("has every theme light its windows and doors by day, dimmer than at night", () => {
    for (const theme of THEMES) {
      const { openDay } = cityPaletteFromTokens(theme.tokens);
      expect(openDay, theme.id).toBeGreaterThan(0);
      expect(openDay, theme.id).toBeLessThan(1);
    }
  });

  it.each(["1.4", "-0.1", "bright", ""])("refuses %j as a day level", (value) => {
    const tokens = { ...cyberpunkTheme.tokens, "--tv-city-open-day": value };
    expect(validateTheme({ ...cyberpunkTheme, tokens }).join("\n")).toContain("--tv-city-open-day");
  });

  it("keeps the color of each light theme's roofs on the tops inside their rims", () => {
    for (const theme of THEMES.filter(({ id }) => id !== "cyberpunk")) {
      const own = cityPaletteFromTokens(theme.tokens);
      expect(own.roofTop, theme.id).toBe(own.accent);
      expect(own.roofPanel, theme.id).toBeUndefined();
    }
  });

  it("gives cyberpunk's roofs a blue of their own, darker on the raised panel", () => {
    for (const mode of ["day", "night"] as const) {
      const own = cityPaletteFromTokens(resolveTokens(cyberpunkTheme, mode));
      const sum = (hex = "#000000") =>
        [1, 3, 5].reduce((total, i) => total + Number.parseInt(hex.slice(i, i + 2), 16), 0);
      expect(sum(own.roofTop), mode).toBeGreaterThan(sum(own.wall));
      expect(sum(own.roofPanel), mode).toBeLessThan(sum(own.roofTop));
      expect(applyHistoryTint(own, "#4aa8e8", 0.3).roofPanel).not.toBe(own.roofPanel);
    }
  });

  it("reports a bad night color and names the token", () => {
    const broken = { ...cyberpunkTheme, night: { "--tv-neon": "cyan" } } as never;
    const problems = validateTheme(broken);
    expect(problems.length).toBeGreaterThan(0);
    expect(problems.join("\n")).toContain("--tv-neon");
  });
});

describe("validateAccents input checks", () => {
  const good: ThemeAccent = {
    id: "ok",
    areas: ["dispatch"],
    tone: "neon",
    glow: true,
    x: 0,
    y: 2,
    z: 0,
    sx: 1,
    sy: 1,
    sz: 1,
  };

  it("accepts the baseline accent used by the cases below", () => {
    expect(validateAccents(CITY_LAYOUT, [good])).toEqual([]);
  });

  it.each([
    ["x is NaN", { x: Number.NaN }],
    ["y is NaN", { y: Number.NaN }],
    ["z is NaN", { z: Number.NaN }],
    ["sx is NaN", { sx: Number.NaN }],
    ["sy is NaN", { sy: Number.NaN }],
    ["sz is NaN", { sz: Number.NaN }],
    ["sx is zero", { sx: 0 }],
    ["sy is zero", { sy: 0 }],
    ["sz is zero", { sz: 0 }],
    ["sx is negative", { sx: -1 }],
    ["sy is negative", { sy: -1 }],
    ["sz is negative", { sz: -1 }],
  ] satisfies Array<[string, Partial<ThemeAccent>]>)(
    "reports a problem when %s",
    (_name, patch) => {
      const problems = validateAccents(CITY_LAYOUT, [{ ...good, id: "bad", ...patch }]);
      expect(problems.length).toBeGreaterThan(0);
      expect(problems.join("\n")).toContain("bad");
    },
  );

  it("reports an unknown area id even when a known one is listed too", () => {
    const problems = validateAccents(CITY_LAYOUT, [
      { ...good, id: "mixed", areas: ["dispatch", "typo" as never] },
    ]);
    expect(problems.length).toBeGreaterThan(0);
    expect(problems.join("\n")).toContain("typo");
  });

  it("reports duplicate accent ids (they collide on the React key)", () => {
    const problems = validateAccents(CITY_LAYOUT, [
      { ...good, id: "twin" },
      { ...good, id: "twin", x: 0.5 },
    ]);
    expect(problems.length).toBeGreaterThan(0);
    expect(problems.join("\n")).toMatch(/duplicate/i);
    expect(problems.join("\n")).toContain("twin");
  });
});
