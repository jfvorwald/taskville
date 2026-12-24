import { expect, it } from "vitest";
import { buildingParts } from "../../../src/city/buildings/parts.ts";
import {
  buildCityLayout,
  CITY_CAMERA,
  type Footprint,
  findPath,
  fitZoom,
  nodeById,
  projectToScreen,
} from "../../../src/city/layout/index.ts";
import { createNavigator, type NavIntent } from "../../../src/city/movement/navigator.ts";

const layout = buildCityLayout();
const workshopSlots = layout.slots.filter((slot) => slot.areaId === "workshop");

// World x follows columns and world z follows rows in the design's ten-unit grid.
it.each([
  ["workshop", 0, -10],
  ["dispatch", -10, -10],
  ["review", 10, -10],
  ["archives", -10, 0],
  ["test_lab", -10, 10],
  ["security", 10, 10],
] as const)("places %s at (%i, %i)", (id, cx, cz) => {
  expect(layout.areas.find((area) => area.id === id)?.footprint).toMatchObject({ cx, cz });
});

it.each([
  ["bar", 10, 0],
  ["smoke", 0, 10],
] as const)("places the %s break site at (%i, %i)", (id, cx, cz) => {
  expect(layout.breakSites.find((site) => site.id === id)?.cell).toMatchObject({ cx, cz });
});

it("keeps the plaza at the center and preserves the outer bounds", () => {
  expect(layout.plaza).toMatchObject({ cx: 0, cz: 0 });
  expect(nodeById(layout, layout.plazaNodeId)).toMatchObject({ x: 0, z: 0, kind: "plaza" });
  expect(layout.bounds).toEqual({ minX: -17, maxX: 17, minZ: -17, maxZ: 17 });
});

it("keeps every Workshop slot closer to its own door on the ground and in the default view", () => {
  const viewport = { width: 1440, height: 900 };
  const zoom = fitZoom(viewport, CITY_CAMERA, layout);
  const project = (point: { x: number; y: number; z: number }) =>
    projectToScreen(point, zoom, viewport, CITY_CAMERA);

  const doors = layout.areas.map((area) => {
    const door = buildingParts(area).find((part) => part.role === "door");
    if (!door) throw new Error(`Missing door for ${area.id}`);
    const threshold = { ...door.position, y: door.position.y - door.size.y / 2 };
    return { id: area.id, threshold, screen: project(threshold) };
  });
  const workshop = doors.find((door) => door.id === "workshop");
  const review = doors.find((door) => door.id === "review");
  if (!workshop || !review) throw new Error("Missing Workshop or Review door");

  expect(doors).toHaveLength(6);
  expect(workshopSlots.length).toBeGreaterThan(0);
  for (const slot of workshopSlots) {
    const groundDistance = ({ x, z }: { x: number; z: number }) =>
      Math.hypot(slot.x - x, slot.z - z);
    expect(groundDistance(workshop.threshold), slot.id).toBeLessThan(
      groundDistance(review.threshold),
    );

    const feet = project({ x: slot.x, y: 0, z: slot.z });
    const screenDistance = ({ x, y }: { x: number; y: number }) =>
      Math.hypot(feet.x - x, feet.y - y);
    for (const door of doors.filter(({ id }) => id !== "workshop")) {
      expect(screenDistance(workshop.screen), `${slot.id} vs ${door.id}`).toBeLessThan(
        screenDistance(door.screen),
      );
    }
  }
});

it("has a route from the plaza to every work slot and break spot", () => {
  for (const area of layout.areas) {
    const slots = layout.slots.filter((slot) => slot.areaId === area.id);
    expect(slots.length, area.id).toBeGreaterThan(0);
    expect(slots.map((slot) => slot.id).sort(), area.id).toEqual([...area.slotIds].sort());
    for (const slot of slots) {
      expect(nodeById(layout, slot.nodeId), slot.id).toMatchObject({
        kind: "slot",
        x: slot.x,
        z: slot.z,
      });
      expect(findPath(layout, layout.plazaNodeId, slot.nodeId), slot.id).not.toBeNull();
    }
  }

  for (const site of layout.breakSites) {
    expect(site.spots.length, site.id).toBeGreaterThan(0);
    for (const spot of site.spots) {
      expect(nodeById(layout, spot.nodeId), spot.id).toMatchObject({
        kind: "break",
        x: spot.x,
        z: spot.z,
      });
      expect(findPath(layout, layout.plazaNodeId, spot.nodeId), spot.id).not.toBeNull();
    }
  }
});

it("keeps work trips clear of break standing spots", () => {
  const workStops = [layout.plazaNodeId, ...layout.slots.map((slot) => slot.nodeId)];
  const breakNodes = new Set(
    layout.graph.nodes.filter((node) => node.kind === "break").map((node) => node.id),
  );
  for (const from of workStops) {
    for (const to of workStops) {
      if (from === to) continue;
      const path = findPath(layout, from, to);
      expect(
        path?.nodeIds.filter((id) => breakNodes.has(id)),
        `${from} → ${to}`,
      ).toEqual([]);
    }
  }
});

type GroundPoint = { x: number; z: number };

/** Clip a walk segment against the open interior of a solid footprint. */
function crossesFootprint(a: GroundPoint, b: GroundPoint, f: Footprint): boolean {
  let enter = 0;
  let exit = 1;
  for (const [start, end, center, half] of [
    [a.x, b.x, f.cx, f.halfX],
    [a.z, b.z, f.cz, f.halfZ],
  ]) {
    if (start === end) {
      if (Math.abs(start - center) >= half) return false;
      continue;
    }
    const first = (center - half - start) / (end - start);
    const last = (center + half - start) / (end - start);
    enter = Math.max(enter, Math.min(first, last));
    exit = Math.min(exit, Math.max(first, last));
  }
  return enter < exit;
}

it("keeps walk edges clear of buildings, solid break props and unrelated break spots", () => {
  const solids = [
    ...layout.areas.map(({ id, footprint }) => ({ id, footprint })),
    ...layout.breakSites.flatMap((site) =>
      site.props
        .filter((prop) => prop.kind !== "stool")
        .map(({ kind, x, z, halfX, halfZ }) => ({
          id: `${site.id} ${kind}`,
          footprint: { cx: x, cz: z, halfX, halfZ },
        })),
    ),
  ];
  const standingSpots = layout.breakSites.flatMap((site) => site.spots);
  for (const edge of layout.graph.edges) {
    const from = nodeById(layout, edge.from);
    const to = nodeById(layout, edge.to);
    if (!from || !to) throw new Error(`Missing endpoint for ${edge.from} → ${edge.to}`);
    for (const { id, footprint } of solids) {
      expect(crossesFootprint(from, to, footprint), `${edge.from} → ${edge.to} crosses ${id}`).toBe(
        false,
      );
    }
    for (const spot of standingSpots) {
      if (spot.nodeId === edge.from || spot.nodeId === edge.to) continue;
      // Check the standing point with a small tolerance for floating-point intersections.
      const point = { cx: spot.x, cz: spot.z, halfX: 1e-6, halfZ: 1e-6 };
      expect(
        crossesFootprint(from, to, point),
        `${edge.from} → ${edge.to} crosses ${spot.id}`,
      ).toBe(false);
    }
  }
});

it("walks a fifth Workshop worker to a distinct workstation while the first four stay", () => {
  const crew: NavIntent[] = ["a", "b", "c", "d", "e"].map((id) => ({
    id,
    area: "workshop",
    rest: "working",
  }));
  const navigator = createNavigator({ layout });
  navigator.sync(crew.slice(0, 4), { place: true });
  navigator.tick(0);
  const occupants = () => navigator.list().map(({ slotId, x, z }) => ({ slotId, x, z }));
  const firstFour = occupants();
  expect(firstFour).toHaveLength(4);
  expect(firstFour.map(({ slotId }) => slotId)).not.toContain(null);

  navigator.sync(crew);
  const fifth = navigator.get("e");
  const fifthSlot = workshopSlots.find((slot) => slot.id === fifth?.slotId);
  expect(fifthSlot, `fifth worker reserved ${fifth?.slotId}`).toBeDefined();
  expect(fifth).toMatchObject({ queued: false, onTheWay: true });

  for (let now = 50; now <= 60_000; now += 50) navigator.tick(now);

  expect(navigator.get("e")).toMatchObject({
    x: fifthSlot?.x,
    z: fifthSlot?.z,
    state: "working",
    onTheWay: false,
    queued: false,
  });
  const arrivals = occupants();
  expect(arrivals.slice(0, 4)).toEqual(firstFour);
  expect(new Set(arrivals.map(({ slotId }) => slotId)).size).toBe(5);
  expect(new Set(arrivals.map(({ x, z }) => `${x},${z}`)).size).toBe(5);
});

it("walks from Review to Dispatch without passing through occupied Workshop stops", () => {
  const workers: NavIntent[] = Array.from({ length: 5 }, (_, index) => ({
    id: `worker-${index}`,
    area: "workshop",
    rest: "working",
  }));
  const traveler = (area: "review" | "dispatch"): NavIntent => ({
    id: "traveler",
    area,
    rest: "working",
  });
  const navigator = createNavigator({ layout });
  navigator.sync([...workers, traveler("review")], { place: true });
  navigator.tick(0);
  const occupied = workers.map(({ id }) => {
    const person = navigator.get(id);
    if (!person || !workshopSlots.some((slot) => slot.id === person.slotId))
      throw new Error(`No Workshop workstation for ${id}`);
    return { person, closest: Infinity };
  });
  expect(new Set(occupied.map(({ person }) => person.slotId)).size).toBe(5);
  const walker = navigator.get("traveler");
  if (!walker) throw new Error("Missing Review traveler");
  const origin = layout.slots.find(({ id }) => id === walker.slotId);
  expect(origin?.areaId).toBe("review");

  navigator.sync([...workers, traveler("dispatch")]);
  const destination = layout.slots.find(({ id }) => id === walker.slotId);
  expect(destination?.areaId).toBe("dispatch");
  expect(walker.onTheWay).toBe(true);
  for (let now = 20; walker.onTheWay && now <= 60_000; now += 20) {
    navigator.tick(now);
    for (const stop of occupied) {
      const { x, z } = stop.person;
      stop.closest = Math.min(stop.closest, Math.hypot(walker.x - x, walker.z - z));
    }
  }
  expect(walker).toMatchObject({
    state: "working",
    x: destination?.x,
    z: destination?.z,
  });
  // Match the navigator's default personal spacing, including after it yields to a blocker.
  expect(
    occupied
      .filter(({ closest }) => closest < 0.7)
      .map(({ person, closest }) => `${person.slotId}: ${closest.toFixed(3)} m`),
  ).toEqual([]);
});
