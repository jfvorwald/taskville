import { Box3, Vector3 } from "three";
import { describe, expect, it } from "vitest";
import {
  type BuildingPart,
  buildingParts,
  windowSites,
} from "../../../src/city/buildings/parts.ts";
import {
  CITY_CAMERA,
  CITY_LAYOUT,
  type Footprint,
  fitZoom,
  projectToScreen,
} from "../../../src/city/layout/index.ts";
import { aeroTheme } from "../../../src/themes/aero/index.ts";
import { steampunkTheme } from "../../../src/themes/steampunk/index.ts";

const ordinaryAreas = CITY_LAYOUT.areas.filter(({ id }) => id !== "security");
const cameraFacingSides = [
  ["east", "x", "z"],
  ["south", "z", "x"],
] as const;

function envelope({ position, size }: BuildingPart): Box3 {
  return new Box3().setFromCenterAndSize(
    new Vector3(position.x, position.y, position.z),
    new Vector3(size.x, size.y, size.z),
  );
}

function coversFootprint(box: Box3, { cx, cz, halfX, halfZ }: Footprint) {
  expect(box.min.x).toBeCloseTo(cx - halfX, 6);
  expect(box.max.x).toBeCloseTo(cx + halfX, 6);
  expect(box.min.z).toBeCloseTo(cz - halfZ, 6);
  expect(box.max.z).toBeCloseTo(cz + halfZ, 6);
}

describe("procedural building parts", () => {
  it("builds a body and a roof for every work area", () => {
    for (const area of CITY_LAYOUT.areas) {
      const parts = buildingParts(area);
      expect(parts.filter((p) => p.role === "body").length, area.id).toBe(1);
      expect(parts.filter((p) => p.role === "roof").length, area.id).toBe(1);
    }
  });

  it.each(ordinaryAreas)("insets $name walls between its full plinth and roof", (area) => {
    const parts = buildingParts(area);
    const wall = parts.find(({ role }) => role === "body");
    const roof = parts.find(({ role }) => role === "roof");
    const plinth = parts.find(
      (part) => part.role === "trim" && Math.abs(envelope(part).min.y) < 1e-6,
    );
    if (!wall || !roof || !plinth) throw new Error(`Missing wall, plinth or roof for ${area.name}`);
    const base = envelope(plinth);
    const body = envelope(wall);
    const cap = envelope(roof);
    coversFootprint(base, area.footprint);
    coversFootprint(cap, area.footprint);
    expect(body.min.x).toBeGreaterThan(base.min.x);
    expect(body.max.x).toBeLessThan(base.max.x);
    expect(body.min.z).toBeGreaterThan(base.min.z);
    expect(body.max.z).toBeLessThan(base.max.z);
    expect(body.min.y).toBeGreaterThanOrEqual(base.max.y);
    expect(body.max.y).toBeCloseTo(area.height, 6);
    expect(cap.min.y).toBeCloseTo(body.max.y, 6);
    expect(cap.max.y).toBeGreaterThan(area.height);
  });

  it("raises a contrasting overhang above each Workshop sawtooth bay", () => {
    const area = CITY_LAYOUT.areas.find(({ id }) => id === "workshop");
    if (!area) throw new Error("Missing Workshop");
    const parts = buildingParts(area);
    const bays = parts.filter(({ shape }) => shape === "sawtooth");
    expect(bays.length).toBeGreaterThan(0);
    for (const [index, bay] of bays.entries()) {
      const tooth = envelope(bay);
      const hasOverhang = parts.some((part) => {
        const cap = envelope(part);
        return (
          (part.tone !== bay.tone || part.glow > bay.glow) &&
          part.size.y < Math.min(part.size.x, part.size.z) &&
          part.position.x > tooth.min.x &&
          part.position.x < tooth.max.x &&
          cap.min.z < bay.position.z &&
          cap.max.z > tooth.max.z + 1e-6 &&
          cap.min.y <= tooth.max.y + 1e-6 &&
          cap.max.y > tooth.max.y + 1e-6
        );
      });
      expect.soft(hasOverhang, `Workshop bay ${index + 1}`).toBe(true);
    }
  });

  it.each(["dispatch", "review"] as const)("layers contrasting bands at the %s roof rim", (id) => {
    const area = CITY_LAYOUT.areas.find((area) => area.id === id);
    if (!area) throw new Error(`Missing ${id}`);
    const parts = buildingParts(area);
    const roof = parts.find(({ role }) => role === "roof");
    if (!roof) throw new Error(`Missing ${area.name} roof`);
    const slab = envelope(roof);
    for (const [face, outward, along] of cameraFacingSides) {
      const hasBand = parts.some((part) => {
        const band = envelope(part);
        // An inset layer at the top or a strip along the vertical rim can show the contrast.
        const raised =
          band.max.y > slab.max.y + 1e-6 &&
          band.max[outward] > roof.position[outward] + roof.size[outward] / 4;
        const atEdge = band.max[outward] >= slab.max[outward] - 1e-6;
        return (
          (part.tone !== roof.tone || part.glow > roof.glow) &&
          part.size.y < roof.size.y &&
          band.min.y <= slab.max.y + 1e-6 &&
          band.max.y >= slab.min.y - 1e-6 &&
          band.min[along] < roof.position[along] &&
          band.max[along] > roof.position[along] &&
          (raised || atEdge)
        );
      });
      expect.soft(hasBand, `${area.name} ${face} roof rim`).toBe(true);
    }
  });

  it("gives the Dispatch roof light a legible width at the default desktop fit", () => {
    const dispatch = CITY_LAYOUT.areas.find(({ id }) => id === "dispatch");
    if (!dispatch) throw new Error("Missing Dispatch");
    const parts = buildingParts(dispatch);
    const roof = parts.find(({ role }) => role === "roof");
    if (!roof) throw new Error("Missing Dispatch roof");
    const viewport = { width: 1440, height: 900 };
    const zoom = fitZoom(viewport, CITY_CAMERA, CITY_LAYOUT);
    const project = (point: BuildingPart["position"]) =>
      projectToScreen(point, zoom, viewport, CITY_CAMERA);

    for (const [face, outward, along] of cameraFacingSides) {
      const widths = parts
        .filter(
          (part) =>
            part.glow > 0 &&
            envelope(part).min.y >= envelope(roof).min.y &&
            part.size[along] >= roof.size[along] / 4,
        )
        .map(({ position, size }) => {
          const faceCenter = { ...position, [outward]: position[outward] + size[outward] / 2 };
          const start = project(faceCenter);
          const end = project({ ...faceCenter, [along]: position[along] + size[along] / 2 });
          const upper = project({ ...faceCenter, y: position.y + size.y });
          // Measure across the diagonal stripe, perpendicular to its edge in screen space.
          return (
            (Math.abs(end.x - start.x) * Math.abs(upper.y - start.y)) /
            Math.hypot(end.x - start.x, end.y - start.y)
          );
        });
      const width = Math.max(0, ...widths);
      expect
        .soft(width, `Dispatch ${face} roof light (${width.toFixed(2)} CSS px)`)
        .toBeGreaterThanOrEqual(2.5);
    }
  });

  it("gives the Dispatch wall light a legible width at the default desktop fit", () => {
    const dispatch = CITY_LAYOUT.areas.find(({ id }) => id === "dispatch");
    if (!dispatch) throw new Error("Missing Dispatch");
    const parts = buildingParts(dispatch);
    const body = parts.find(({ role }) => role === "body");
    if (!body) throw new Error("Missing Dispatch wall");
    const light = parts.find(
      ({ role, tone, size }) =>
        role === "trim" && tone === "glass" && size.y > body.size.y / 2 && size.y > size.x,
    );
    if (!light) throw new Error("Missing Dispatch vertical wall light");
    const strip = envelope(light);
    const wall = envelope(body);
    const surround = parts
      .filter(({ role, tone }) => role === "trim" && tone === "dark")
      .map(envelope)
      .find(
        (rail) =>
          rail.min.x < strip.min.x &&
          strip.max.x < rail.max.x &&
          rail.min.y < strip.min.y &&
          strip.max.y < rail.max.y &&
          rail.max.z > wall.max.z &&
          rail.intersectsBox(wall),
      );
    if (!surround) throw new Error("Missing Dispatch wall light's dark surround");
    expect(light.glow).toBeGreaterThan(0);
    expect(strip.max.z, "Dispatch wall light in front of its surround").toBeGreaterThan(
      surround.max.z,
    );

    const viewport = { width: 1440, height: 900 };
    const zoom = fitZoom(viewport, CITY_CAMERA, CITY_LAYOUT);
    // Measure the south face between its vertical edges at the default camera fit.
    const screenX = (x: number, z: number) =>
      projectToScreen({ x, y: light.position.y, z }, zoom, viewport, CITY_CAMERA).x;
    const left = screenX(strip.min.x, strip.max.z);
    const right = screenX(strip.max.x, strip.max.z);
    expect(left).toBeGreaterThan(screenX(surround.min.x, surround.max.z));
    expect(right).toBeLessThan(screenX(surround.max.x, surround.max.z));
    expect(right - left, "Dispatch south wall light width in CSS px").toBeGreaterThanOrEqual(2.5);
  });

  it.each(ordinaryAreas)("puts a lit canopy over the $name door", (area) => {
    const parts = buildingParts(area);
    const door = envelope(parts.find(({ role }) => role === "door") as BuildingPart);
    const wall = envelope(parts.find(({ role }) => role === "body") as BuildingPart);
    const above = parts
      .filter(({ role, glow }) => role === "trim" && glow === 0)
      .map(envelope)
      .find(
        (box) =>
          box.min.y >= door.max.y &&
          box.min.y < door.max.y + 0.35 &&
          box.min.x < door.min.x &&
          box.max.x > door.max.x &&
          box.max.z >= wall.max.z + 0.1,
      );
    expect(above, "canopy").toBeDefined();
    const strip = parts
      .filter(({ tone, glow }) => tone === "glass" && glow >= 1)
      .map(envelope)
      .find(
        (box) =>
          box.max.y <= (above as Box3).min.y + 1e-6 &&
          box.min.y >= door.max.y &&
          box.max.x - box.min.x >= door.max.x - door.min.x &&
          box.max.z > wall.max.z,
      );
    expect(strip, "light strip").toBeDefined();
  });

  it.each(["dispatch", "review", "test_lab", "archives"] as const)(
    "rims the flat %s roof round a darker inside, clear of the front edge's trim",
    (id) => {
      const area = CITY_LAYOUT.areas.find((area) => area.id === id);
      if (!area) throw new Error(`Missing ${id}`);
      const { cx, cz, halfX, halfZ } = area.footprint;
      const top = area.height + 0.25;
      const parts = buildingParts(area);
      const onRoof = parts.filter(
        (part) => part.role === "feature" && Math.abs(envelope(part).min.y - top) < 1e-6,
      );
      const floor = onRoof.find(
        (part) => part.tone === "dark" && part.size.y < 0.05 && part.size.x > halfX,
      );
      if (!floor) throw new Error("no darker inside");
      const rim = onRoof.filter((part) => part.tone === "roof" && part.size.y >= 0.1);
      expect(rim).toHaveLength(4);
      const outer = rim.reduce((box, part) => box.union(envelope(part)), new Box3().makeEmpty());
      // A theme's neon or brass lies along the outermost 12 cm of the roof.
      expect(outer.max.z).toBeLessThanOrEqual(cz + halfZ - 0.12);
      expect(outer.min.x).toBeLessThan(cx - halfX + 0.25);
      expect(outer.max.x).toBeGreaterThan(cx + halfX - 0.25);
      expect(envelope(floor).max.y).toBeLessThan(outer.max.y);
    },
  );

  it("darkens the tops of Security's caps and canopy and of Workshop's skylights", () => {
    const of = (id: string) => {
      const area = CITY_LAYOUT.areas.find((area) => area.id === id);
      if (!area) throw new Error(`Missing ${id}`);
      return buildingParts(area);
    };
    const security = of("security");
    const lids = security.filter(
      ({ role, tone, size }) => role === "feature" && tone === "dark" && size.y < 0.05,
    );
    const covered = security.filter(
      ({ role, tone }) => role === "roof" || (role === "feature" && tone === "roof"),
    );
    expect(covered).toHaveLength(3);
    for (const part of covered) {
      const over = lids.some(
        (lid) =>
          Math.abs(envelope(lid).min.y - envelope(part).max.y) < 1e-6 &&
          Math.abs(lid.position.x - part.position.x) < 1e-6 &&
          lid.size.x > part.size.x / 2,
      );
      expect(over, `lid at x=${part.position.x}`).toBe(true);
    }
    const skylights = of("workshop").filter(({ shape }) => shape === "skylight-cap");
    expect(skylights.map(({ tone }) => tone)).toEqual(["dark", "dark", "dark"]);
  });

  it("builds Security as two pillars and caps on a full base, with a roof spanning the gateway", () => {
    const area = CITY_LAYOUT.areas.find(({ id }) => id === "security");
    if (!area) throw new Error("Missing Security");
    const parts = buildingParts(area);
    const base = parts.find(({ role }) => role === "body");
    const roof = parts.find(({ role }) => role === "roof");
    const gate = parts.find(({ role }) => role === "door");
    if (!base || !roof || !gate) throw new Error("Missing Security base, gate or roof");
    const foundation = envelope(base);
    const canopy = envelope(roof);
    const passage = envelope(gate);
    coversFootprint(foundation, area.footprint);
    expect(foundation.min.y).toBeCloseTo(0, 6);
    expect(passage.min.y).toBeGreaterThan(foundation.max.y);
    expect(canopy.min.y).toBeGreaterThan(passage.max.y);
    expect(canopy.max.y).toBeLessThan(area.height);

    const pillars = parts
      .filter(({ role, tone }) => role === "trim" && tone === "wall")
      .map(envelope)
      .sort((a, b) => a.min.x - b.min.x);
    const caps = parts
      .filter(({ role, tone }) => role === "feature" && tone === "roof")
      .map(envelope)
      .sort((a, b) => a.min.x - b.min.x);
    expect(pillars).toHaveLength(2);
    expect(caps).toHaveLength(2);
    expect(pillars[0].max.x).toBeLessThan(passage.min.x);
    expect(pillars[1].min.x).toBeGreaterThan(passage.max.x);
    const lights = parts.filter(({ glow }) => glow > 0).map(envelope);
    for (const [index, pillar] of pillars.entries()) {
      const cap = caps[index];
      expect(pillar.min.y).toBeCloseTo(0, 6);
      expect(pillar.max.y).toBeCloseTo(area.height, 6);
      expect(canopy.intersectsBox(pillar)).toBe(true);
      expect(cap.min.y).toBeCloseTo(pillar.max.y, 6);
      expect(cap.min.x).toBeLessThan(pillar.min.x);
      expect(cap.max.x).toBeGreaterThan(pillar.max.x);
      expect(cap.min.z).toBeLessThan(pillar.min.z);
      expect(cap.max.z).toBeGreaterThan(pillar.max.z);
      for (const [face, outward, along] of cameraFacingSides) {
        const middle = (pillar.min[along] + pillar.max[along]) / 2;
        const hasBand = lights.some(
          (band) =>
            band.max.y > canopy.max.y &&
            band.min.y <= cap.max.y &&
            band.max[outward] > pillar.max[outward] &&
            band.min[outward] <= cap.max[outward] &&
            band.min[along] < middle &&
            band.max[along] > middle &&
            band.max[along] - band.min[along] > band.max.y - band.min.y &&
            // Some of the band must face out from the cap or clear it vertically.
            (band.min.y < cap.min.y - 1e-6 ||
              band.max.y > cap.max.y + 1e-6 ||
              band.max[outward] > cap.max[outward] + 1e-6),
        );
        expect.soft(hasBand, `Security cap ${index + 1} ${face} glow band`).toBe(true);
      }
    }
  });

  it.each([steampunkTheme, aeroTheme])(
    "seats $name roof trim that spans the Security passage against its canopy",
    (theme) => {
      const area = CITY_LAYOUT.areas.find(({ id }) => id === "security");
      if (!area) throw new Error("Missing Security");
      const parts = buildingParts(area);
      const roof = parts.find(({ role }) => role === "roof");
      const gate = parts.find(({ role }) => role === "door");
      if (!roof || !gate) throw new Error("Missing Security canopy or gate");
      const canopy = envelope(roof);
      const { cx, cz } = area.footprint;

      for (const accent of theme.accents) {
        if (accent.areas !== "all" && !accent.areas.includes(area.id)) continue;
        const strip = new Box3().setFromCenterAndSize(
          new Vector3(cx + accent.x, accent.y, cz + accent.z),
          new Vector3(accent.sx, accent.sy, accent.sz),
        );
        if (
          accent.sx <= Math.max(accent.sy, accent.sz) ||
          strip.min.x > gate.position.x ||
          strip.max.x < gate.position.x ||
          strip.max.y < canopy.min.y
        )
          continue;

        // The piers can carry their own trim. A strip over the passage meets the central canopy.
        const verticalGap = Math.max(canopy.min.y - strip.max.y, strip.min.y - canopy.max.y, 0);
        const depthGap = Math.max(canopy.min.z - strip.max.z, strip.min.z - canopy.max.z, 0);
        expect
          .soft(
            Math.hypot(verticalGap, depthGap),
            `${accent.id}: ${verticalGap.toFixed(3)} m vertical and ${depthGap.toFixed(3)} m depth gap`,
          )
          .toBeLessThanOrEqual(1e-6);
      }
    },
  );

  it.each(ordinaryAreas)(
    "keeps the $name door face in front of overlapping opaque trim",
    (area) => {
      const parts = buildingParts(area);
      const door = parts.find(({ role }) => role === "door");
      if (!door) throw new Error(`Missing ${area.name} door`);
      const face = envelope(door);
      const coversDoor = parts
        .filter(({ role, tone }) => role === "trim" && tone !== "glass")
        .map(envelope)
        .filter(
          (trim) =>
            trim.min.x < face.max.x &&
            trim.max.x > face.min.x &&
            trim.min.y < face.max.y &&
            trim.max.y > face.min.y &&
            trim.max.z >= face.max.z - 1e-6,
        );
      expect(
        coversDoor.map((trim) => trim.max.z),
        `door front z=${face.max.z}`,
      ).toEqual([]);
    },
  );

  it("keeps every part within the footprint horizontally and above the ground", () => {
    for (const area of CITY_LAYOUT.areas) {
      const f = area.footprint;
      for (const p of buildingParts(area)) {
        expect(p.position.x - p.size.x / 2, `${area.id} ${p.role}`).toBeGreaterThanOrEqual(
          f.cx - f.halfX - 1e-6,
        );
        expect(p.position.x + p.size.x / 2).toBeLessThanOrEqual(f.cx + f.halfX + 1e-6);
        expect(p.position.z - p.size.z / 2).toBeGreaterThanOrEqual(f.cz - f.halfZ - 1e-6);
        // Doors and columns may protrude a hair past the south wall so they do not z-fight with it.
        expect(p.position.z + p.size.z / 2).toBeLessThanOrEqual(f.cz + f.halfZ + 0.05);
        expect(p.position.y - p.size.y / 2).toBeGreaterThanOrEqual(-1e-6);
      }
    }
  });

  it("never leaves a part's front face coplanar with the body's south wall (no z-fighting)", () => {
    const MIN_PROTRUSION = 0.01;
    for (const area of CITY_LAYOUT.areas) {
      const parts = buildingParts(area);
      const body = parts.find((p) => p.role === "body");
      expect(body, area.id).toBeDefined();
      if (!body) continue;
      const bodySouth = body.position.z + body.size.z / 2;
      const bodyTop = body.position.y + body.size.y / 2;
      for (const p of parts.filter((q) => q.role === "door" || q.role === "feature")) {
        const front = p.position.z + p.size.z / 2;
        const bottom = p.position.y - p.size.y / 2;
        // Only parts that stand against the body's south wall can fight with it: their front face
        // reaches the wall plane and they sit below the roofline.
        if (bottom >= bodyTop - 1e-6) continue;
        if (Math.abs(front - bodySouth) > 0.05) continue;
        expect(
          front - bodySouth,
          `${area.id} ${p.role} at x=${p.position.x.toFixed(2)} must protrude past the wall`,
        ).toBeGreaterThanOrEqual(MIN_PROTRUSION);
      }
    }
  });

  it("gives each area its own silhouette: no two areas share the same set of part sizes", () => {
    const sig = CITY_LAYOUT.areas.map((a) =>
      buildingParts(a)
        .map(
          (p) => `${p.role}:${p.size.x.toFixed(2)}x${p.size.y.toFixed(2)}x${p.size.z.toFixed(2)}`,
        )
        .join(","),
    );
    expect(new Set(sig).size).toBe(sig.length);
  });
});

describe("window sites (instanced across all buildings)", () => {
  it("puts every window on a building face, facing out, within the wall", () => {
    const sites = windowSites(CITY_LAYOUT);
    expect(sites.length).toBeGreaterThan(CITY_LAYOUT.areas.length * 4);
    for (const w of sites) {
      const area = CITY_LAYOUT.areas.find((a) => a.id === w.areaId);
      expect(area).toBeDefined();
      if (!area) continue;
      const f = area.footprint;
      expect(w.y).toBeGreaterThan(0);
      expect(w.y).toBeLessThan(area.height);
      const onX = Math.abs(Math.abs(w.x - f.cx) - f.halfX) < 0.13;
      const onZ = Math.abs(Math.abs(w.z - f.cz) - f.halfZ) < 0.1;
      expect(onX || onZ, `${w.areaId} window on a face`).toBe(true);
      expect([0, Math.PI / 2, Math.PI, -Math.PI / 2]).toContain(w.yaw);
    }
  });

  it("mounts every window plate on its wall with the pane in front", () => {
    const paneDepth = 0.055;
    for (const area of CITY_LAYOUT.areas) {
      const parts = buildingParts(area);
      const wall = parts.find((p) => p.role === "body" && p.tone === "wall");
      for (const w of windowSites(CITY_LAYOUT).filter((s) => s.areaId === area.id)) {
        if (!wall) throw new Error(`No wall on ${area.id}`);
        const axis = w.yaw === 0 ? "z" : "x";
        const other = w.yaw === 0 ? "x" : "z";
        const face = wall.position[axis] + wall.size[axis] / 2;
        const plate = parts.find(
          (p) =>
            p.tone === "dark" &&
            p.size.y === 0.58 &&
            Math.abs(p.position.y - w.y) < 1e-9 &&
            Math.abs(p.position[other] - w[other]) < 1e-9 &&
            Math.abs(p.position[axis] - w[axis]) < 0.1,
        );
        if (!plate) throw new Error(`No plate behind a ${area.id} window`);
        const where = `${area.id} ${axis} window`;
        const front = plate.position[axis] + plate.size[axis] / 2;
        expect(plate.position[axis] - plate.size[axis] / 2, where).toBeLessThan(face);
        expect(front, where).toBeGreaterThan(face);
        expect(w[axis] + paneDepth / 2, where).toBeGreaterThan(front);
      }
    }
  });

  it("only puts windows on the two camera-facing walls (south and east)", () => {
    for (const w of windowSites(CITY_LAYOUT)) {
      expect([0, Math.PI / 2]).toContain(w.yaw);
    }
  });

  it("does not put a window on a wall where a slot stands in front of a door", () => {
    // Doors are on the south wall at the slot side; windows keep clear of the door strip.
    for (const area of CITY_LAYOUT.areas) {
      const door = buildingParts(area).find((p) => p.role === "door");
      expect(door, area.id).toBeDefined();
      if (!door) continue;
      for (const w of windowSites(CITY_LAYOUT).filter((s) => s.areaId === area.id)) {
        const overlaps =
          Math.abs(w.z - door.position.z) < 0.2 && Math.abs(w.x - door.position.x) < door.size.x;
        expect(overlaps, `${area.id} window over door`).toBe(false);
      }
    }
  });
});
