import type { AreaId, CityLayout, WorkAreaLayout } from "../layout/index.ts";

/** Which shared material a part uses; the palette maps tones to colors. */
export type Tone = "wall" | "roof" | "accent" | "dark" | "glass" | "door";
export type PartRole = "body" | "roof" | "door" | "feature" | "trim";
export type PartShape =
  | "box"
  | "door-frame"
  | "door-plinth"
  // Pale stone that edges a roof or a canopy, and the darker floor inside a roof's rim.
  | "coping"
  | "floor"
  | "panel"
  // A strip of light on a building: a lamp of the city, not a door or a window.
  | "eave-light"
  | "sawtooth"
  | "skylight-cap"
  | "roof-light"
  | "dome"
  | "drum"
  | "dish";

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

/** World-space envelope of a solid part, also used by hover and sign placement. */
export interface BuildingPart {
  role: PartRole;
  tone: Tone;
  position: Vec3;
  size: Vec3;
  shape: PartShape;
  glow: number;
}

export const ROOF_THICKNESS = 0.25;
const SECURITY_CANOPY = { drop: 0.74, thickness: 0.28, depthInset: 0.55 };
const DOOR = { w: 0.9, h: 1.4, d: 0.1 };
const FRONT_OFFSET = 0.025;

function doorOffset(id: AreaId): number {
  if (id === "workshop") return 1.1;
  if (id === "review") return 1.55;
  if (id === "test_lab") return -0.65;
  return 0;
}

/** The facade threshold, aligned with the south-facing door and its pool of light. */
export function doorThreshold(area: WorkAreaLayout): { x: number; z: number } {
  const { cx, cz, halfZ } = area.footprint;
  return { x: cx + doorOffset(area.id), z: cz + halfZ };
}

/** Top of the front roof edge for trim, with depth relative to the footprint center. */
export function frontRoofEdge(area: WorkAreaLayout): { y: number; z: number } {
  const { height, footprint } = area;
  if (area.id === "security") {
    return {
      y: height - SECURITY_CANOPY.drop + SECURITY_CANOPY.thickness / 2,
      z: footprint.halfZ - SECURITY_CANOPY.depthInset / 2,
    };
  }
  return { y: height + ROOF_THICKNESS, z: footprint.halfZ };
}

type Part = (
  role: PartRole,
  tone: Tone,
  x: number,
  y: number,
  z: number,
  sx: number,
  sy: number,
  sz: number,
  shape?: PartShape,
  glow?: number,
) => BuildingPart;

/** One palette and one set of world-space envelopes for the six procedural landmarks. */
export function buildingParts(area: WorkAreaLayout): BuildingPart[] {
  const { cx, cz, halfX, halfZ } = area.footprint;
  const h = area.height;
  const w = halfX * 2;
  const d = halfZ * 2;
  const part: Part = (role, tone, x, y, z, sx, sy, sz, shape = "box", glow = 0) => ({
    role,
    tone,
    position: { x: cx + x, y, z: cz + z },
    size: { x: sx, y: sy, z: sz },
    shape,
    glow,
  });
  if (area.id === "security") return securityGate(w, h, d, part);

  const doorX = doorOffset(area.id);
  const top = h + ROOF_THICKNESS;
  const inset = wallInset(area.id);
  return [
    // The raised plinth: a pale step that stands out past the walls all round.
    part("trim", "accent", 0, 0.075, 0, w, 0.15, d, "door-plinth"),
    part("trim", "dark", 0, 0.18, 0, w - inset, 0.06, d - 0.14),
    part("body", "wall", 0, (h + 0.21) / 2, 0, w - inset, h - 0.21, d - 0.14),
    part("roof", "roof", 0, h + ROOF_THICKNESS / 2, 0, w, ROOF_THICKNESS, d),
    // The wall is inset so the sill, frame and glass can stay within the plinth.
    part("trim", "dark", doorX, 0.85, halfZ - 0.055, 1.12, 1.7, 0.12, "door-frame"),
    part(
      "door",
      "door",
      doorX,
      DOOR.h / 2,
      halfZ - DOOR.d / 2 + FRONT_OFFSET,
      DOOR.w,
      DOOR.h,
      DOOR.d,
    ),
    part("trim", "glass", doorX, 0.74, halfZ + 0.032, 0.07, 1.18, 0.012, "box", 1.35),
    part("trim", "glass", doorX, 1.535, halfZ + 0.033, 0.88, 0.036, 0.013, "box", 0.88),
    // The canopy over the door, and the strip of light under its front.
    part("trim", "accent", doorX, 1.68, halfZ - 0.047, 1.38, 0.18, 0.19, "coping"),
    part("trim", "glass", doorX, 1.565, halfZ + 0.029, 1.24, 0.05, 0.03, "box", 1.5),
    ...features(area.id, w, h, d, top, part),
    ...areaWindows(area).map(({ x, y, z, yaw }) => {
      const east = yaw !== 0;
      return part(
        "trim",
        "dark",
        x - cx - (east ? 0.026 : 0),
        y,
        z - cz - (east ? 0 : 0.016),
        east ? 0.08 : 0.42,
        0.58,
        east ? 0.42 : 0.06,
      );
    }),
  ];
}

function features(
  id: AreaId,
  w: number,
  h: number,
  d: number,
  top: number,
  part: Part,
): BuildingPart[] {
  switch (id) {
    case "dispatch":
      return [
        ...roofRim(w, d, top, part),
        part("trim", "dark", -w / 2 + 0.38, h / 2, d / 2 - 0.05, 0.33, h - 0.58, 0.08),
        part(
          "trim",
          "glass",
          -w / 2 + 0.38,
          h / 2,
          d / 2 + 0.012,
          0.17,
          h - 0.8,
          0.02,
          "eave-light",
          0.83,
        ),
        part("feature", "dark", 0, top + 0.115, 0, 2.65, 0.23, 2.6),
        part("feature", "glass", 0, top + 0.32, 0, 1.86, 0.18, 1.86, "roof-light", 0.52),
        part("feature", "roof", 0, top + 0.5, 0, 1.39, 0.19, 1.39),
        part("feature", "accent", 0, top + 1.25, 0, 0.09, 1.45, 0.09, "drum"),
        part("feature", "glass", 0, top + 2, 0, 0.25, 0.23, 0.24, "drum", 1.3),
      ];
    case "workshop":
      return [
        ...[-1, 0, 1].flatMap((bay) => {
          const x = (bay * w) / 3;
          return [
            part("feature", "roof", x, top + 0.42, 0, w / 3 - 0.09, 0.7, d - 0.48, "sawtooth"),
            part(
              "feature",
              "dark",
              x,
              top + 0.455,
              0,
              w / 3 - 0.012,
              0.84,
              d - 0.26,
              "skylight-cap",
            ),
          ];
        }),
        // The collar spans the gap between the stack and the cap's underside.
        part("feature", "dark", -2.3, top + 1.105, -1.4, 0.65, 2.21, 0.66),
        part("feature", "glass", -2.3, top + 2.29, -1.4, 0.75, 0.16, 0.75, "roof-light", 0.95),
        part("feature", "roof", -2.3, top + 2.47, -1.4, 0.83, 0.2, 0.83),
        ...[-1, 0, 1].flatMap((bay) =>
          [-1.5, -0.75, 0, 0.75, 1.5].map((z) =>
            part(
              "trim",
              "dark",
              (bay * w) / 3 + (w / 3 - 0.09) / 2,
              top + 0.41,
              z,
              0.045,
              0.62,
              0.1,
            ),
          ),
        ),
        ...[-1.8, -0.3].flatMap((x) => [
          part("trim", "dark", x, 0.97, d / 2 - 0.045, 1.26, 1.83, 0.14),
          part("trim", "glass", x, 1.75, d / 2 + 0.028, 1.08, 0.038, 0.024, "box", 0.57),
          ...[0.4, 0.7, 1, 1.3, 1.6].map((y) =>
            part("trim", y === 1.3 ? "glass" : "roof", x, y, d / 2 + 0.027, 1.11, 0.05, 0.015),
          ),
        ]),
      ];
    case "test_lab":
      return [
        ...roofRim(w, d, top, part),
        part("feature", "dark", 0.44, top + 0.11, 0.4, 3.23, 0.22, 3.23, "drum"),
        // The bright ring at the dome's foot.
        part("feature", "glass", 0.44, top + 0.25, 0.4, 3.14, 0.14, 3.14, "drum", 1.35),
        part("feature", "glass", 0.44, top + 0.915, 0.4, 2.96, 1.25, 2.96, "dome"),
        part("feature", "glass", 0.44, top + 1.56, 0.4, 0.28, 0.13, 0.28, "drum", 1.1),
      ];
    case "review":
      return [
        // The dish stands on a darker deck.
        ...roofRim(w, d, top, part, "panel"),
        part("trim", "dark", 0, h - 0.63, 0, w - 0.14, 0.88, d - 0.09),
        part("feature", "dark", -0.22, top + 0.21, -0.36, 0.44, 0.45, 0.45),
        part("feature", "glass", -0.12, top + 1.02, -0.14, 2.85, 1.48, 2.65, "dish"),
        part("feature", "accent", -0.015, top + 1.12, 0.16, 0.11, 0.61, 0.12, "drum"),
        part("feature", "glass", 0.015, top + 1.43, 0.18, 0.25, 0.19, 0.25, "drum", 0.82),
      ];
    case "archives":
      return [
        ...[1.35, 2.58].map((y) => part("trim", "accent", 0, y, 0, w, 0.12, d)),
        ...[-2.32, -0.98, 0.98, 2.32].map((x) =>
          part("trim", "roof", x, h / 2, d / 2 - 0.045, 0.21, h - 0.34, 0.15),
        ),
        ...roofRim(w, d, top, part),
        part("feature", "dark", 0, top + 0.14, 0, w - 2.3, 0.2, d - 2.2, "panel"),
      ];
    case "security":
      return [];
  }
}

/** A roof's parapet, set in from the edge where a theme lays its neon or brass. */
const RIM = { inset: 0.13, width: 0.14, height: 0.12 };

/** A rim round a flat roof, and a darker floor inside it. */
function roofRim(
  w: number,
  d: number,
  top: number,
  part: Part,
  deck: "floor" | "panel" = "floor",
): BuildingPart[] {
  const { inset, width, height } = RIM;
  const outerW = w - inset * 2;
  const outerD = d - inset * 2;
  const innerW = outerW - width * 2;
  const innerD = outerD - width * 2;
  const y = top + height / 2;
  return [
    part("feature", "dark", 0, top + 0.02, 0, innerW, 0.04, innerD, deck),
    ...[-1, 1].flatMap((side) => [
      part("feature", "roof", 0, y, (side * (outerD - width)) / 2, outerW, height, width, "coping"),
      part("feature", "roof", (side * (outerW - width)) / 2, y, 0, width, height, innerD, "coping"),
    ]),
  ];
}

/** A dark lid on a flat top, so that it does not catch the light as grey. */
function lid(x: number, top: number, z: number, w: number, d: number, part: Part): BuildingPart {
  return part("feature", "dark", x, top + 0.015, z, w, 0.03, d, "floor");
}

function securityGate(w: number, h: number, d: number, part: Part): BuildingPart[] {
  const { drop, thickness, depthInset } = SECURITY_CANOPY;
  return [
    part("body", "dark", 0, 0.105, 0, w, 0.21, d),
    // One roof spans the passage; taller caps pick out the two side towers.
    part("roof", "roof", 0, h - drop, 0, w - 0.16, thickness, d - depthInset),
    lid(0, h - drop + thickness / 2, -0.1, w - 0.4, d - depthInset - 0.4, part),
    part("trim", "glass", 0, h - 0.82, d / 2 - 0.26, 1.48, 0.04, 0.047, "box", 0.64),
    part("door", "door", 0, 0.72, d / 2 - 0.02, DOOR.w, 0.19, 0.06),
    part("trim", "glass", 0, 1.38, d / 2 + 0.02, 0.32, 0.13, 0.045, "box", 0.8),
    ...[-1.55, 1.55].flatMap((x) => [
      part("trim", "wall", x, h / 2, 0, 1.57, h, d - 0.18),
      part("feature", "roof", x, h + 0.12, 0, 1.95, 0.24, d),
      lid(x, h + 0.24, 0, 1.67, d - 0.28, part),
      part("trim", "dark", x, h * 0.44, d / 2 - 0.095, 0.61, h * 0.53, 0.065),
      part("trim", "glass", x, h - 0.22, d / 2 - 0.071, 1.44, 0.075, 0.065, "eave-light", 0.7),
      part("trim", "glass", x + 0.77, h - 0.22, 0, 0.1, 0.075, d - 0.32, "eave-light", 0.7),
    ]),
    ...[-0.45, 0, 0.45].map((x) => part("trim", "dark", x, 0.96, -0.08, 0.12, 1.51, 0.12)),
  ];
}

/** One window instance: center on the wall, yaw 0 on a south wall, a quarter turn on an east wall. */
export interface WindowSite {
  areaId: AreaId;
  x: number;
  y: number;
  z: number;
  yaw: number;
  color: string;
  /** Lit by day already. The other panes with a light in them come on at dusk. */
  byDay: boolean;
}

const WINDOW_SPACING = 0.94;
const WINDOW_MARGIN = 0.76;
const ROW_START = 1.58;
const ROW_STEP = 1.19;
const ROW_TOP_CLEARANCE = 0.39;
/** A window with nobody's light on. */
export const DARK_PANE = "#2c3f5e";
const LIT_PANES = ["#ffe4af", "#43c9fa", "#d5f6ff"];
const PANE_COLORS = [...LIT_PANES, "#214665", DARK_PANE];

/** How much narrower the wall is than the footprint, both sides together. */
function wallInset(id: AreaId): number {
  return id === "workshop" ? 0.36 : 0.22;
}

function wallSites(
  areaId: AreaId,
  wallWidth: number,
  height: number,
  place: (along: number, y: number) => Omit<WindowSite, "areaId" | "color" | "byDay">,
  skip: (along: number) => boolean,
): Array<Omit<WindowSite, "byDay">> {
  const columns = Math.floor((wallWidth - WINDOW_MARGIN * 2) / WINDOW_SPACING) + 1;
  const sites: Array<Omit<WindowSite, "byDay">> = [];
  for (let y = ROW_START; y <= height - ROW_TOP_CLEARANCE; y += ROW_STEP) {
    for (let c = 0; c < columns; c++) {
      const along = (c - (columns - 1) / 2) * WINDOW_SPACING;
      const row = Math.round((y - ROW_START) / ROW_STEP);
      if (skip(along) || (c + row * 2) % 4 === 3) continue;
      const site = place(along, y);
      const color = PANE_COLORS[(c * 3 + row * 2 + Number(site.yaw !== 0)) % PANE_COLORS.length];
      sites.push({ ...site, areaId, color });
    }
  }
  return sites;
}

function areaWindows(area: WorkAreaLayout): WindowSite[] {
  if (area.id === "security") return [];
  const { cx, cz, halfX, halfZ } = area.footprint;
  let lit = 0;
  return [
    ...wallSites(
      area.id,
      halfX * 2,
      area.height,
      (along, y) => ({ x: cx + along, y, z: cz + halfZ - 0.042, yaw: 0 }),
      (along) => area.id === "workshop" || Math.abs(along - doorOffset(area.id)) < DOOR.w,
    ),
    ...wallSites(
      area.id,
      halfZ * 2,
      area.height,
      (along, y) => ({
        x: cx + halfX - wallInset(area.id) / 2 + 0.055,
        y,
        z: cz + along,
        yaw: Math.PI / 2,
      }),
      () => false,
    ),
    // Every other one of a building's lit panes is on by day.
  ].map((site) => ({ ...site, byDay: LIT_PANES.includes(site.color) && lit++ % 2 === 0 }));
}

/** Keep the instanced panes in layout order so building fade can restore their transforms. */
export function windowSites(layout: CityLayout): WindowSite[] {
  return layout.areas.flatMap(areaWindows);
}
