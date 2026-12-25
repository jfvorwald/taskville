import { expect, it } from "vitest";
import { sharedGeometries } from "../../../src/city/agents/resources.ts";
import { agentScale } from "../../../src/city/agents/scale.ts";
import { buildingParts } from "../../../src/city/buildings/parts.ts";
import { CROWN_SIZE, TRUNK_HEIGHT } from "../../../src/city/buildings/Scenery.tsx";
import {
  AREA_IDS,
  type AreaId,
  buildCityLayout,
  CITY_CAMERA,
  type Footprint,
  findPath,
  fitZoom,
  nodeById,
  projectToScreen,
} from "../../../src/city/layout/index.ts";
import {
  createNavigator,
  type NavAgent,
  type NavIntent,
  type Navigator,
} from "../../../src/city/movement/navigator.ts";

const layout = buildCityLayout();
const workshopSlots = layout.slots.filter((slot) => slot.areaId === "workshop");
const MIN_SPACING = 0.7;
const BUSY_COUNT = 12;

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

function workersAt(area: AreaId, count: number): NavIntent[] {
  return Array.from({ length: count }, (_, index) => ({
    id: `${area} worker ${index + 1}`,
    area,
    rest: "working",
  }));
}

function capacity(area: AreaId) {
  return layout.slots.filter((slot) => slot.areaId === area).length;
}

function worker(navigator: Navigator, id: string): NavAgent {
  const person = navigator.get(id);
  if (!person) throw new Error(`Missing ${id}`);
  return person;
}

function parkedCrew(navigator: Navigator, crew: NavIntent[], area: AreaId): NavAgent[] {
  const parked = crew.map(({ id }) => worker(navigator, id));
  const slots = parked.filter(({ queued }) => !queued).map(({ slotId }) => slotId);
  expect(slots).toHaveLength(Math.min(crew.length, capacity(area)));
  expect(new Set(slots).size).toBe(slots.length);
  for (const person of parked) {
    expect(person, person.id).toMatchObject({
      onTheWay: false,
      state: person.queued ? "waiting" : "working",
    });
    if (person.queued) expect(person.slotId, person.id).toBeNull();
    else expect(layout.slots.find(({ id }) => id === person.slotId)?.areaId).toBe(area);
  }
  return parked;
}

function describeStop(person: NavAgent): string {
  return person.slotId ?? `${person.id} (queue)`;
}

function parkedEncroachments(crew: NavAgent[], neighbors?: NavAgent[]): string[] {
  return crew.flatMap((a, index) =>
    (neighbors ?? crew.slice(index + 1)).flatMap((b) => {
      if (!neighbors && !a.queued && !b.queued) return [];
      const distance = Math.hypot(a.x - b.x, a.z - b.z);
      return distance < MIN_SPACING
        ? [`${describeStop(a)} / ${describeStop(b)}: ${distance.toFixed(3)} m`]
        : [];
    }),
  );
}

it.each(
  AREA_IDS.flatMap((area, index) =>
    AREA_IDS.slice(index + 1).map((other) => [area, other] as const),
  ),
)(
  "keeps the %s and %s queues clear of the other area's workers with up to 12 agents",
  (area, other) => {
    const violations = new Map<string, string>();
    for (let total = 2; total <= BUSY_COUNT; total++) {
      for (let count = 1; count < total; count++) {
        const neighborCount = total - count;
        if (count <= capacity(area) && neighborCount <= capacity(other)) continue;
        const crew = workersAt(area, count);
        const neighbors = workersAt(other, neighborCount);
        const navigator = createNavigator({ layout });
        navigator.sync([...crew, ...neighbors], { place: true });
        navigator.tick(0);
        for (const conflict of parkedEncroachments(
          parkedCrew(navigator, crew, area),
          parkedCrew(navigator, neighbors, other),
        )) {
          if (!violations.has(conflict)) {
            violations.set(conflict, `${count} at ${area}, ${neighborCount} at ${other}`);
          }
        }
      }
    }
    expect([...violations].map(([conflict, crowd]) => `${crowd}: ${conflict}`)).toEqual([]);
  },
);

it("keeps parked stops clear across areas with seven workers at each", () => {
  const violations = layout.areas.flatMap(({ id: area }, index) =>
    layout.areas.slice(index + 1).flatMap(({ id: other }) => {
      const crew = workersAt(area, 7);
      const neighbors = workersAt(other, 7);
      const navigator = createNavigator({ layout });
      navigator.sync([...crew, ...neighbors], { place: true });
      navigator.tick(0);
      return parkedEncroachments(
        parkedCrew(navigator, crew, area),
        parkedCrew(navigator, neighbors, other),
      );
    }),
  );
  expect(violations).toEqual([]);
});

it.each(AREA_IDS)("keeps %s queue stops clear within its own crowd of up to 12", (area) => {
  const violations = new Map<string, number>();
  for (let count = capacity(area) + 1; count <= BUSY_COUNT; count++) {
    const crew = workersAt(area, count);
    const navigator = createNavigator({ layout });
    navigator.sync(crew, { place: true });
    navigator.tick(0);
    for (const conflict of parkedEncroachments(parkedCrew(navigator, crew, area))) {
      if (!violations.has(conflict)) violations.set(conflict, count);
    }
  }
  expect([...violations].map(([conflict, count]) => `${count} workers: ${conflict}`)).toEqual([]);
});

type WalkSample = GroundPoint & { atMs: number };

function sampleWalk(navigator: Navigator, walker: NavAgent): WalkSample[] {
  const samples = [{ x: walker.x, z: walker.z, atMs: 0 }];
  for (let atMs = 10; walker.onTheWay && atMs <= 60_000; atMs += 10) {
    navigator.tick(atMs);
    samples.push({ x: walker.x, z: walker.z, atMs });
  }
  return samples;
}

function closestSample(samples: WalkSample[], point: GroundPoint) {
  let closest = { distance: Infinity, atMs: 0 };
  for (const { x, z, atMs } of samples) {
    const distance = Math.hypot(x - point.x, z - point.z);
    if (distance < closest.distance) closest = { distance, atMs };
  }
  return closest;
}

it.each([
  ["review", "dispatch"],
  ["dispatch", "workshop"],
  ["review", "test_lab"],
  ["archives", "review"],
  ["test_lab", "security"],
  ["security", "archives"],
] as const)(
  "keeps final queue approaches from %s to %s clear up to the Busy population",
  (origin, area) => {
    const target = layout.areas.find(({ id }) => id === area);
    const anchor = target && nodeById(layout, target.anchorId);
    if (!anchor) throw new Error(`Missing queue anchor for ${area}`);

    const violations: string[] = [];
    const stations = capacity(area);
    const incoming: NavIntent = { id: "incoming worker", area: origin, rest: "working" };
    for (let rank = 1; stations + rank <= BUSY_COUNT; rank++) {
      const crew = workersAt(area, stations + rank - 1);
      for (const lane of ["default", 0] as const) {
        const label = `queue place ${rank}, lane ${lane}`;
        const navigator = createNavigator(lane === "default" ? { layout } : { layout, lane });
        navigator.sync([...crew, incoming], { place: true });
        navigator.tick(0);
        const [walker] = parkedCrew(navigator, [incoming], origin);
        const stops = parkedCrew(navigator, crew, area).map((person) => ({
          person,
          position: { x: person.x, z: person.z, onTheWay: false },
        }));

        navigator.sync([...crew, { ...incoming, area }]);
        expect(walker, label).toMatchObject({ onTheWay: true, queued: true, slotId: null });
        const samples = sampleWalk(navigator, walker);
        expect(walker, label).toMatchObject({
          onTheWay: false,
          queued: true,
          slotId: null,
          state: "waiting",
        });

        // The closest sample to the anchor separates the local approach from the shared streets.
        const entry = closestSample(samples, anchor);
        const approach = samples.filter(({ atMs }) => atMs >= entry.atMs);
        expect(approach.length, label).toBeGreaterThan(1);
        for (const { person, position } of stops) {
          expect(person, label).toMatchObject(position);
          const { distance, atMs } = closestSample(approach, position);
          if (distance < MIN_SPACING) {
            violations.push(
              `${label}, passing ${describeStop(person)} at ${atMs} ms: ${distance.toFixed(6)} m`,
            );
          }
        }
      }
    }
    expect(violations).toEqual([]);
  },
);

it("walks from Workshop to Dispatch clear of an occupied northwest plaza bay", () => {
  const plaza = layout.graph.nodes.filter(({ kind }) => kind === "plaza");
  const bayIndex = plaza.findIndex(({ id }) => id === "plaza:nw");
  const bay = plaza[bayIndex];
  const destination = layout.slots.find(({ id }) => id === "dispatch:0");
  if (!bay || !destination) throw new Error("Missing northwest plaza bay or Dispatch stop");

  const visitor: NavIntent = {
    id: "plaza visitor",
    area: null,
    rest: "idle",
    breakSpot: { kind: "plaza", index: bayIndex },
  };
  const traveler: NavIntent = { id: "traveler", area: "workshop", rest: "working" };
  const navigator = createNavigator({ layout });
  navigator.sync([visitor, traveler], { place: true });
  navigator.tick(0);
  const walker = worker(navigator, traveler.id);
  const parked = worker(navigator, visitor.id);
  const bayPosition = { x: bay.x, z: bay.z, state: "idle", onTheWay: false };
  expect(parked).toMatchObject(bayPosition);
  expect(walker).toMatchObject({ slotId: "workshop:0", onTheWay: false });

  navigator.sync([visitor, { ...traveler, area: "dispatch" }]);
  expect(walker.onTheWay).toBe(true);
  const { distance, atMs } = closestSample(sampleWalk(navigator, walker), bayPosition);
  expect(walker).toMatchObject({
    x: destination.x,
    z: destination.z,
    slotId: destination.id,
    state: "working",
    onTheWay: false,
  });
  expect(parked).toMatchObject(bayPosition);
  expect(distance, `passing ${bay.id} at ${atMs} ms`).toBeGreaterThanOrEqual(MIN_SPACING);
});

it.each([
  ["archives", "security", 2, "none"],
  ["archives", "review", 1, "none"],
  ["review", "test_lab", 5, "none"],
  ["archives", "workshop", 2, "none"],
  ["archives", "workshop", 2, "dispatch"],
  ["archives", "dispatch", 1, "workshop"],
] as const)(
  "keeps the walk from %s to %s queue place %i clear (other occupied area: %s)",
  (origin, area, overflow, other) => {
    const crew = workersAt(area, capacity(area) + overflow - 1);
    const neighbors = other === "none" ? [] : workersAt(other, BUSY_COUNT - crew.length - 1);
    const incoming = { id: "incoming worker", area: origin, rest: "working" } as const;
    for (const lane of [0, 0.3]) {
      const navigator = createNavigator({ layout, lane });
      navigator.sync([...crew, ...neighbors, incoming], { place: true });
      navigator.tick(0);
      const walker = worker(navigator, incoming.id);
      expect(walker.slotId).toBe(layout.areas.find(({ id }) => id === incoming.area)?.slotIds[0]);
      const blockers = [
        ...parkedCrew(navigator, crew, area),
        ...(other === "none" ? [] : parkedCrew(navigator, neighbors, other)),
      ].map((person) => ({ person, x: person.x, z: person.z, distance: Infinity, atMs: 0 }));

      const label = `${origin} to ${area}, queue place ${overflow}, lane ${lane}`;
      navigator.sync([...crew, ...neighbors, { ...incoming, area }]);
      expect(walker, label).toMatchObject({ onTheWay: true, queued: true, slotId: null });
      for (let now = 5; walker.onTheWay && now <= 60_000; now += 5) {
        navigator.tick(now);
        for (const stop of blockers) {
          const distance = Math.hypot(walker.x - stop.person.x, walker.z - stop.person.z);
          if (distance < stop.distance) {
            stop.distance = distance;
            stop.atMs = now;
          }
        }
      }
      expect(walker, label).toMatchObject({
        onTheWay: false,
        queued: true,
        slotId: null,
        state: "waiting",
      });
      for (const { person, x, z, distance, atMs } of blockers) {
        expect(person, label).toMatchObject({ x, z, onTheWay: false });
        expect
          .soft(distance, `${label}, passing ${describeStop(person)} at ${atMs} ms`)
          .toBeGreaterThanOrEqual(MIN_SPACING);
      }
    }
  },
);

it("walks from Archives to the fourth Review queue place clear of parked workers", () => {
  const crew = workersAt("review", capacity("review") + 3);
  const incoming: NavIntent = { id: "incoming worker", area: "archives", rest: "working" };
  const navigator = createNavigator({ layout });
  navigator.sync([...crew, incoming], { place: true });
  navigator.tick(0);
  const walker = worker(navigator, incoming.id);
  expect(walker).toMatchObject({ slotId: "archives:0", onTheWay: false });
  const parked = parkedCrew(navigator, crew, "review");
  expect(parked.filter(({ queued }) => queued)).toHaveLength(3);
  const stops = parked.map((person) => ({
    person,
    x: person.x,
    z: person.z,
    distance: Infinity,
    atMs: 0,
  }));

  navigator.sync([...crew, { ...incoming, area: "review" }]);
  expect(walker).toMatchObject({ onTheWay: true, queued: true, slotId: null });
  for (let now = 10; walker.onTheWay && now <= 60_000; now += 10) {
    navigator.tick(now);
    for (const stop of stops) {
      const distance = Math.hypot(walker.x - stop.person.x, walker.z - stop.person.z);
      if (distance < stop.distance) {
        stop.distance = distance;
        stop.atMs = now;
      }
    }
  }
  expect(walker).toMatchObject({ onTheWay: false, queued: true, state: "waiting" });
  for (const { person, x, z, distance, atMs } of stops) {
    expect(person).toMatchObject({ x, z, onTheWay: false });
    expect
      .soft(distance, `passing ${describeStop(person)} at ${atMs} ms`)
      .toBeGreaterThanOrEqual(MIN_SPACING);
  }
});

it("walks from Security to the bar clear of an occupied southeast plaza bay", () => {
  const plaza = layout.graph.nodes.filter(({ kind }) => kind === "plaza");
  const bayIndex = plaza.findIndex(({ id }) => id === "plaza:se");
  const bay = plaza[bayIndex];
  const bar = layout.breakSites.find(({ id }) => id === "bar")?.spots[0];
  if (!bay || !bar) throw new Error("Missing southeast plaza bay or bar stop");
  const visitor: NavIntent = {
    id: "plaza visitor",
    area: null,
    rest: "idle",
    breakSpot: { kind: "plaza", index: bayIndex },
  };
  const traveler: NavIntent = { id: "traveler", area: "security", rest: "working" };
  const navigator = createNavigator({ layout });
  navigator.sync([visitor, traveler], { place: true });
  navigator.tick(0);
  const walker = worker(navigator, traveler.id);
  const parked = worker(navigator, visitor.id);
  const bayPosition = { x: bay.x, z: bay.z, state: "idle", onTheWay: false };
  expect(parked).toMatchObject(bayPosition);
  expect(walker).toMatchObject({ slotId: "security:0", onTheWay: false });

  navigator.sync([
    visitor,
    { ...traveler, rest: "idle", breakSpot: { kind: "site", nodeId: bar.nodeId } },
  ]);
  expect(walker.onTheWay).toBe(true);
  let closest = { distance: Infinity, atMs: 0 };
  for (let now = 10; walker.onTheWay && now <= 60_000; now += 10) {
    navigator.tick(now);
    const distance = Math.hypot(walker.x - parked.x, walker.z - parked.z);
    if (distance < closest.distance) closest = { distance, atMs: now };
  }
  expect(walker).toMatchObject({ x: bar.x, z: bar.z, state: "idle", onTheWay: false });
  expect(parked).toMatchObject(bayPosition);
  expect(closest.distance, `passing ${bay.id} at ${closest.atMs} ms`).toBeGreaterThanOrEqual(
    MIN_SPACING,
  );
});

it("promotes the head of each queue independently as Workshop and Dispatch slots open", () => {
  const workshop = workersAt("workshop", workshopSlots.length + 2);
  const dispatch = workersAt("dispatch", capacity("dispatch") + 1);
  const lineup = [...workshop, ...dispatch];
  const navigator = createNavigator({ layout });
  navigator.sync(lineup, { place: true });
  navigator.tick(0);
  const [workshopHead, workshopTail] = workshop.slice(-2).map(({ id }) => worker(navigator, id));
  const dispatchHead = worker(navigator, dispatch[dispatch.length - 1].id);
  const promotions = [
    { leaving: workshop[0], promoted: workshopHead, stillQueued: [workshopTail, dispatchHead] },
    { leaving: dispatch[0], promoted: dispatchHead, stillQueued: [workshopTail] },
    { leaving: workshop[1], promoted: workshopTail, stillQueued: [] },
  ];
  for (const { promoted } of promotions) {
    expect(promoted).toMatchObject({ state: "waiting", queued: true, slotId: null });
  }

  let now = 0;
  for (const { leaving, promoted, stillQueued } of promotions) {
    const slot = layout.slots.find(({ id }) => id === worker(navigator, leaving.id).slotId);
    if (!slot) throw new Error(`Missing workstation for ${leaving.id}`);
    lineup[lineup.indexOf(leaving)] = { ...leaving, area: "archives" };
    navigator.sync(lineup);
    expect(promoted).toMatchObject({ queued: false, slotId: slot.id });
    for (const other of stillQueued) {
      expect(other).toMatchObject({ queued: true, slotId: null });
    }
    const deadline = now + 60_000;
    while (navigator.list().some(({ onTheWay }) => onTheWay) && now < deadline) {
      now += 20;
      navigator.tick(now);
    }
    expect(promoted).toMatchObject({ x: slot.x, z: slot.z, onTheWay: false, state: "working" });
  }
});

const reviewSlots = layout.slots.filter(({ areaId }) => areaId === "review");
it.each(reviewSlots.flatMap((slot, index) => [0, 0.3].map((lane) => ({ slot, index, lane }))))(
  "keeps the westbound walk from $slot.id to Dispatch clear of low tree crowns with lane $lane",
  ({ slot, index, lane }) => {
    const head = sharedGeometries().head;
    head.computeBoundingBox();
    if (!head.boundingBox) throw new Error("Missing agent head bounds");
    // AgentBlock centers its head at y = 0.94 in local space.
    const headTop = (0.94 + head.boundingBox.max.y) * agentScale("session", 0);
    const crowns = layout.props.trees.flatMap(({ x, z, scale }) => {
      const bottom = TRUNK_HEIGHT * scale;
      if (bottom >= headTop) return [];
      const halfSize = (CROWN_SIZE * scale) / 2;
      return [{ cx: x, cz: z, halfX: halfSize, halfZ: halfSize, bottom }];
    });

    const crew = workersAt("review", index);
    const traveler = { id: "traveler", area: "review", rest: "working" } as const;
    const navigator = createNavigator({ layout, lane });
    navigator.sync([...crew, traveler], { place: true });
    navigator.tick(0);
    const walker = worker(navigator, traveler.id);
    expect(walker).toMatchObject({ slotId: slot.id, x: slot.x, z: slot.z });

    navigator.sync([...crew, { ...traveler, area: "dispatch" }]);
    const destination = layout.slots.find(({ id }) => id === walker.slotId);
    expect(destination?.areaId).toBe("dispatch");
    expect(walker.onTheWay).toBe(true);
    const hits = new Map<Footprint, number>();
    for (let now = 5; walker.onTheWay && now <= 60_000; now += 5) {
      const previous = { x: walker.x, z: walker.z };
      navigator.tick(now);
      for (const crown of crowns) {
        if (!hits.has(crown) && crossesFootprint(previous, walker, crown)) hits.set(crown, now);
      }
    }
    expect(walker).toMatchObject({
      onTheWay: false,
      state: "working",
      x: destination?.x,
      z: destination?.z,
    });
    expect(
      crowns
        .filter((crown) => hits.has(crown))
        .map(
          (crown) =>
            `crown at (${crown.cx}, ${crown.cz}) at ${hits.get(crown)} ms: ` +
            `foliage starts at ${crown.bottom.toFixed(2)} m, head reaches ${headTop.toFixed(2)} m`,
        ),
    ).toEqual([]);
  },
);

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

it("splits street edges at every junction or bypass node along them", () => {
  const streetNodes = layout.graph.nodes.filter(
    ({ kind }) => kind === "street" || kind === "junction",
  );
  const streets = new Map(streetNodes.map((node) => [node.id, node]));
  const unsplit: string[] = [];
  for (const edge of layout.graph.edges) {
    const from = streets.get(edge.from);
    const to = streets.get(edge.to);
    if (!from || !to) continue;
    const dx = to.x - from.x;
    const dz = to.z - from.z;
    const length = Math.hypot(dx, dz);
    if (length === 0) continue;
    for (const node of streetNodes) {
      const x = node.x - from.x;
      const z = node.z - from.z;
      const along = (x * dx + z * dz) / length;
      const sideways = Math.abs(x * dz - z * dx) / length;
      if (along > 1e-6 && along < length - 1e-6 && sideways < 1e-6) {
        unsplit.push(`${node.id} inside ${from.id} → ${to.id}`);
      }
    }
  }
  expect(unsplit).toEqual([]);
});

it("walks from Dispatch to a free Review slot without backtracking or crossing its coworker", () => {
  const worker: NavIntent = { id: "worker", area: "review", rest: "working" };
  const traveler: NavIntent = { id: "traveler", area: "dispatch", rest: "working" };
  const navigator = createNavigator({ layout, lane: 0.3 });
  navigator.sync([worker, traveler], { place: true });
  navigator.tick(0);
  const coworker = navigator.get(worker.id);
  const walker = navigator.get(traveler.id);
  if (!coworker || !walker) throw new Error("Missing eastbound placement");
  expect(coworker.slotId).toBe("review:0");
  expect(walker.slotId).toBe("dispatch:0");
  const start = layout.slots.find(({ id }) => id === walker.slotId);
  navigator.sync([worker, { ...traveler, area: "review" }]);
  expect(walker.slotId).toBe("review:1");
  expect(walker.onTheWay).toBe(true);
  const end = layout.slots.find(({ id }) => id === walker.slotId);
  if (!start || !end) throw new Error("Missing eastbound endpoints");

  const route = findPath(layout, start.nodeId, end.nodeId);
  if (!route) throw new Error("Missing Dispatch to Review route");
  const streetNodes = route.nodeIds.map((id) => {
    const node = nodeById(layout, id);
    return node?.kind === "street" || node?.kind === "junction" ? node : undefined;
  });
  const backtracking: string[] = [];
  for (let i = 1; i + 1 < streetNodes.length; i++) {
    const [a, b, c] = streetNodes.slice(i - 1, i + 2);
    if (!a || !b || !c) continue;
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    const nextX = c.x - b.x;
    const nextZ = c.z - b.z;
    if (Math.abs(dx * nextZ - dz * nextX) < 1e-6 && dx * nextX + dz * nextZ < 0) {
      backtracking.push(`${a.id} → ${b.id} → ${c.id}`);
    }
  }
  expect.soft(backtracking, "eastbound route has no immediate street backtracking").toEqual([]);

  let closest = { distance: Infinity, atMs: 0 };
  for (let now = 20; walker.onTheWay && now <= 60_000; now += 20) {
    navigator.tick(now);
    const distance = Math.hypot(walker.x - coworker.x, walker.z - coworker.z);
    if (distance < closest.distance) closest = { distance, atMs: now };
  }
  expect(walker).toMatchObject({ state: "working", x: end.x, z: end.z });
  expect(coworker).toMatchObject({ state: "working", slotId: "review:0" });
  expect(
    closest.distance,
    `closest to ${coworker.slotId} at ${closest.atMs} ms`,
  ).toBeGreaterThanOrEqual(0.7);
});

it.each([
  ["dispatch:0", "review:2", ["review:0", "review:1"]],
  ["workshop:0", "plaza:n", ["workshop:1"]],
] as const)(
  "walks both ways between %s and %s clear of occupied workstations",
  (start, end, occupied) => {
    const slot = (id: string) => {
      const found = layout.slots.find((slot) => slot.id === id);
      if (!found) throw new Error(`Missing workstation ${id}`);
      return found;
    };
    const origin = slot(start);
    const northBreak = end === "plaza:n";
    const destination = northBreak ? nodeById(layout, end) : slot(end);
    if (!destination) throw new Error(`Missing destination ${end}`);
    const traveler: NavIntent = { id: "traveler", area: origin.areaId, rest: "working" };
    const outbound: NavIntent = northBreak
      ? { ...traveler, rest: "idle", breakSpot: { kind: "plaza", index: 1 } }
      : { ...traveler, area: slot(end).areaId };
    const workers = occupied.map((id) => slot(id));
    const coworkers: NavIntent[] = workers.map(({ id, areaId }) => ({
      id,
      area: areaId,
      rest: "working",
    }));
    for (const lane of [0.3, 0]) {
      const navigator = createNavigator({ layout, lane });
      navigator.sync([traveler, ...coworkers], { place: true });
      navigator.tick(0);
      const walker = navigator.get(traveler.id);
      if (!walker) throw new Error(`Missing traveler at ${start}`);
      expect(walker).toMatchObject({ x: origin.x, z: origin.z, slotId: start, onTheWay: false });
      const blockers = workers.map(({ id, x, z }) => {
        const worker = navigator.get(id);
        if (!worker) throw new Error(`Missing worker at ${id}`);
        const position = { x, z, slotId: id, onTheWay: false, state: "working" };
        expect(worker).toMatchObject(position);
        return { worker, position };
      });

      let now = 0;
      for (const [from, to, intent, target, slotId] of [
        [start, end, outbound, destination, northBreak ? start : end],
        [end, start, traveler, origin, start],
      ] as const) {
        const trip = `${from} → ${to} with lane ${lane}`;
        navigator.sync([intent, ...coworkers]);
        expect.soft(walker.onTheWay, trip).toBe(true);
        const closest = blockers.map(() => Infinity);
        const deadline = now + 60_000;
        while (walker.onTheWay && now < deadline) {
          now += 20;
          navigator.tick(now);
          for (const [index, { worker }] of blockers.entries()) {
            closest[index] = Math.min(
              closest[index],
              Math.hypot(walker.x - worker.x, walker.z - worker.z),
            );
          }
        }
        expect.soft(walker, trip).toMatchObject({
          x: target.x,
          z: target.z,
          slotId,
          onTheWay: false,
          state: intent.rest,
        });
        for (const [index, { worker, position }] of blockers.entries()) {
          expect.soft(worker, trip).toMatchObject(position);
          expect.soft(closest[index], `${trip} passing ${worker.id}`).toBeGreaterThanOrEqual(0.7);
        }
      }
    }
  },
);

it.each([
  { workers: 11, slot: 1 },
  { workers: 12, slot: 0 },
  { workers: 12, slot: 1 },
  { workers: 12, slot: 2 },
  { workers: 12, slot: 3 },
  { workers: 12, slot: 4 },
  { workers: 18, slot: 1 },
])(
  "returns from a plaza break to Workshop slot $slot with $workers workers",
  ({ workers, slot }) => {
    const crew: NavIntent[] = Array.from({ length: workers }, (_, index) => ({
      id: `worker-${index}`,
      area: "workshop",
      rest: "working",
    }));
    const worker = crew[slot];
    const station = workshopSlots[slot];
    const plaza = layout.graph.nodes.filter(({ kind }) => kind === "plaza");
    const breakIndex = plaza.findIndex(({ id }) => id === "plaza:ne");
    const breakStop = plaza[breakIndex];
    if (!breakStop) throw new Error("Missing northeast plaza bay");
    const onBreak: NavIntent[] = crew.map((intent) =>
      intent === worker
        ? { ...intent, rest: "idle", breakSpot: { kind: "plaza", index: breakIndex } }
        : intent,
    );

    for (const lane of [0, 0.3]) {
      const navigator = createNavigator({ layout, lane });
      navigator.sync(crew, { place: true });
      navigator.tick(0);
      const returning = navigator.get(worker.id);
      if (!returning) throw new Error(`Missing Workshop worker at ${station.id}`);
      expect(returning).toMatchObject({ x: station.x, z: station.z, slotId: station.id });
      navigator.sync(onBreak);
      expect(returning.onTheWay).toBe(true);
      let now = 0;
      while (returning.onTheWay && now < 60_000) {
        now += 5;
        navigator.tick(now);
      }
      expect(returning).toMatchObject({
        x: breakStop.x,
        z: breakStop.z,
        slotId: station.id,
        onTheWay: false,
        state: "idle",
      });

      let queueIndex = 0;
      const occupied = navigator
        .list()
        .filter((person) => person !== returning)
        .map((person) => {
          const { x, z, queued, slotId, onTheWay } = person;
          expect(onTheWay).toBe(false);
          return {
            person,
            stop: { x, z, queued, slotId },
            label: queued ? `queue index ${queueIndex++} at (${x}, ${z})` : slotId,
            closest: Infinity,
            atMs: 0,
          };
        });
      expect(queueIndex).toBe(workers - workshopSlots.length);
      expect(new Set(occupied.map(({ stop }) => `${stop.x},${stop.z}`)).size).toBe(workers - 1);
      const occupiedSlots = occupied
        .filter(({ stop }) => !stop.queued)
        .map(({ stop }) => stop.slotId);
      expect(new Set(occupiedSlots)).toEqual(
        new Set(workshopSlots.filter(({ id }) => id !== station.id).map(({ id }) => id)),
      );

      navigator.sync(crew);
      expect(returning.onTheWay).toBe(true);
      const deadline = now + 60_000;
      while (returning.onTheWay && now < deadline) {
        now += 5;
        navigator.tick(now);
        for (const other of occupied) {
          const distance = Math.hypot(returning.x - other.person.x, returning.z - other.person.z);
          if (distance < other.closest) {
            other.closest = distance;
            other.atMs = now;
          }
        }
      }
      expect(returning).toMatchObject({
        x: station.x,
        z: station.z,
        slotId: station.id,
        onTheWay: false,
        state: "working",
      });
      for (const { person, stop } of occupied)
        expect(person).toMatchObject({ ...stop, onTheWay: false });
      expect
        .soft(
          occupied
            .filter(({ closest }) => closest < 0.7)
            .map(({ label, closest, atMs }) => `${label}: ${closest.toFixed(3)} m at ${atMs} ms`),
          `lane ${lane} keeps 0.70 m clearance from occupied positions`,
        )
        .toEqual([]);
    }
  },
);

it.each([
  { origin: "Review", destination: "Dispatch", workers: 6, queued: 1, eastVisitor: false },
  { origin: "Review", destination: "Dispatch", workers: 12, queued: 7, eastVisitor: false },
  { origin: "Review", destination: "Dispatch", workers: 18, queued: 13, eastVisitor: false },
  {
    origin: "Review",
    destination: "the northeast plaza",
    workers: 4,
    queued: 0,
    eastVisitor: false,
  },
  {
    origin: "Review",
    destination: "the northeast plaza with an east plaza visitor",
    workers: 4,
    queued: 0,
    eastVisitor: true,
  },
  {
    origin: "the plaza center",
    destination: "the northeast plaza with an east plaza visitor",
    workers: 4,
    queued: 0,
    eastVisitor: true,
  },
])(
  "walks both ways between $origin and $destination clear of occupied stops ($workers Workshop workers)",
  ({ origin, destination, workers, queued, eastVisitor }) => {
    const crew: NavIntent[] = Array.from({ length: workers }, (_, i) => ({
      id: `worker-${i}`,
      area: "workshop",
      rest: "working",
    }));
    const plaza = layout.graph.nodes.filter(({ kind }) => kind === "plaza");
    const center = plaza.findIndex(({ id }) => id === layout.plazaNodeId);
    const ne = plaza.findIndex(({ id }) => id === "plaza:ne");
    const east = plaza.findIndex(({ id }) => id === "plaza:e");
    const review = layout.slots.find(({ id }) => id === "review:0");
    const dispatch = layout.slots.find(({ id }) => id === "dispatch:0");
    if (!review || !dispatch || ne < 0 || center < 0)
      throw new Error("Missing Review, Dispatch or plaza destination");
    if (eastVisitor) {
      if (east < 0) throw new Error("Missing east plaza stop");
      crew.push({
        id: "east plaza visitor",
        area: null,
        rest: "idle",
        breakSpot: { kind: "plaza", index: east },
      });
    }
    const startsAtCenter = origin === "the plaza center";
    const start = startsAtCenter ? plaza[center] : review;
    const startSlot = startsAtCenter ? null : review.id;
    const traveler: NavIntent = startsAtCenter
      ? { id: "traveler", area: null, rest: "idle", breakSpot: { kind: "plaza", index: center } }
      : { id: "traveler", area: review.areaId, rest: "working" };
    const outbound: NavIntent =
      destination === "Dispatch"
        ? { ...traveler, area: dispatch.areaId }
        : { ...traveler, rest: "idle", breakSpot: { kind: "plaza", index: ne } };
    const target = outbound.breakSpot ? plaza[ne] : dispatch;
    for (const lane of [0, 0.3]) {
      const navigator = createNavigator({ layout, lane });
      navigator.sync([...crew, traveler], { place: true });
      navigator.tick(0);
      const walker = navigator.get(traveler.id);
      if (!walker) throw new Error(`Missing traveler at ${origin}`);
      expect(walker).toMatchObject({
        slotId: startSlot,
        x: start.x,
        z: start.z,
        onTheWay: false,
        state: traveler.rest,
      });
      if (eastVisitor) {
        const { x, z } = plaza[east];
        expect(navigator.get("east plaza visitor")).toMatchObject({
          x,
          z,
          state: "idle",
          onTheWay: false,
        });
      }
      let nextQueueIndex = 0;
      const blockers = crew.map(({ id }) => {
        const worker = navigator.get(id);
        if (!worker) throw new Error(`Missing Workshop ${id}`);
        const { x, z, slotId, queued } = worker;
        expect(worker.onTheWay).toBe(false);
        return {
          worker,
          stop: { x, z, slotId, queued },
          queueIndex: queued ? nextQueueIndex++ : undefined,
        };
      });
      expect(blockers.filter(({ stop }) => stop.queued)).toHaveLength(queued);
      let now = 0;
      for (const [from, to, intent, arrival, slotId] of [
        [origin, destination, outbound, target, outbound.breakSpot ? startSlot : dispatch.id],
        [destination, origin, traveler, start, startSlot],
      ] as const) {
        const trip = `${from} → ${to} with lane ${lane}`;
        navigator.sync([...crew, intent]);
        expect.soft(walker.onTheWay, trip).toBe(true);
        const closest = blockers.map(() => ({ distance: Infinity, atMs: 0 }));
        const deadline = now + 60_000;
        while (walker.onTheWay && now < deadline) {
          now += 5;
          navigator.tick(now);
          for (const [index, { worker }] of blockers.entries()) {
            const distance = Math.hypot(walker.x - worker.x, walker.z - worker.z);
            if (distance < closest[index].distance) closest[index] = { distance, atMs: now };
          }
        }
        expect.soft(walker, trip).toMatchObject({
          x: arrival.x,
          z: arrival.z,
          slotId,
          onTheWay: false,
          state: intent.rest,
        });
        for (const [index, { worker, stop, queueIndex }] of blockers.entries()) {
          expect.soft(worker, trip).toMatchObject({ ...stop, onTheWay: false });
          const { distance, atMs } = closest[index];
          const place =
            stop.slotId ??
            `${queueIndex === undefined ? "" : `queue index ${queueIndex} `}${worker.id} at (${stop.x}, ${stop.z})`;
          expect
            .soft(distance, `${trip}, passing ${place} at ${atMs} ms`)
            .toBeGreaterThanOrEqual(0.7);
        }
      }
    }
  },
);
