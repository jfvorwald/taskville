import { Box2, Box3, BoxGeometry, Mesh, Vector2, Vector3 } from "three";
import { describe, expect, it } from "vitest";
import { agentScale } from "../../../../src/city/agents/scale.ts";
import { type CrewClock, collapseCrew } from "../../../../src/city/crew/subagents/crew.ts";
import { HELPER_SCALE } from "../../../../src/city/crew/subagents/generation.ts";
import {
  FADE_MS,
  HAND_OVER_MS,
  RETURN_MS,
  type SubagentPhase,
  subagentFrame,
  WALK_OUT_MS,
} from "../../../../src/city/crew/subagents/lifecycle.ts";
import {
  CrewFormation,
  clearOfParent,
  doorRadius,
  drawnAside,
  groundSpot,
  handoverRadius,
  markerSpot,
  reachOf,
  type Spot,
  workSpot,
} from "../../../../src/city/crew/subagents/spots.ts";
import { createCrewTracker } from "../../../../src/city/crew/subagents/tracker.ts";
import {
  buildCityLayout,
  CITY_CAMERA,
  fitZoom,
  projectToScreen,
} from "../../../../src/city/layout/index.ts";
import { createNavigator, type NavIntent } from "../../../../src/city/movement/navigator.ts";
import type { Agent } from "../../../../src/data/domain.ts";
import { standingBody } from "./robotBody.ts";

const PIP_BODY = standingBody("pip");
/**
 * The room `spots.ts` keeps free on the ground for a helper, at its drawn scale: the block
 * figure it was laid out for. Pip's boots need about 0.7 m, so helpers still step into each other
 * and their parent at the door. New routes for that are M11.16 (#583).
 */
const ROOM = new BoxGeometry(0.58, 1.07, 0.26).translate(0, 0.535, 0);

// Where a family stands around its parent (ARCHITECTURE 2.9: the bots stand in front of the
// parent, a "+N crew" marker stands by them). In the parent's frame, +z is the front.

interface Point {
  x: number;
  z: number;
}

const at = (angle: number, radius: number): Point => ({
  x: Math.sin(angle) * radius,
  z: Math.cos(angle) * radius,
});
const gap = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.z - b.z);
const row = (start: number) => Array.from({ length: 7 }, (_, i) => workSpot(start + i, 1));

function worldSpot(parent: Point, { angle, radius }: Spot) {
  const offset = at(angle, radius);
  return { x: parent.x + offset.x, z: parent.z + offset.z, angle };
}

function helperAt(index: number, parent: Point, reach = reachOf(0)) {
  return worldSpot(parent, workSpot(index, reach, parent));
}

describe("workSpot (the arc)", () => {
  it("reserves places ahead of the parent and on both sides", () => {
    const places = row(0).map(({ angle, radius }) => at(angle, radius));
    expect(places.every(({ z }) => z >= 0)).toBe(true);
    expect(places.some(({ x }) => x < 0)).toBe(true);
    expect(places.some(({ x }) => x > 0)).toBe(true);
    expect(places.some(({ x, z }) => Math.abs(x) < z)).toBe(true);
  });

  it("pairs the first row's angles on either side of one direct-forward slot", () => {
    const angles = row(0).map(({ angle }) => angle);
    expect(angles.filter((angle) => angle === 0)).toHaveLength(1);
    const left = angles
      .filter((angle) => angle < 0)
      .map((angle) => -angle)
      .sort((a, b) => a - b);
    const right = angles.filter((angle) => angle > 0).sort((a, b) => a - b);
    expect(left).toHaveLength(right.length);
    for (const [index, angle] of left.entries()) {
      expect.soft(angle, `angle pair ${index + 1} from the center`).toBeCloseTo(right[index], 10);
    }
  });

  it("gives the first seven bots repeatable places and preserves the first helper's radius", () => {
    const spots = row(0);
    expect(new Set(spots.map(({ angle, radius }) => `${angle}/${radius}`)).size).toBe(7);
    expect(row(0)).toEqual(spots);
    expect(workSpot(0, 1).radius).toBe(1.5);
  });

  it("keeps every bot of the first three rows apart in the expanded crew", () => {
    const places = Array.from({ length: 21 }, (_, i) => {
      const { angle, radius } = workSpot(i, 1);
      return at(angle, radius);
    });
    for (const [i, place] of places.entries()) {
      for (const [j, other] of places.entries()) {
        if (j <= i) continue;
        expect.soft(gap(place, other), `helpers ${i} and ${j}`).toBeGreaterThan(0.5);
      }
    }
  });

  it.each([
    ["default crew", 0, 3],
    ["remaining helpers in the first expanded row", 3, 7],
    ["second and third expanded rows", 7, 21],
  ] as const)("keeps the %s on the ground and clear of plaza stops", (_label, first, end) => {
    const { bounds, slots, graph } = buildCityLayout();
    const plaza = graph.nodes.filter(({ kind }) => kind === "plaza");
    const body = new Mesh(ROOM);
    body.scale.setScalar(HELPER_SCALE);
    const bodyBounds = new Box3();
    const outside: string[] = [];
    const nearPlaza: string[] = [];
    for (let index = first; index < end; index++) {
      for (const parent of slots) {
        const helper = helperAt(index, parent);
        body.position.set(helper.x, 0, helper.z);
        body.rotation.y = helper.angle;
        bodyBounds.setFromObject(body, true);
        const label = `${parent.id} helper ${index}`;
        const edge = Math.min(
          bodyBounds.min.x - bounds.minX,
          bounds.maxX - bodyBounds.max.x,
          bodyBounds.min.z - bounds.minZ,
          bounds.maxZ - bodyBounds.max.z,
        );
        if (edge < 0) {
          outside.push(
            `${label} (${helper.x.toFixed(3)}, ${helper.z.toFixed(3)}): body ${(-edge).toFixed(3)} m beyond ground`,
          );
        }
        for (const stop of plaza) {
          const distance = gap(helper, stop);
          if (distance < 0.7) nearPlaza.push(`${label} / ${stop.id}: ${distance.toFixed(3)} m`);
        }
      }
    }
    expect.soft(outside, "rotated helper bodies fit on the ground").toEqual([]);
    expect.soft(nearPlaza, "plaza stop clearance of at least 0.7 m").toEqual([]);
  });

  it("keeps all 21 helper places apart for each workstation parent", () => {
    const conflicts: string[] = [];
    for (const parent of buildCityLayout().slots) {
      const helpers = Array.from({ length: 21 }, (_, index) => helperAt(index, parent));
      for (const [i, first] of helpers.entries()) {
        for (let j = i + 1; j < helpers.length; j++) {
          const distance = gap(first, helpers[j]);
          if (distance <= 0.5) {
            conflicts.push(`${parent.id} helpers ${i} and ${j}: ${distance.toFixed(3)} m`);
          }
        }
      }
    }
    expect(conflicts).toEqual([]);
  });

  it("fits all 21 expanded helpers around a parent on the outer streets", () => {
    const { bounds, graph } = buildCityLayout();
    const street = graph.nodes.filter(({ kind }) => kind === "street" || kind === "junction");
    const xs = street.map(({ x }) => x);
    const zs = street.map(({ z }) => z);
    const west = Math.min(...xs);
    const east = Math.max(...xs);
    const north = Math.min(...zs);
    const south = Math.max(...zs);
    const outer = street.filter(
      ({ x, z }) => x === west || x === east || z === north || z === south,
    );
    const [from, to] = outer
      .filter(({ z }) => z === south)
      .sort((a, b) => a.x - b.x)
      .slice(-2);
    if (!from || !to) throw new Error("Missing the last two nodes on the south street");
    expect(
      graph.edges.some(
        (edge) =>
          (edge.from === from.id && edge.to === to.id) ||
          (edge.from === to.id && edge.to === from.id),
      ),
    ).toBe(true);
    const parents = [
      ...outer,
      ...[0.25, 0.5, 0.75].map((fraction) => ({
        id: `${from.id} toward ${to.id} at ${fraction}`,
        x: from.x + (to.x - from.x) * fraction,
        z: from.z + (to.z - from.z) * fraction,
      })),
    ];
    const body = new Mesh(ROOM);
    body.scale.setScalar(HELPER_SCALE);
    const bodyBounds = new Box3();
    const minParentGap = doorRadius(reachOf(0));
    const outside: string[] = [];
    const nearParent: string[] = [];
    const conflicts: string[] = [];
    for (const parent of parents) {
      const helpers = Array.from({ length: 21 }, (_, index) => helperAt(index, parent));
      const pairs: string[] = [];
      for (const [i, helper] of helpers.entries()) {
        body.position.set(helper.x, 0, helper.z);
        body.rotation.y = helper.angle;
        bodyBounds.setFromObject(body, true);
        const edge = Math.min(
          bodyBounds.min.x - bounds.minX,
          bounds.maxX - bodyBounds.max.x,
          bodyBounds.min.z - bounds.minZ,
          bounds.maxZ - bodyBounds.max.z,
        );
        if (edge < 0)
          outside.push(`${parent.id} helper ${i}: ${(-edge).toFixed(3)} m beyond ground`);
        const parentGap = gap(helper, parent);
        if (parentGap < minParentGap)
          nearParent.push(`${parent.id} helper ${i}: ${parentGap.toFixed(3)} m`);
        for (let j = i + 1; j < helpers.length; j++) {
          const distance = gap(helper, helpers[j]);
          if (distance <= 0.5) pairs.push(`${i}/${j} ${distance.toFixed(3)} m`);
        }
      }
      if (pairs.length > 0) {
        conflicts.push(
          `${parent.id}: ${pairs.length} close pairs, first ${pairs.slice(0, 5).join(", ")}`,
        );
      }
    }
    expect.soft(outside, "rotated helper bodies fit on the ground").toEqual([]);
    expect.soft(nearParent, `helpers clear the parent by at least ${minParentGap} m`).toEqual([]);
    expect
      .soft(
        conflicts,
        `helper pairs stay more than 0.5 m apart at ${parents.length} street positions`,
      )
      .toEqual([]);
  });

  it("keeps the first three helpers clear of the other occupied Workshop slots", () => {
    const slots = buildCityLayout().slots.filter(({ areaId }) => areaId === "workshop");
    expect(slots.length).toBeGreaterThan(1);
    for (const parent of slots) {
      for (let index = 0; index < 3; index++) {
        const helper = helperAt(index, parent);
        for (const worker of slots) {
          if (worker === parent) continue;
          expect
            .soft(gap(helper, worker), `${parent.id} helper ${index} to worker at ${worker.id}`)
            .toBeGreaterThanOrEqual(0.7);
        }
      }
    }
  });

  it("keeps the first seven helpers clear of helpers at every other Workshop slot", () => {
    const crews = buildCityLayout()
      .slots.filter(({ areaId }) => areaId === "workshop")
      .map((parent) => ({
        id: parent.id,
        helpers: Array.from({ length: 7 }, (_, index) => helperAt(index, parent)),
      }));
    expect(crews.length).toBeGreaterThan(1);
    const conflicts: string[] = [];
    for (const [index, a] of crews.entries()) {
      for (const b of crews.slice(index + 1)) {
        for (const [i, first] of a.helpers.entries()) {
          for (const [j, second] of b.helpers.entries()) {
            const distance = gap(first, second);
            if (distance <= 0.5) {
              conflicts.push(`${a.id} helper ${i} / ${b.id} helper ${j}: ${distance.toFixed(3)} m`);
            }
          }
        }
      }
    }
    expect(conflicts).toEqual([]);
  });

  it("starts a second row behind the first when the arc is full, on the same angles", () => {
    const byDirection = (a: ReturnType<typeof workSpot>, b: ReturnType<typeof workSpot>) =>
      a.angle - b.angle || a.radius - b.radius;
    const first = row(0).sort(byDirection);
    const second = row(7).sort(byDirection);
    expect(second.map(({ angle }) => angle)).toEqual(first.map(({ angle }) => angle));
    for (const [i, spot] of second.entries()) {
      expect(spot.radius, `direction ${spot.angle}`).toBeGreaterThan(first[i].radius);
    }
    const next = workSpot(14, 1);
    const sameDirection = second.filter(({ angle }) => angle === next.angle);
    expect(sameDirection.length).toBeGreaterThan(0);
    expect(next.radius).toBeGreaterThan(Math.max(...sameDirection.map(({ radius }) => radius)));
  });

  it("scales every distance with the reach of the parent", () => {
    for (let i = 0; i < 14; i++) {
      expect(workSpot(i, 0.5).radius).toBeCloseTo(workSpot(i, 1).radius * 0.5, 10);
      expect(workSpot(i, 0.5).angle).toBe(workSpot(i, 1).angle);
    }
  });
});

describe("workSpot at constrained street anchors", () => {
  const layout = buildCityLayout();
  const { areas, bounds, graph } = layout;
  const { nodes, edges } = graph;
  const streetPoint = (x: number, z: number) => {
    const node = nodes.find(
      (node) =>
        (node.kind === "street" || node.kind === "junction") && node.x === x && node.z === z,
    );
    if (!node) throw new Error(`Missing street point (${x}, ${z})`);
    return node;
  };
  const junctions = nodes.filter(({ kind }) => kind === "junction");
  const xs = junctions.map(({ x }) => x);
  const zs = junctions.map(({ z }) => z);
  const corners = junctions.filter(
    ({ x, z }) =>
      (x === Math.min(...xs) || x === Math.max(...xs)) &&
      (z === Math.min(...zs) || z === Math.max(...zs)),
  );
  const childAnchors = corners.flatMap((corner) =>
    new CrewFormation().at(corner, reachOf(0), 3).map((spot, i) => {
      const child = worldSpot(corner, spot);
      return {
        ...child,
        id: `${corner.id} child ${i} (${child.x.toFixed(3)}, ${child.z.toFixed(3)})`,
      };
    }),
  );

  const bypass = streetPoint(0, -6.1);
  const bypassAnchors = [
    bypass,
    ...nodes
      .filter(
        ({ id, z }) =>
          z === bypass.z &&
          edges.some(
            ({ from, to }) =>
              (from === bypass.id && to === id) || (to === bypass.id && from === id),
          ),
      )
      .map((neighbor) => ({
        id: `${bypass.id} toward ${neighbor.id}`,
        x: (bypass.x + neighbor.x) / 2,
        z: bypass.z,
      })),
  ];
  const workshop = areas.find(({ id }) => id === "workshop")?.footprint;
  if (!workshop) throw new Error("Missing Workshop footprint");
  const southStreet = [streetPoint(10, 15)];
  const viewport = { width: 1440, height: 900 };
  const zoom = fitZoom(viewport, CITY_CAMERA, layout);
  const project = (point: Point & { y: number }) => {
    const { x, y } = projectToScreen(point, zoom, viewport, CITY_CAMERA);
    return new Vector2(x, y);
  };
  const reserve = (feet: Vector2, halfWidth = 12.4, height = 46.8) =>
    new Box2(
      new Vector2(feet.x - halfWidth, feet.y - height),
      new Vector2(feet.x + halfWidth, feet.y),
    );
  const overlaps = (a: Box2, b: Box2) =>
    a.min.x < b.max.x && a.max.x > b.min.x && a.min.y < b.max.y && a.max.y > b.min.y;

  function visibleCrewPositions(count: number, finishLastAt?: number) {
    const formation = new CrewFormation();
    const ids = Array.from({ length: count }, (_, index) => `helper-${index + 1}`);
    const reach = reachOf(0);
    const footings = new Map<string, Point & { detouring: boolean }>();
    return (parent: Point, travelMs: number) => {
      const nowMs = WALK_OUT_MS + travelMs;
      const visible = ids.flatMap((id, index) => {
        const finishedAtMs =
          index === count - 1 && finishLastAt !== undefined && travelMs >= finishLastAt
            ? WALK_OUT_MS + finishLastAt
            : undefined;
        const frame = subagentFrame(
          finishedAtMs === undefined ? { startedAtMs: 0 } : { startedAtMs: 0, finishedAtMs },
          nowMs,
        );
        return frame.opacity > 0 ? [{ id, frame }] : [];
      });
      const { individual } = collapseCrew(
        visible.map(({ id }) => id),
        { nowMs },
      );
      const spots = formation.at(parent, reach, individual.length, nowMs, undefined, individual);
      return visible.map(({ id, frame }, index) => {
        // Match SubagentCrew's ground position, including its return detour across frames.
        const desired = groundSpot(spots[index], reach, frame.outward);
        const prior = footings.get(id);
        const offset =
          prior && (frame.outward < 1 || prior.detouring)
            ? formation.doorStep(parent, desired, prior, reach)
            : desired;
        const point = { x: parent.x + offset.x, z: parent.z + offset.z };
        footings.set(id, { ...point, detouring: gap(offset, desired) > 1e-8 });
        return { id, ...point, phase: frame.phase };
      });
    };
  }

  it("separates the projected bodies of nested crews at the corner anchors", () => {
    const body = new Mesh(PIP_BODY);
    const vertices = body.geometry.getAttribute("position");
    const vertex = new Vector3();
    const measure = (helper: Point & { angle: number }) => {
      body.position.set(helper.x, 0, helper.z);
      body.rotation.y = helper.angle;
      body.scale.setScalar(HELPER_SCALE);
      body.updateMatrix();
      const drawn = new Box2();
      for (let i = 0; i < vertices.count; i++) {
        vertex.fromBufferAttribute(vertices, i).applyMatrix4(body.matrix);
        drawn.expandByPoint(project(vertex));
      }
      const feet = project({ ...helper, y: 0 });
      return { drawn, feet, reserve: reserve(feet) };
    };
    const drawnConflicts: string[] = [];
    const reserveConflicts: string[] = [];
    for (const parent of childAnchors) {
      const helpers = new CrewFormation().at(parent, reachOf(1), 3);
      const bodies = [
        { name: "parent", ...measure(parent) },
        ...helpers.map((spot, index) => ({
          name: `helper ${index}`,
          ...measure(worldSpot(parent, spot)),
        })),
      ];
      for (const [index, a] of bodies.entries()) {
        for (const b of bodies.slice(index + 1)) {
          const dx = Math.abs(a.feet.x - b.feet.x);
          const dy = Math.abs(a.feet.y - b.feet.y);
          const pair = `${parent.id}: ${a.name} / ${b.name} (${dx.toFixed(1)} × ${dy.toFixed(1)} px feet gap)`;
          if (overlaps(a.drawn, b.drawn)) drawnConflicts.push(pair);
          if (overlaps(a.reserve, b.reserve)) reserveConflicts.push(pair);
        }
      }
    }
    expect.soft(drawnConflicts, "standing robots have separate space").toEqual([]);
    expect.soft(reserveConflicts, "full-size helper envelopes have separate space").toEqual([]);
  });

  it("keeps nested helpers clear of their Courier at plaza stops", () => {
    const plaza = nodes.filter(({ kind }) => kind === "plaza");
    expect(plaza.some(({ id }) => id === layout.plazaNodeId)).toBe(true);
    const courierConflicts: string[] = [];
    const familyConflicts: string[] = [];
    for (const courier of plaza) {
      const [parentSpot] = new CrewFormation().at(courier, reachOf(0), 1);
      const parent = worldSpot(courier, parentSpot);
      const children = new CrewFormation().at(parent, reachOf(1), 2, undefined, courier);
      expect(children, courier.id).toHaveLength(2);
      const courierFeet = project({ ...courier, y: 0 });
      const courierReserve = reserve(courierFeet, 18.4, 70.8);
      const feet = children.map((spot) => project({ ...worldSpot(parent, spot), y: 0 }));
      const reserves = feet.map((point) => reserve(point));
      const parentReserve = reserve(project({ ...parent, y: 0 }));
      for (const [index, child] of reserves.entries()) {
        if (overlaps(child, courierReserve)) {
          const dx = feet[index].x - courierFeet.x;
          const dy = feet[index].y - courierFeet.y;
          courierConflicts.push(
            `${courier.id} child ${index + 1} (${dx.toFixed(1)}, ${dy.toFixed(1)} px from Courier feet)`,
          );
        }
        if (overlaps(child, parentReserve))
          familyConflicts.push(`${courier.id} child ${index + 1} / parent`);
      }
      if (overlaps(reserves[0], reserves[1])) familyConflicts.push(`${courier.id} / both children`);
    }
    expect.soft(courierConflicts, "nested helpers clear their Courier").toEqual([]);
    expect.soft(familyConflicts, "nested helpers clear their parent and sibling").toEqual([]);
  });

  it("keeps clear siblings while following and recomputes their places on seek", () => {
    const from = streetPoint(-15, 15);
    const to = streetPoint(-10, 15);
    const anchor = (fraction: number) => ({ x: from.x + (to.x - from.x) * fraction, z: from.z });
    const start = anchor(0.2);
    const next = anchor(0.27);
    const worker = layout.slots.find(({ id }) => id === "test_lab:3");
    if (!worker) throw new Error("Missing Test Lab workstation beside the route");
    const formation = new CrewFormation();
    const positions = (crew: CrewFormation, parent: Point, time: number) =>
      crew.at(parent, reachOf(0), 3, time).map((spot) => {
        const { x, z } = worldSpot(parent, spot);
        return { x, z };
      });
    const before = positions(formation, start, 1000);
    const after = positions(formation, next, 1100);
    const translated = before.map(({ x, z }) => ({ x: x + next.x - start.x, z }));
    const clear = translated.map((point) => gap(point, worker) >= 0.7);
    expect(clear).toContain(true);
    expect(clear).toContain(false);
    for (const [index, position] of after.entries()) {
      expect(
        gap(position, worker),
        `helper ${index} clears the workstation`,
      ).toBeGreaterThanOrEqual(0.7);
      if (clear[index])
        expect(gap(position, translated[index]), `helper ${index} follows the parent`).toBeCloseTo(
          0,
          8,
        );
    }
    const fresh = positions(new CrewFormation(), next, 900);
    expect(after, "following preserves history in this fixture").not.toEqual(fresh);
    expect(positions(formation, next, 900), "a backward seek rebuilds the formation").toEqual(
      fresh,
    );
  });

  it("keeps visible helpers in their clear spots when the crew marker opens", () => {
    const street = streetPoint(-10, 15);
    const start = { x: street.x - 2, z: street.z };
    const stopped = { x: street.x - 1.65, z: street.z };
    const ids = ["helper-a", "helper-b", "helper-c", "helper-d"];
    const formation = new CrewFormation();
    const sample = (parent: Point, clock: CrewClock) => {
      const { individual } = collapseCrew(ids, clock);
      const spots = formation.at(parent, reachOf(0), individual.length, clock.nowMs);
      return individual.map((id, index) => ({ id, ...worldSpot(parent, spots[index]) }));
    };

    sample(start, { nowMs: 1000 });
    const before = sample(stopped, { nowMs: 1100 });
    const after = sample(stopped, { nowMs: 1110, fannedAtMs: 1105 });
    expect(before.map(({ id }) => id)).toEqual(ids.slice(0, 3));
    expect(after.map(({ id }) => id)).toEqual(ids);
    for (const [index, helper] of after.entries()) {
      for (const sibling of after.slice(index + 1)) {
        expect.soft(gap(helper, sibling), `${helper.id} and ${sibling.id}`).toBeGreaterThan(0.5);
      }
    }
    for (const [index, helper] of before.entries()) {
      expect.soft(gap(helper, after[index]), `${helper.id} position change`).toBeCloseTo(0, 8);
    }
  });

  it("moves the same three visible working helpers continuously from Workshop to Review", () => {
    const departure = layout.slots.find(({ id }) => id === "workshop:0");
    const arrival = layout.slots.find(({ id }) => id === "review:0");
    if (!departure || !arrival) throw new Error("Missing Workshop or Review workstation");

    const parent: NavIntent = { id: "parent", area: "workshop", rest: "working" };
    const firstSeenAt = "2026-12-24T00:00:00.000Z";
    const courier: Agent = {
      id: parent.id,
      kind: "session",
      sourceId: "demo:crew",
      registered: true,
      connection: "connected",
      firstSeenAt,
      lastSeenAt: firstSeenAt,
      toolCallCount: 0,
      consecutiveToolFailures: 0,
    };
    const ids = ["helper-1", "helper-2", "helper-3"];
    const tracker = createCrewTracker();
    const [family] = tracker.sync(
      [
        courier,
        ...ids.map(
          (id): Agent => ({ ...courier, id, kind: "subagent", parentAgentId: courier.id }),
        ),
      ],
      0,
    );
    if (!family) throw new Error("Missing the Workshop family");
    expect(family.parentId).toBe(parent.id);
    const formation = new CrewFormation();
    const navigator = createNavigator({ layout });
    navigator.sync([parent], { place: true });
    navigator.tick(0);
    const walker = navigator.get(parent.id);
    if (!walker) throw new Error("Missing Workshop parent");
    expect(walker).toMatchObject({ x: departure.x, z: departure.z, slotId: departure.id });

    const workingAt = WALK_OUT_MS;
    const reach = reachOf(family.parentGeneration);
    const visiblePositions = (travelMs: number) => {
      const nowMs = workingAt + travelMs;
      const live = family.members.filter(({ id }) => tracker.frame(id, nowMs)?.opacity === 1);
      const { individual } = collapseCrew(
        live.map(({ id }) => id),
        { nowMs },
      );
      expect(individual).toEqual(ids);
      // Working bots draw at full outward radius from the parent's current world position.
      const spots = formation.at(walker, reach, individual.length, nowMs);
      return new Map(
        individual.map((id, index) => {
          expect(tracker.frame(id, nowMs)?.phase).toBe("working");
          return [id, worldSpot(walker, spots[index])];
        }),
      );
    };

    let previous = visiblePositions(0);
    let previousParent: Point = { x: walker.x, z: walker.z };
    let largestStep = { id: "", distance: 0, atMs: 0, parentStep: 0 };
    navigator.sync([{ ...parent, area: "review" }]);
    expect(walker.onTheWay).toBe(true);
    for (let atMs = 20; walker.onTheWay && atMs <= 30_000; atMs += 20) {
      navigator.tick(atMs);
      const next = visiblePositions(atMs);
      const parentStep = gap(walker, previousParent);
      for (const [id, point] of next) {
        const prior = previous.get(id);
        if (!prior) throw new Error(`Missing previous position for ${id}`);
        const distance = gap(point, prior);
        if (distance > largestStep.distance) largestStep = { id, distance, atMs, parentStep };
      }
      previous = next;
      previousParent = { x: walker.x, z: walker.z };
    }
    expect(walker).toMatchObject({
      x: arrival.x,
      z: arrival.z,
      slotId: arrival.id,
      onTheWay: false,
    });
    // Allow 10 m/s per helper for short adjustments on top of the ordinary walking pace.
    expect(
      largestStep.distance,
      `${largestStep.id} at ${largestStep.atMs} ms, parent stepped ${largestStep.parentStep.toFixed(3)} m`,
    ).toBeLessThanOrEqual(0.2);
  });

  it("hands over and fades near the Courier while walking from Security to Dispatch", () => {
    const parent: NavIntent = { id: "parent", area: "security", rest: "working" };
    const navigator = createNavigator({ layout });
    navigator.sync([parent], { place: true });
    navigator.tick(0);
    const courier = navigator.get(parent.id);
    if (!courier) throw new Error("Missing Security Courier");
    expect(courier).toMatchObject({ slotId: "security:0", onTheWay: false });

    const finishAt = 4_400;
    const positions = visibleCrewPositions(3, finishAt);
    let previous = positions(courier, 0)[2];
    expect(previous).toMatchObject({ id: "helper-3", phase: "working" });
    navigator.sync([{ ...parent, area: "dispatch" }]);
    const lastVisibleAt = finishAt + RETURN_MS + HAND_OVER_MS + FADE_MS;
    const farthest = {
      handing_over: { distance: -Infinity, atMs: 0 },
      fading: { distance: -Infinity, atMs: 0 },
    };
    let largestStep = 0;
    for (let now = 20; now < lastVisibleAt; now += 20) {
      navigator.tick(now);
      const third = positions(courier, now)[2];
      if (!third) throw new Error(`Missing third helper at ${now} ms`);
      largestStep = Math.max(largestStep, gap(third, previous));
      previous = third;
      const { phase } = third;
      if (phase !== "handing_over" && phase !== "fading") continue;
      expect(courier.onTheWay).toBe(true);
      const distance = gap(courier, third);
      if (distance > farthest[phase].distance) farthest[phase] = { distance, atMs: now };
    }
    navigator.tick(lastVisibleAt);
    expect(positions(courier, lastVisibleAt).map(({ id }) => id)).toEqual(["helper-1", "helper-2"]);
    expect.soft(largestStep, "largest helper step in 20 ms").toBeLessThanOrEqual(0.2);
    for (const [phase, { distance, atMs }] of Object.entries(farthest)) {
      expect(Number.isFinite(distance), `observed ${phase}`).toBe(true);
      expect
        .soft(distance, `${phase} at ${atMs} ms`)
        .toBeLessThanOrEqual(doorRadius(reachOf(0)) + 0.1);
    }
  });

  it("keeps a lone helper at handover distance while the Courier walks from Review to Test Lab", () => {
    const parent: NavIntent = { id: "parent", area: "review", rest: "working" };
    const navigator = createNavigator({ layout });
    navigator.sync([parent], { place: true });
    navigator.tick(0);
    const courier = navigator.get(parent.id);
    if (!courier) throw new Error("Missing Review Courier");
    expect(courier).toMatchObject({ slotId: "review:0", onTheWay: false });

    const finishAt = 8_500;
    const stepMs = 20;
    const positions = visibleCrewPositions(1, finishAt);
    expect(positions(courier, 0)).toMatchObject([{ id: "helper-1", phase: "working" }]);
    navigator.sync([{ ...parent, area: "test_lab" }]);
    expect(courier).toMatchObject({ slotId: "test_lab:0", onTheWay: true });

    const distances: number[] = [];
    const handoverEndsAt = finishAt + RETURN_MS + HAND_OVER_MS;
    for (let now = stepMs; now < handoverEndsAt; now += stepMs) {
      navigator.tick(now);
      const [helper] = positions(courier, now);
      if (helper?.phase !== "handing_over") continue;
      expect(courier.onTheWay).toBe(true);
      distances.push(gap(courier, helper));
    }
    expect(distances).toHaveLength(HAND_OVER_MS / stepMs);
    const outside = distances.filter((distance) => distance < 0.6 || distance > 0.8);
    expect(
      outside.length,
      `handover distance ranged from ${Math.min(...distances).toFixed(3)} m to ${Math.max(...distances).toFixed(3)} m`,
    ).toBe(0);
  });

  it.each([
    { destination: "workshop", occupied: 0 },
    { destination: "archives", occupied: 1 },
  ] as const)("$destination parking settles three helpers", ({ destination, occupied }) => {
    const parent: NavIntent = { id: "parent", area: "test_lab", rest: "working" };
    const workers = Array.from(
      { length: occupied },
      (_, index): NavIntent => ({ id: `worker-${index}`, area: destination, rest: "working" }),
    );
    const navigator = createNavigator({ layout });
    navigator.sync([...workers, parent], { place: true });
    navigator.tick(0);
    for (const [index, worker] of workers.entries()) {
      expect(navigator.get(worker.id)).toMatchObject({
        slotId: `${destination}:${index}`,
        onTheWay: false,
      });
    }
    const courier = navigator.get(parent.id);
    if (!courier) throw new Error("Missing Test Lab Courier");
    expect(courier).toMatchObject({ slotId: "test_lab:0", onTheWay: false });

    const positions = visibleCrewPositions(3);
    let previous = positions(courier, 0);
    navigator.sync([...workers, { ...parent, area: destination }]);
    expect(courier.onTheWay).toBe(true);
    let now = 0;
    while (courier.onTheWay && now < 30_000) {
      now += 20;
      navigator.tick(now);
      previous = positions(courier, now);
    }
    expect(courier).toMatchObject({
      slotId: `${destination}:${occupied}`,
      onTheWay: false,
      state: "working",
    });

    const settledAt = now + 5_000;
    const conflicts = new Set<string>();
    let largestStep = { id: "", distance: 0 };
    while (now < settledAt + 5_000) {
      now += 20;
      navigator.tick(now);
      const helpers = positions(courier, now);
      if (now >= settledAt) {
        expect(helpers.map(({ id, phase }) => [id, phase])).toEqual([
          ["helper-1", "working"],
          ["helper-2", "working"],
          ["helper-3", "working"],
        ]);
        const bodies = [{ id: "Courier", box: reserve(project({ ...courier, y: 0 }), 18.4, 70.8) }];
        for (const [index, helper] of helpers.entries()) {
          const distance = gap(helper, previous[index]);
          if (distance > largestStep.distance) largestStep = { id: helper.id, distance };
          const box = reserve(project({ ...helper, y: 0 }));
          for (const other of bodies) {
            if (overlaps(box, other.box)) conflicts.add(`${helper.id} / ${other.id}`);
          }
          bodies.push({ id: helper.id, box });
        }
      }
      previous = helpers;
    }
    expect
      .soft(largestStep.distance, `${largestStep.id} step 5–10 seconds after parking`)
      .toBeLessThanOrEqual(0.01);
    expect.soft([...conflicts], "overlapping projected silhouettes after parking").toEqual([]);
  });

  it("keeps one working helper steady on an Archives arrival and departure", () => {
    const slot = layout.slots.find(({ id }) => id === "archives:2");
    const plaza = nodes.filter(({ kind }) => kind === "plaza");
    const nw = plaza.findIndex(({ id }) => id === "plaza:nw");
    if (!slot || nw < 0) throw new Error("Missing the Archives stop or northwest plaza bay");
    const parent: NavIntent = { id: "parent", area: "archives", rest: "working" };
    const onBreak: NavIntent = { ...parent, rest: "idle", breakSpot: { kind: "plaza", index: nw } };
    const workers: NavIntent[] = [
      { ...parent, id: "archives-worker-a" },
      { ...parent, id: "archives-worker-b" },
    ];
    const navigator = createNavigator({ layout });
    navigator.sync([...workers, onBreak], { place: true });
    navigator.tick(0);
    const walker = navigator.get(parent.id);
    if (!walker) throw new Error("Missing Archives parent");
    const { x, z } = plaza[nw];
    expect(walker).toMatchObject({ x, z, slotId: slot.id, onTheWay: false });

    const formation = new CrewFormation();
    let now = 0;
    let previousParent: Point = { x: walker.x, z: walker.z };
    let previousHelper = worldSpot(walker, formation.at(walker, reachOf(0), 1, now)[0]);
    for (const [name, intent, destination] of [
      ["arrival", parent, slot],
      ["departure", onBreak, plaza[nw]],
    ] as const) {
      navigator.sync([...workers, intent]);
      expect(walker.onTheWay, name).toBe(true);
      const deadline = now + 15_000;
      let largestJump = { distance: 0, atMs: now, parentStep: 0 };
      let largestStep = 0;
      while (walker.onTheWay && now < deadline) {
        now += 20;
        navigator.tick(now);
        const helper = worldSpot(walker, formation.at(walker, reachOf(0), 1, now)[0]);
        const parentStep = gap(walker, previousParent);
        const distance = gap(helper, {
          x: previousHelper.x + walker.x - previousParent.x,
          z: previousHelper.z + walker.z - previousParent.z,
        });
        if (distance > largestJump.distance) largestJump = { distance, parentStep, atMs: now };
        largestStep = Math.max(largestStep, parentStep);
        previousHelper = helper;
        previousParent = { x: walker.x, z: walker.z };
      }
      expect
        .soft(walker, name)
        .toMatchObject({ x: destination.x, z: destination.z, onTheWay: false });
      expect(largestStep, `${name} uses small walking steps`).toBeLessThanOrEqual(0.1);
      expect
        .soft(
          largestJump.distance,
          `${name} at ${largestJump.atMs} ms, parent stepped ${largestJump.parentStep.toFixed(3)} m`,
        )
        .toBeLessThanOrEqual(0.7);
    }
  });

  it.each([
    {
      name: "three second-generation siblings at corner child anchors",
      anchors: childAnchors,
      generation: 2,
      count: 3,
    },
    {
      name: "21 helpers on the Workshop bypass",
      anchors: bypassAnchors,
      generation: 1,
      count: 21,
      clearsWorkshop: true,
    },
    { name: "24 helpers at the south street", anchors: southStreet, generation: 1, count: 24 },
    { name: "40 helpers at the south street", anchors: southStreet, generation: 1, count: 40 },
  ])("fits $name", ({ anchors, generation, count, clearsWorkshop }) => {
    expect(anchors.length).toBeGreaterThan(clearsWorkshop ? 1 : 0);
    const reach = reachOf(generation - 1);
    const door = doorRadius(reach);
    const siblingGap = 0.5 * reach;
    const body = new Mesh(ROOM);
    body.scale.setScalar(HELPER_SCALE);
    const box = new Box3();
    const outside: string[] = [];
    const insideDoor: string[] = [];
    const overlapsWorkshop: string[] = [];
    const crowded: string[] = [];
    for (const parent of anchors) {
      const helpers = Array.from({ length: count }, (_, i) => helperAt(i, parent, reach));
      const pairs: { i: number; j: number; distance: number }[] = [];
      for (const [i, helper] of helpers.entries()) {
        const label = `${parent.id} helper ${i}`;
        body.position.set(helper.x, 0, helper.z);
        body.rotation.y = helper.angle;
        box.setFromObject(body, true);
        const edge = Math.min(
          box.min.x - bounds.minX,
          bounds.maxX - box.max.x,
          box.min.z - bounds.minZ,
          bounds.maxZ - box.max.z,
        );
        if (edge < 0) outside.push(`${label}: ${(-edge).toFixed(3)} m beyond ground`);
        if (
          clearsWorkshop &&
          box.max.x > workshop.cx - workshop.halfX &&
          box.min.x < workshop.cx + workshop.halfX &&
          box.max.z > workshop.cz - workshop.halfZ &&
          box.min.z < workshop.cz + workshop.halfZ
        )
          overlapsWorkshop.push(label);
        const parentGap = gap(helper, parent);
        if (parentGap < door) insideDoor.push(`${label}: ${parentGap.toFixed(3)} m from parent`);
        for (let j = i + 1; j < helpers.length; j++) {
          const distance = gap(helper, helpers[j]);
          if (distance <= siblingGap) pairs.push({ i, j, distance });
        }
      }
      if (pairs.length > 0) {
        const closest = pairs
          .sort((a, b) => a.distance - b.distance)
          .slice(0, 5)
          .map(({ i, j, distance }) => `${i}/${j} ${distance.toFixed(3)} m`);
        crowded.push(`${parent.id}: ${pairs.length} close pairs, closest ${closest.join(", ")}`);
      }
    }
    expect.soft(outside, "rotated helper bodies fit on the ground").toEqual([]);
    expect.soft(overlapsWorkshop, "helper bodies clear the Workshop footprint").toEqual([]);
    expect.soft(insideDoor, `helpers stand at least ${door} m from their parent`).toEqual([]);
    expect.soft(crowded, `sibling pairs stay more than ${siblingGap} m apart`).toEqual([]);
  });
});

describe("helpers coming home to one door", () => {
  const STEP_MS = 20;
  const FIRST_FINISH_MS = WALK_OUT_MS + 500;
  const GONE_MS = RETURN_MS + HAND_OVER_MS + FADE_MS;
  const EPSILON = 1e-9;
  const layout = buildCityLayout();
  const center = layout.graph.nodes.find(({ id }) => id === layout.plazaNodeId);
  if (!center) throw new Error("Missing the plaza center");
  const places = [
    ...layout.slots,
    ...layout.graph.nodes.filter(({ kind }) => kind === "plaza" || kind === "break"),
  ];

  const body = new Box3();
  ROOM.computeBoundingBox();
  if (!ROOM.boundingBox) throw new Error("Geometry without bounds");
  body.union(ROOM.boundingBox);
  const HALF_WIDTH = Math.max(-body.min.x, body.max.x);
  const HALF_DEPTH = Math.max(-body.min.z, body.max.z);

  interface Body extends Point {
    heading: number;
    scale: number;
  }

  const corners = ({ x, z, heading, scale }: Body) => {
    const forward = at(heading, HALF_DEPTH * scale);
    const right = at(heading + Math.PI / 2, HALF_WIDTH * scale);
    return [
      [1, 1],
      [1, -1],
      [-1, -1],
      [-1, 1],
    ].map(([r, f]) => ({
      x: x + r * right.x + f * forward.x,
      z: z + r * right.z + f * forward.z,
    }));
  };

  const toEdge = (point: Point, from: Point, to: Point) => {
    const dx = to.x - from.x;
    const dz = to.z - from.z;
    const t = Math.max(
      0,
      Math.min(1, ((point.x - from.x) * dx + (point.z - from.z) * dz) / (dx * dx + dz * dz)),
    );
    return gap(point, { x: from.x + t * dx, z: from.z + t * dz });
  };

  /** The clear ground between two turned bodies. Negative is how far they cut into each other. */
  function bodyGap(a: Body, b: Body): number {
    const first = corners(a);
    const second = corners(b);
    let depth = Infinity;
    let apart = false;
    for (const heading of [
      a.heading,
      a.heading + Math.PI / 2,
      b.heading,
      b.heading + Math.PI / 2,
    ]) {
      const axis = at(heading, 1);
      const project = (points: Point[]) => points.map(({ x, z }) => x * axis.x + z * axis.z);
      const p = project(first);
      const q = project(second);
      const overlap = Math.min(Math.max(...p) - Math.min(...q), Math.max(...q) - Math.min(...p));
      if (overlap <= 0) apart = true;
      depth = Math.min(depth, overlap);
    }
    if (!apart) return -depth;
    return Math.min(
      ...[
        [first, second],
        [second, first],
      ].flatMap(([points, edges]) =>
        points.flatMap((point) => edges.map((from, i) => toEdge(point, from, edges[(i + 1) % 4]))),
      ),
    );
  }

  /** From a point to the nearest part of a body; zero when the body covers it. */
  function reachTo(point: Point, body: Body): number {
    const forward = at(body.heading, 1);
    const right = at(body.heading + Math.PI / 2, 1);
    const dx = point.x - body.x;
    const dz = point.z - body.z;
    return Math.hypot(
      Math.max(0, Math.abs(dx * right.x + dz * right.z) - HALF_WIDTH * body.scale),
      Math.max(0, Math.abs(dx * forward.x + dz * forward.z) - HALF_DEPTH * body.scale),
    );
  }

  // A block agent may face any way, so it gets the circle its body turns within.
  const BLOCK_RADIUS = Math.hypot(HALF_WIDTH, HALF_DEPTH) * agentScale("session");

  interface Visit {
    startedAtMs: number;
    finishedAtMs: number;
  }

  const scenarios: { name: string; visit: (index: number, count: number) => Visit }[] = [
    { name: "together", visit: () => ({ startedAtMs: 0, finishedAtMs: FIRST_FINISH_MS }) },
    {
      name: "first to last",
      visit: (index) => ({ startedAtMs: 0, finishedAtMs: FIRST_FINISH_MS + index * 400 }),
    },
    {
      name: "last to first",
      visit: (index, count) => ({
        startedAtMs: 0,
        finishedAtMs: FIRST_FINISH_MS + (count - 1 - index) * 400,
      }),
    },
    {
      // Later helpers set out while earlier ones come home, and turn back before arriving.
      name: "joining",
      visit: (index) => ({
        startedAtMs: index * 700,
        finishedAtMs: FIRST_FINISH_MS + index * 300,
      }),
    },
  ];

  /** Runs one family through SubagentCrew's ground position, frame by frame. */
  function comeHome(
    parent: Point,
    parentGeneration: number,
    count: number,
    { visit }: (typeof scenarios)[number],
    others: readonly (Point & { id: string })[] = [],
  ): string[] {
    const reach = reachOf(parentGeneration);
    const scale = HELPER_SCALE;
    const parentRadius =
      parentGeneration === 0 ? BLOCK_RADIUS : Math.hypot(HALF_WIDTH, HALF_DEPTH) * HELPER_SCALE;
    const formation = new CrewFormation();
    const visits = Array.from({ length: count }, (_, index) => ({
      id: `helper ${index + 1}`,
      ...visit(index, count),
    }));
    const footings = new Map<string, Point & { detouring: boolean }>();
    const last = new Map<string, Point>();
    const assigned = new Map<string, string>();
    const handedOver = new Set<string>();
    const worst = new Map<string, number>();
    const fail = (what: string, amount: number) => {
      if (amount > (worst.get(what) ?? -Infinity)) worst.set(what, amount);
    };
    const end = Math.max(...visits.map(({ finishedAtMs }) => finishedAtMs)) + GONE_MS;

    for (let nowMs = 0; nowMs < end; nowMs += STEP_MS) {
      const live = visits.flatMap(({ id, startedAtMs, finishedAtMs }) => {
        if (nowMs < startedAtMs) return [];
        const frame = subagentFrame(
          nowMs < finishedAtMs ? { startedAtMs } : { startedAtMs, finishedAtMs },
          nowMs,
        );
        return frame.phase === "gone" ? [] : [{ id, frame }];
      });
      const ids = live.map(({ id }) => id);
      const spots = formation.at(parent, reach, ids.length, nowMs, undefined, ids);
      const drawn: (Body & { id: string; phase: SubagentPhase })[] = [];
      for (const [index, { id, frame }] of live.entries()) {
        const spot = spots[index];
        const desired = groundSpot(spot, reach, frame.outward, spot.handAngle);
        const prior = footings.get(id);
        const planned =
          prior && (frame.outward < 1 || prior.detouring)
            ? formation.doorStep(parent, desired, prior, reach)
            : desired;
        footings.set(id, {
          x: parent.x + planned.x,
          z: parent.z + planned.z,
          detouring: gap(planned, desired) > 1e-8,
        });
        const offset = drawnAside(planned, desired, parentGeneration, spot);
        const point = { x: parent.x + offset.x, z: parent.z + offset.z };
        const homeward = ["returning", "handing_over", "fading"].includes(frame.phase);
        const heading = homeward ? desired.angle + Math.PI : desired.angle;
        drawn.push({ id, phase: frame.phase, heading, scale, ...point });

        const place = JSON.stringify(spot);
        if ((assigned.get(id) ?? place) !== place) fail(`${id} was given another place`, 0);
        assigned.set(id, place);
        const before = last.get(id);
        if (before && gap(before, point) > 0.2) fail(`${id} jumped (m)`, gap(before, point));
        last.set(id, point);
      }
      if (nowMs < FIRST_FINISH_MS) continue;
      for (const [index, helper] of drawn.entries()) {
        const fromParent = gap(helper, parent);
        const toParent = reachTo(parent, helper);
        if (toParent < parentRadius)
          fail(`${helper.id} cuts into the parent (m)`, parentRadius - toParent);
        for (const other of others) {
          const into = BLOCK_RADIUS - reachTo(other, helper);
          if (into > 0) fail(`${helper.id} cuts into ${other.id} (m)`, into);
        }
        if (helper.phase === "handing_over" || helper.phase === "fading") {
          handedOver.add(helper.id);
          if (fromParent > (spots[index]?.hand ?? handoverRadius(parentGeneration)) + EPSILON)
            fail(`${helper.id} handed over from too far (m)`, fromParent);
        }
        for (const other of drawn.slice(index + 1)) {
          const between = bodyGap(helper, other);
          if (between <= 0) fail(`${helper.id} and ${other.id} overlap (m)`, -between);
        }
      }
    }
    for (const { id } of visits) if (!handedOver.has(id)) fail(`${id} never handed over`, 0);
    return [...worst].map(([what, amount]) => `${what} ${amount.toFixed(3)}`);
  }

  it.each([
    { name: "a block agent", parentGeneration: 0, parents: places },
    { name: "a subagent", parentGeneration: 1, parents: [center] },
  ])(
    "keeps one to six helpers of $name apart all the way through the fade",
    (family) => {
      const failures: string[] = [];
      for (const parent of family.parents) {
        for (let count = 1; count <= 6; count++) {
          for (const scenario of scenarios) {
            for (const failure of comeHome(parent, family.parentGeneration, count, scenario)) {
              failures.push(`${parent.id}, ${count} ${scenario.name}: ${failure}`);
            }
          }
        }
      }
      expect(failures.length, failures.join("\n")).toBe(0);
    },
    // Up to 78 s on GitHub's Intel Macs.
    240_000,
  );

  // The first twelve places of every line, and one more in each arm behind the last of them.
  const LINE_PLACES = 14;
  const lines = layout.areas.map(({ id, queue }) => ({
    id,
    // The navigator's rule: places are dealt to the arms in turn.
    places: Array.from({ length: LINE_PLACES }, (_, index) => {
      const arm = queue[index % queue.length];
      if (!arm) throw new Error(`No line for ${id}`);
      const x = arm.x + Math.floor(index / queue.length) * arm.step;
      return { id: `${id} place ${index + 1}`, x, z: arm.z };
    }),
  }));
  const standing = [...layout.slots, ...layout.graph.nodes.filter(({ kind }) => kind === "plaza")];

  it("keeps the helpers of someone waiting in line clear of everyone standing", () => {
    const failures: string[] = [];
    for (const line of lines) {
      for (const parent of line.places.slice(0, 12)) {
        const others = [...line.places.filter((place) => place !== parent), ...standing];
        for (let count = 1; count <= 3; count++) {
          for (const scenario of scenarios) {
            for (const failure of comeHome(parent, 0, count, scenario, others)) {
              failures.push(`${parent.id}, ${count} ${scenario.name}: ${failure}`);
            }
          }
        }
      }
    }
    expect(failures.length, failures.join("\n")).toBe(0);
  }, 120_000);
});

describe("markerSpot", () => {
  it("stands clear of the three bots a parent shows beside it", () => {
    const marker = markerSpot(1);
    for (let i = 0; i < 3; i++) {
      const s = workSpot(i, 1);
      expect(
        gap(at(marker.angle, marker.radius), at(s.angle, s.radius)),
        `bot ${i}`,
      ).toBeGreaterThan(0.5);
    }
  });

  it("scales with the reach of the parent", () => {
    expect(markerSpot(0.5).radius).toBeCloseTo(markerSpot(1).radius * 0.5, 10);
    expect(markerSpot(0.5).angle).toBe(markerSpot(1).angle);
  });
});

describe("reachOf", () => {
  it("is full for a parent that is not a subagent", () => {
    expect(reachOf(0)).toBe(1);
  });

  // M11.24: helpers of helpers are as big as any helper, so their crews take as much ground.
  it("gives the crew of a helper the same ground at every generation", () => {
    expect([1, 2, 3].map(reachOf)).toEqual([1, 1, 1]);
  });
});

describe("doorRadius", () => {
  it("is inside the first row of bots, so a bot walks out from the door to its spot", () => {
    expect(doorRadius(1)).toBeGreaterThan(0);
    expect(doorRadius(1)).toBeLessThan(Math.min(...row(0).map(({ radius }) => radius)));
  });

  it("scales with the reach of the parent", () => {
    expect(doorRadius(0.5)).toBeCloseTo(doorRadius(1) * 0.5, 10);
    expect(doorRadius(reachOf(1))).toBeLessThan(workSpot(0, reachOf(1)).radius);
  });
});

describe("the handover", () => {
  // The drawn boots on the ground, in the robot's own frame: one on each side.
  const bootsOf = (body: typeof PIP_BODY, scale: number) => {
    const p = body.getAttribute("position");
    const sides: [Point[], Point[]] = [[], []];
    for (let i = 0; i < p.count; i++) {
      if (p.getY(i) > 0.25) continue;
      sides[p.getX(i) < 0 ? 0 : 1].push({
        x: p.getX(i) * scale,
        z: p.getZ(i) * scale,
      });
    }
    return sides;
  };
  const boots = bootsOf(PIP_BODY, HELPER_SCALE);
  const placed = (boot: Point[], place: Point, heading: number): Point[] =>
    boot.map(({ x, z }) => ({
      x: place.x + x * Math.cos(heading) + z * Math.sin(heading),
      z: place.z - x * Math.sin(heading) + z * Math.cos(heading),
    }));
  /** Whether some straight line on the ground runs between the two boots. */
  const apart = (a: Point[], b: Point[]) => {
    for (let axis = 0; axis < Math.PI; axis += Math.PI / 60) {
      const along = ({ x, z }: Point) => x * Math.sin(axis) + z * Math.cos(axis);
      const [pa, pb] = [a.map(along), b.map(along)];
      if (Math.max(...pa) < Math.min(...pb) || Math.max(...pb) < Math.min(...pa)) return true;
    }
    return false;
  };

  it("keeps the drawn boots apart from every side and at every depth", () => {
    for (const boot of boots) expect(boot.length).toBeGreaterThan(20);
    for (const generation of [0, 1, 2, 3]) {
      const parent = generation === 0 ? bootsOf(standingBody("courier"), 1) : boots;
      const reach = reachOf(generation);
      for (let turn = 0; turn < 72; turn++) {
        const angle = (turn * Math.PI) / 36;
        const spot = { angle, radius: 1.5 * reach };
        const place = clearOfParent(groundSpot(spot, reach, 0), generation, spot.radius);
        const clear = parent.every((boot) =>
          boots.every((other) => apart(boot, placed(other, place, angle + Math.PI))),
        );
        expect(clear, `generation ${generation}, angle ${angle}`).toBe(true);
      }
    }
  });

  it("sets off at once, arrives when the walk ends and leaves the spot itself as it is", () => {
    const spot = { angle: 0.4, radius: 1.5 };
    const at = (outward: number) => {
      const { x, z } = clearOfParent(groundSpot(spot, 1, outward), 0, spot.radius);
      return Math.hypot(x, z);
    };
    for (let step = 0; step < 20; step++) {
      expect(at((step + 1) / 20) - at(step / 20), `step ${step}`).toBeGreaterThan(0.01);
    }
    expect(at(0)).toBeCloseTo(handoverRadius(0), 10);
    expect(at(1)).toBeCloseTo(1.5, 10);
    // A walk around something may lead past the spot.
    const far = { x: 1.4, z: 1.2 };
    for (const generation of [0, 1]) expect(clearOfParent(far, generation, 1.5)).toEqual(far);
  });
});
