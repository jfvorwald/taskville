import {
  CITY_CAMERA,
  CITY_LAYOUT,
  type Footprint,
  fitZoom,
  projectToScreen,
  type WorkstationSlot,
} from "../../layout/index.ts";
import { CREW_INDIVIDUAL_LIMIT } from "./crew.ts";
import { subagentScale } from "./generation.ts";

// Where a family stands around its parent (+z is the front). Distances are for a full-size
// parent and shrink with `reach`. The "+N crew" marker has its own spot to the side.

const FIRST_RADIUS = 1.5;
const ROW_STEP = 0.51;

const DOOR_RADIUS = 0.7;
// Leave room to round the door without cutting through the parent.
const DOOR_INNER_RADIUS = 0.61;
// A group up to this size gets ways home that never touch. In a larger crew, fanned out from
// behind its marker, the rest go straight in.
const DOOR_GROUP_LIMIT = 6;
// Centres this far apart keep two helper bodies clear whichever way each of them faces.
const WAY_CLEARANCE = 0.39;
const DOOR_TURN_STEP = Math.PI / 36;
const PATH_STEP = 0.12;
// Spots tried for a free way before a helper settles for going straight in. Where the ground
// leaves no way at all, this bounds the work of one frame.
const WAY_SEARCH_LIMIT = 32;
const BODY_MARGIN = 0.2;
const SLOT_CLEARANCE = 0.701;
const STOP_BODY_RADIUS = 0.45;
const SLOT_BODY_RADIUS = 0.5;
const HELPER_CLEARANCE = 0.52;
const GRID_STEP = 0.56;
const TRAVEL_GRID_STEP = 0.83;
const TRAVEL_EXTENT = 1.72;
const FALLBACK_GRID_STEPS = 24;
const FOLLOW_STEP_MS = 200;
const FOLLOW_STEP_METERS = 0.6;
const FOLLOW_SPEED = 9;
const MAX_OFFSET_DRIFT = 0.4;
const TRAIL_SPACING = 0.45;
const TRAIL_POINT_LIMIT = 48;
// Start the station transition after the parent has left the passing street lane.
const STATION_BLEND_DISTANCE = 0.4;
const STATION_APPROACH_DISTANCE = 1.25;
const STATION_APPROACH_LANE = 0.38;
const EXPANDED_CREW_SIZE = 21;
const ORIGIN = { x: 0, z: 0 };
const DESKTOP = { width: 1440, height: 900 };
const HELPER_HALF_WIDTH = 12.4;
const HELPER_HEIGHT = 46.8;
const COURIER_HALF_WIDTH = 18;
const COURIER_HEIGHT = 70;
const HAND_SIZE = 16;

interface Point {
  readonly x: number;
  readonly z: number;
}

/** How far from the parent's centre a bot stands at the door, to hand over its cube. */
export function doorRadius(reach: number): number {
  return DOOR_RADIUS * reach;
}

/** The distance factor for a family whose parent is of `parentGeneration` (0: not a subagent). */
export function reachOf(parentGeneration: number): number {
  return parentGeneration < 1 ? 1 : subagentScale(parentGeneration);
}

export interface Spot {
  /** Radians from the front, around the vertical axis. */
  readonly angle: number;
  readonly radius: number;
  /** Where this bot's way meets the door, when that is not straight in from its spot. */
  readonly doorAngle?: number | undefined;
}

/**
 * Where a bot's feet are, in the parent's frame, `outward` of the way from the door to its spot.
 * `angle` is the direction it faces on the way out.
 */
export function groundSpot(spot: Spot, reach: number, outward: number) {
  const door = Math.min(doorRadius(reach), spot.radius);
  const radius = door + (spot.radius - door) * outward;
  const from = spot.doorAngle ?? spot.angle;
  const angle =
    from + Math.atan2(Math.sin(spot.angle - from), Math.cos(spot.angle - from)) * outward;
  return { x: Math.sin(angle) * radius, z: Math.cos(angle) * radius, angle };
}

const FIRST_SPOT: Spot = { angle: -1.2, radius: FIRST_RADIUS };
// Pair angles around the direct-forward spot. Stagger the radii so neighboring Workshop
// crews fit side by side, including their expanded rows.
const ROW: readonly Spot[] = [
  FIRST_SPOT,
  { angle: -FIRST_SPOT.angle, radius: 3.97 },
  { angle: -0.47, radius: 3.19 },
  { angle: 0, radius: 4.23 },
  { angle: 0.12, radius: 4.5 },
  { angle: -0.12, radius: 2.62 },
  { angle: 0.47, radius: 1.6 },
];

function offset({ angle, radius }: Spot): Point {
  return { x: Math.sin(angle) * radius, z: Math.cos(angle) * radius };
}

const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.z - b.z);
const squaredGap = (a: Point, b: Point) => (a.x - b.x) ** 2 + (a.z - b.z) ** 2;
const worldPoint = (parent: Point, point: Point) => ({
  x: parent.x + point.x,
  z: parent.z + point.z,
});
const spotFrom = ({ x, z }: Point): Spot => ({ angle: Math.atan2(x, z), radius: Math.hypot(x, z) });
const asPlacement = (spot: Spot) => ({ ...offset(spot), ...spot });

const { areas, bounds, breakSites, graph, slots } = CITY_LAYOUT;
const OBSTACLES = [
  ...areas.map(({ footprint }) => footprint),
  ...breakSites.flatMap(({ props }) =>
    props.map(({ x: cx, z: cz, halfX, halfZ }) => ({ cx, cz, halfX, halfZ })),
  ),
];
const STOPS = [...slots, ...graph.nodes.filter(({ kind }) => kind === "plaza" || kind === "break")];
const WORKSTATIONS = new Set<Point>(slots);
const NODES = new Map(graph.nodes.map((node) => [node.id, node]));
const MARKER = offset(markerSpot(1));
const ZOOM = fitZoom(DESKTOP, CITY_CAMERA, CITY_LAYOUT);
const screenOrigin = projectToScreen({ ...ORIGIN, y: 0 }, ZOOM, DESKTOP, CITY_CAMERA);
const screenX = projectToScreen({ x: 1, y: 0, z: 0 }, ZOOM, DESKTOP, CITY_CAMERA);
const screenZ = projectToScreen({ x: 0, y: 0, z: 1 }, ZOOM, DESKTOP, CITY_CAMERA);

function squaredDistanceToWalk(from: Point, to: Point, stop: Point): number {
  const dx = to.x - from.x;
  const dz = to.z - from.z;
  const lengthSquared = dx * dx + dz * dz;
  const along = lengthSquared
    ? ((stop.x - from.x) * dx + (stop.z - from.z) * dz) / lengthSquared
    : 0;
  const t = Math.max(0, Math.min(1, along));
  return (from.x + t * dx - stop.x) ** 2 + (from.z + t * dz - stop.z) ** 2;
}

function crossesFootprint(
  from: Point,
  to: Point,
  { cx, cz, halfX, halfZ }: Footprint,
  margin: number,
): boolean {
  if (
    Math.max(from.x, to.x) <= cx - halfX - margin ||
    Math.min(from.x, to.x) >= cx + halfX + margin ||
    Math.max(from.z, to.z) <= cz - halfZ - margin ||
    Math.min(from.z, to.z) >= cz + halfZ + margin
  ) {
    return false;
  }
  let enter = 0;
  let leave = 1;
  for (const [first, last, center, half] of [
    [from.x, to.x, cx, halfX + margin],
    [from.z, to.z, cz, halfZ + margin],
  ]) {
    const delta = last - first;
    if (delta === 0) {
      if (Math.abs(first - center) >= half) return false;
      continue;
    }
    const low = (center - half - first) / delta;
    const high = (center + half - first) / delta;
    enter = Math.max(enter, Math.min(low, high));
    leave = Math.min(leave, Math.max(low, high));
  }
  return enter < leave;
}

function gridPoints(steps: number): Point[] {
  const grid = Array.from({ length: 2 * steps + 1 }, (_, i) => (i - steps) * GRID_STEP);
  return grid
    .flatMap((x) => grid.map((z) => ({ x, z })))
    .sort((a, b) => distance(a, ORIGIN) - distance(b, ORIGIN));
}

function clearApproach(
  parent: Point,
  point: Point,
  radius: number,
  reach: number,
  ownStop?: Point,
  stopClearance = STOP_BODY_RADIUS + BODY_MARGIN * reach,
): boolean {
  const margin = BODY_MARGIN * reach;
  const target = { x: parent.x + point.x * reach, z: parent.z + point.z * reach };
  if (
    radius < DOOR_RADIUS + 0.05 ||
    target.x < bounds.minX + margin ||
    target.x > bounds.maxX - margin ||
    target.z < bounds.minZ + margin ||
    target.z > bounds.maxZ - margin ||
    distance(point, MARKER) < HELPER_CLEARANCE
  ) {
    return false;
  }
  const door = {
    x: parent.x + (point.x * DOOR_RADIUS * reach) / radius,
    z: parent.z + (point.z * DOOR_RADIUS * reach) / radius,
  };
  return (
    OBSTACLES.every((footprint) => !crossesFootprint(door, target, footprint, margin)) &&
    STOPS.every(
      (stop) =>
        stop === ownStop ||
        (squaredDistanceToWalk(door, target, stop) >= stopClearance ** 2 &&
          (!WORKSTATIONS.has(stop) ||
            (target.x - stop.x) ** 2 + (target.z - stop.z) ** 2 >=
              (SLOT_BODY_RADIUS + margin) ** 2)),
    )
  );
}

function stopRadius(stop: Point, margin: number): number {
  return (WORKSTATIONS.has(stop) ? SLOT_BODY_RADIUS : STOP_BODY_RADIUS) + margin;
}

function clearsGround(from: Point, target: Point, margin: number, ownStop?: Point): boolean {
  return (
    target.x >= bounds.minX + margin &&
    target.x <= bounds.maxX - margin &&
    target.z >= bounds.minZ + margin &&
    target.z <= bounds.maxZ - margin &&
    OBSTACLES.every((footprint) => !crossesFootprint(from, target, footprint, margin)) &&
    STOPS.every((stop) => {
      if (stop === ownStop) return true;
      const clearanceSquared = stopRadius(stop, margin) ** 2;
      return (
        squaredGap(target, stop) >= clearanceSquared &&
        squaredDistanceToWalk(from, target, stop) + 1e-8 >=
          Math.min(clearanceSquared, squaredGap(from, stop))
      );
    })
  );
}

function atWorld(parent: Point, spot: Point, reach: number): Point {
  return { x: parent.x + spot.x * reach, z: parent.z + spot.z * reach };
}

function clearFooting(
  parent: Point,
  spot: Point,
  reach: number,
  from: Point,
  ownStop?: Point,
): boolean {
  return (
    squaredGap(spot, ORIGIN) >= (DOOR_RADIUS + 0.05) ** 2 &&
    squaredGap(spot, MARKER) >= HELPER_CLEARANCE ** 2 &&
    clearsGround(from, atWorld(parent, spot, reach), BODY_MARGIN * reach, ownStop)
  );
}

// The orthographic projection is linear in the distance between the two feet.
function clearsOnScreen(
  point: Point,
  neighbor: Point,
  reach = 1,
  courier = neighbor === ORIGIN && reach === 1,
): boolean {
  const x = (point.x - neighbor.x) * reach;
  const z = (point.z - neighbor.z) * reach;
  const dx = x * (screenX.x - screenOrigin.x) + z * (screenZ.x - screenOrigin.x);
  const dy = x * (screenX.y - screenOrigin.y) + z * (screenZ.y - screenOrigin.y);
  // Reserve the hand a courier can raise beside its top-right corner.
  const handTop = -COURIER_HEIGHT - HAND_SIZE / 2;
  if (
    courier &&
    dx > COURIER_HALF_WIDTH - HELPER_HALF_WIDTH &&
    dx < COURIER_HALF_WIDTH + HAND_SIZE + HELPER_HALF_WIDTH &&
    dy > handTop &&
    dy - HELPER_HEIGHT < handTop + HAND_SIZE
  ) {
    return false;
  }
  return (
    Math.abs(dx) >= HELPER_HALF_WIDTH + (courier ? COURIER_HALF_WIDTH + 0.4 : HELPER_HALF_WIDTH) ||
    dy >= HELPER_HEIGHT ||
    -dy >= (courier ? COURIER_HEIGHT + 0.8 : HELPER_HEIGHT)
  );
}

function firstChoices() {
  const firstAngles = [FIRST_SPOT.angle];
  for (let step = 1; step <= 18; step++) {
    firstAngles.push(
      FIRST_SPOT.angle + (step * Math.PI) / 18,
      FIRST_SPOT.angle - (step * Math.PI) / 18,
    );
  }
  return firstAngles.map((angle) => asPlacement({ angle, radius: FIRST_RADIUS }));
}

const FIRST_CHOICES = firstChoices();

function buildStationFormations() {
  const candidates = gridPoints(7);
  const safe = (parent: WorkstationSlot, point: Point) =>
    clearApproach(parent, point, distance(point, ORIGIN), 1, parent, SLOT_CLEARANCE);

  const stations = slots
    .map((station) => {
      const workshop = station.areaId === "workshop";
      const available = candidates.filter(
        (point) => (!workshop || Math.abs(point.x) <= 2 * GRID_STEP) && safe(station, point),
      );
      const first = FIRST_CHOICES.find(
        (point) => safe(station, point) && clearsOnScreen(point, ORIGIN),
      );
      return { station, available, points: [first ?? offset(FIRST_SPOT)] };
    })
    .sort((a, b) => a.available.length - b.available.length);

  const reserved = stations.map(({ station, points }) => worldPoint(station, points[0]));
  const unoccupied = (station: Point, point: Point) => {
    const { x, z } = worldPoint(station, point);
    return reserved.every(
      (other) => (x - other.x) ** 2 + (z - other.z) ** 2 >= HELPER_CLEARANCE ** 2,
    );
  };
  const workshop = stations.filter(({ station }) => station.areaId === "workshop");
  const others = stations.filter(({ station }) => station.areaId !== "workshop");
  const allocationOrder = [...workshop, ...others];
  // Keep the visible siblings near the Workshop frontage when those approaches are clear.
  const workshopChoices = [
    { x: 0.63, z: -1.36 },
    { x: 0, z: -1.85 },
    { x: -0.63, z: 3.05 },
    { x: 0.63, z: -2.83 },
  ];
  for (const { station, available, points } of allocationOrder) {
    const choices =
      station.areaId === "workshop"
        ? [...workshopChoices.filter((point) => safe(station, point)), ...available]
        : available;
    const siblings = choices.filter(
      (point) =>
        unoccupied(station, point) &&
        clearsOnScreen(point, ORIGIN) &&
        clearsOnScreen(point, points[0]),
    );
    for (const [index, second] of siblings.entries()) {
      const third = siblings
        .slice(index + 1)
        .find(
          (point) => distance(point, second) >= HELPER_CLEARANCE && clearsOnScreen(point, second),
        );
      if (!third) continue;
      points.push(second, third);
      reserved.push(worldPoint(station, second), worldPoint(station, third));
      break;
    }
  }

  // Once every family has its visible places, fill the most constrained expanded rows first.
  for (const { station, available, points } of allocationOrder) {
    for (const point of available) {
      if (points.length === EXPANDED_CREW_SIZE) break;
      if (!unoccupied(station, point)) continue;
      reserved.push(worldPoint(station, point));
      points.push(point);
    }
  }
  return stations.map(({ station, points }) => {
    const entry = NODES.get(station.anchorId) ?? station;
    const length = distance(entry, station) || 1;
    const direction = { x: (station.x - entry.x) / length, z: (station.z - entry.z) / length };
    return { station, direction, spots: points.map((point) => ({ ...point, ...spotFrom(point) })) };
  });
}

// Compute the bounded set once, so a moving crew only reads a nearby station and interpolates.
const STATION_FORMATIONS = buildStationFormations();

function buildTravelFormation() {
  // Keep the visible siblings separated in the camera projection. The expanded crew fills
  // a compact grid around them, with space for the parent, its door and the crew marker.
  const visible = [
    offset(FIRST_SPOT),
    { x: 0.5, z: -1.53 },
    { x: -TRAVEL_EXTENT, z: TRAVEL_EXTENT },
  ];
  const axis = Array.from({ length: 5 }, (_, index) => (index - 2) * TRAVEL_GRID_STEP);
  const expanded = axis
    .flatMap((x) => axis.map((z) => ({ x, z })))
    .filter(
      (point) =>
        distance(point, ORIGIN) > DOOR_RADIUS &&
        distance(point, MARKER) >= 0.72 &&
        visible.every((other) => distance(point, other) >= 0.6),
    )
    .sort((a, b) => distance(a, ORIGIN) - distance(b, ORIGIN));
  return [
    asPlacement(FIRST_SPOT),
    ...visible
      .slice(1)
      .concat(expanded)
      .map((point) => ({ ...point, ...spotFrom(point) })),
  ];
}

const TRAVEL_FORMATION = buildTravelFormation();
const FALLBACK_GRID = gridPoints(FALLBACK_GRID_STEPS).map((point) => ({
  ...point,
  ...spotFrom(point),
}));
const FOLLOW_DIRECTIONS = Array.from({ length: 24 }, (_, index) =>
  offset({ angle: (index * Math.PI) / 12, radius: 1 }),
);
type Placement = (typeof FALLBACK_GRID)[number];
const AT_PARENT = asPlacement({ angle: FIRST_SPOT.angle, radius: 0 });

/** Assign the small visible row together, so helpers do not trade places on arrival. */
function parkingTargets(starts: readonly (Point | undefined)[], targets: readonly Placement[]) {
  let best: Placement[] = [];
  let shortest = Infinity;
  const tryOrder = (path: Placement[], cost: number) => {
    if (cost >= shortest) return;
    if (path.length === starts.length) {
      shortest = cost;
      best = path;
      return;
    }
    for (const target of targets) {
      if (!path.includes(target)) {
        tryOrder([...path, target], cost + distance(starts[path.length] ?? ORIGIN, target));
      }
    }
  };
  tryOrder([], 0);
  return best;
}

function parkingPath(
  start: Point,
  goal: Point,
  clear: (from: Point, to: Point) => boolean,
): Point[] {
  if (clear(start, goal)) return [goal];
  // Search a fixed set of waypoints only when an arriving helper needs a detour. Keep the
  // resulting waypoints so it can round a corner without retargeting each frame.
  const points = [start, goal, ...FIRST_CHOICES, ...TRAVEL_FORMATION];
  const distances = points.map(() => Infinity);
  const parents = points.map(() => -1);
  const visited = points.map(() => false);
  distances[0] = 0;
  while (true) {
    let next = -1;
    let best = Infinity;
    for (const [index, cost] of distances.entries()) {
      if (visited[index] || !Number.isFinite(cost)) continue;
      const estimate = cost + distance(points[index], goal);
      if (estimate < best) {
        best = estimate;
        next = index;
      }
    }
    if (next < 0) return [];
    if (next === 1) {
      const path: Point[] = [];
      for (let index = next; index !== 0; index = parents[index]) path.push(points[index]);
      return path.reverse();
    }
    visited[next] = true;
    for (const [index, point] of points.entries()) {
      if (visited[index]) continue;
      const cost = distances[next] + distance(points[next], point);
      if (cost < distances[index] && clear(points[next], point)) {
        distances[index] = cost;
        parents[index] = next;
      }
    }
  }
}

function clearsDoor(from: Point, to: Point): boolean {
  return (
    squaredDistanceToWalk(from, to, ORIGIN) + 1e-8 >=
      Math.min((DOOR_RADIUS + 0.05) ** 2, squaredGap(from, ORIGIN)) &&
    squaredDistanceToWalk(from, to, MARKER) + 1e-8 >=
      Math.min(HELPER_CLEARANCE ** 2, squaredGap(from, MARKER))
  );
}

function towardStation(travel: Placement, target: Placement, weight: number): Placement {
  if (weight === 1) return target;
  const turn = target.angle - travel.angle;
  return asPlacement({
    angle: travel.angle + Math.atan2(Math.sin(turn), Math.cos(turn)) * weight,
    radius: travel.radius + (target.radius - travel.radius) * weight,
  });
}

// Try the direct step, then sample shorter and lateral steps when the way is blocked.
// Every sample starts at the same world position and stays within the frame's walking budget.
function followStep(
  start: Point,
  goal: Point,
  stride: number,
  clear: (point: Point) => boolean,
  visible: (point: Point) => boolean,
  requireProgress = false,
): Placement {
  const gap = distance(start, goal);
  const scale = gap > stride ? stride / gap : 1;
  const direct = {
    x: start.x + (goal.x - start.x) * scale,
    z: start.z + (goal.z - start.z) * scale,
  };
  if (visible(direct) && clear(direct)) return { ...direct, ...spotFrom(direct) };
  let best: Point | undefined;
  for (const check of [visible, () => true]) {
    let remaining = requireProgress ? gap - 1e-8 : Infinity;
    const consider = (point: Point) => {
      const gap = distance(point, goal);
      if (gap >= remaining || !check(point) || !clear(point)) return;
      best = point;
      remaining = gap;
    };
    consider(direct);
    for (const fraction of [0.5, 1]) {
      for (const direction of FOLLOW_DIRECTIONS) {
        consider(
          worldPoint(start, {
            x: direction.x * stride * fraction,
            z: direction.z * stride * fraction,
          }),
        );
      }
    }
    if (best && remaining < gap) break;
  }
  // Waiting keeps the previous world position when every step is blocked.
  const point = best ?? start;
  return { ...point, ...spotFrom(point) };
}

function clearDoorTarget(goal: Point, clear: (point: Point) => boolean): Point | undefined {
  if (clear(goal)) return goal;
  // Try the other sides of the door before following the older trail.
  const { angle, radius } = spotFrom(goal);
  for (let step = 1; step <= FOLLOW_DIRECTIONS.length / 2; step++) {
    const turn = (step * 2 * Math.PI) / FOLLOW_DIRECTIONS.length;
    for (const direction of [-1, 1]) {
      const alternate = offset({ angle: angle + turn * direction, radius });
      if (clear(alternate)) return alternate;
    }
  }
}

/** A bot's whole way between the door and its spot, sampled in the parent's full-size frame. */
function wayHome(spot: Spot, doorAngle: number): Point[] {
  const turn = Math.atan2(Math.sin(spot.angle - doorAngle), Math.cos(spot.angle - doorAngle));
  const length = Math.abs(spot.radius - DOOR_RADIUS) + Math.abs(turn) * spot.radius;
  const steps = Math.max(1, Math.ceil(length / PATH_STEP));
  const way = { angle: spot.angle, radius: spot.radius, doorAngle };
  return Array.from({ length: steps + 1 }, (_, step) => groundSpot(way, 1, step / steps));
}

const keepsApart = (way: readonly Point[], taken: readonly (readonly Point[])[]) =>
  way.every((point) =>
    taken.every((other) => other.every((near) => squaredGap(point, near) >= WAY_CLEARANCE ** 2)),
  );

/** Where `spot` can meet the door so that its way stays clear of the ways already taken. */
function freeWay(
  spot: Spot,
  taken: readonly (readonly Point[])[],
  clearGround: (way: readonly Point[]) => boolean,
  preferred = spot.angle,
): { angle: number; way: Point[] } | undefined {
  // No door position helps a spot that is itself in the way.
  if (!keepsApart([offset(spot)], taken)) return;
  const turns = Math.round(Math.PI / DOOR_TURN_STEP);
  for (let step = -1; step <= turns; step++) {
    for (const side of step > 0 ? [-1, 1] : [1]) {
      const angle = step < 0 ? preferred : spot.angle + side * step * DOOR_TURN_STEP;
      // Most door positions are ruled out by the door itself, without tracing the way.
      const door = [offset({ angle, radius: Math.min(DOOR_RADIUS, spot.radius) })];
      if (!keepsApart(door, taken) || !clearGround(door)) continue;
      const way = wayHome(spot, angle);
      if (keepsApart(way, taken) && clearGround(way)) return { angle, way };
    }
  }
}

/** Whether every part of a way has ground to walk on. */
function onGround(parent: Point, reach: number, ownStop?: Point) {
  return (way: readonly Point[]) =>
    way.every((point, step) => {
      const to = atWorld(parent, point, reach);
      const from = step ? atWorld(parent, way[step - 1], reach) : to;
      return clearsGround(from, to, BODY_MARGIN * reach, ownStop);
    });
}

/** A family's reusable allocation for its current anchor and visible size. */
export class CrewFormation {
  private x = Infinity;
  private z = Infinity;
  private reach = 0;
  private courierX: number | undefined;
  private courierZ: number | undefined;
  private parentStep: Point = ORIGIN;
  private lastTime: number | undefined;
  private ownStation: WorkstationSlot | undefined;
  private following = false;
  private settling = false;
  private parkedTargets: readonly Placement[] = [];
  private readonly parkedPaths: (Point[] | undefined)[] = [];
  private parkedCount = 0;
  private memberIds: readonly string[] | undefined;
  private readonly placements: (Placement | undefined)[] = [];
  private readonly trail: Point[] = [];
  private walkBudget: number | undefined;
  private readonly assignedRadii: number[] = [];
  private readonly previous: (Placement | undefined)[] = [];
  private readonly starts: (Point | undefined)[] = [];
  private readonly occupied: Placement[] = [];
  private readonly visible: Placement[] = [];
  private readonly spots: { angle: number; radius: number; doorAngle?: number | undefined }[] = [];
  private readonly overflow: Placement[] = [];
  private readonly doors = new Map<string, number>();
  private doorX = Infinity;
  private doorZ = Infinity;
  private doorReach = 0;

  at(
    parent: Point,
    reach: number,
    count: number,
    nowMs?: number,
    courier?: Point,
    memberIds?: readonly string[],
  ): readonly Spot[] {
    const sameReach = this.reach === reach;
    const stepX = parent.x - this.x;
    const stepZ = parent.z - this.z;
    const moved = stepX !== 0 || stepZ !== 0;
    const stepLength = Math.hypot(stepX, stepZ);
    const courierMoved = this.courierX !== courier?.x || this.courierZ !== courier?.z;
    const continuous =
      nowMs !== undefined &&
      this.lastTime !== undefined &&
      nowMs >= this.lastTime &&
      nowMs - this.lastTime <= FOLLOW_STEP_MS &&
      stepLength <= FOLLOW_STEP_METERS;
    const elapsed = (nowMs ?? 0) - (this.lastTime ?? 0);
    const keepPlaces = sameReach && continuous;
    this.parentStep = keepPlaces ? { x: stepX, z: stepZ } : ORIGIN;
    this.walkBudget = keepPlaces ? (FOLLOW_SPEED * elapsed) / 1000 : undefined;
    this.lastTime = nowMs;
    const sameMembers =
      this.placements.length === count &&
      (memberIds
        ? memberIds.every((id, index) => id === this.memberIds?.[index])
        : !this.memberIds);
    if (
      sameReach &&
      sameMembers &&
      !moved &&
      !courierMoved &&
      !this.settling &&
      (continuous || !this.following)
    ) {
      // The first quiet frame after the parent stops somewhere new.
      if (!this.doorsAt(parent, reach)) this.assignDoors(parent, reach, false);
      return this.spots;
    }

    const station = STATION_FORMATIONS.find(
      ({ station }) => distance(station, parent) < STATION_BLEND_DISTANCE,
    );
    // A parent owns its reserved bay on the final spur as well as at the
    // endpoint. Keep that exemption along the spur on departure, too.
    const onApproach = continuous
      ? STATION_FORMATIONS.find(({ station, direction }) => {
          const dx = station.x - parent.x;
          const dz = station.z - parent.z;
          return (
            Math.hypot(dx, dz) <= STATION_APPROACH_DISTANCE &&
            dx * direction.x + dz * direction.z >= 0 &&
            Math.abs(dx * direction.z - dz * direction.x) <= STATION_APPROACH_LANE &&
            (station === this.ownStation ||
              (stepLength > 0 && stepX * direction.x + stepZ * direction.z >= 0.94 * stepLength))
          );
        })
      : undefined;
    const previousParent = { x: this.x, z: this.z };
    if (!keepPlaces) this.trail.length = 0;
    const last = this.trail.at(-1);
    if (!last || distance(last, parent) >= TRAIL_SPACING) {
      this.trail.push({ x: parent.x, z: parent.z });
      if (this.trail.length > TRAIL_POINT_LIMIT) this.trail.shift();
    }
    this.x = parent.x;
    this.z = parent.z;
    this.reach = reach;
    this.courierX = courier?.x;
    this.courierZ = courier?.z;
    this.ownStation = station?.station ?? onApproach?.station;
    this.following = keepPlaces;
    this.occupied.length = 0;
    this.visible.length = 0;
    this.overflow.length = 0;
    const preserveOffsets = keepPlaces && !sameMembers && !moved && !courierMoved;
    this.settling = preserveOffsets && this.settling;

    const ownStop = this.ownStation ?? STOPS.find((stop) => distance(stop, parent) < 0.01);
    const t = station ? 1 - distance(station.station, parent) / STATION_BLEND_DISTANCE : 0;
    const weight = t * t * (3 - 2 * t);
    const clear = (spot: Placement) => clearApproach(parent, spot, spot.radius, reach, ownStop);
    const spaced = (spot: Point) =>
      this.occupied.every((other) => squaredGap(spot, other) >= HELPER_CLEARANCE ** 2);
    const courierOffset = courier && {
      x: (courier.x - parent.x) / reach,
      z: (courier.z - parent.z) / reach,
    };
    const visible = (spot: Point) =>
      clearsOnScreen(spot, ORIGIN, reach) &&
      (!courierOffset || clearsOnScreen(spot, courierOffset, reach, true)) &&
      this.visible.every((other) => clearsOnScreen(spot, other, reach));

    this.previous.length = 0;
    this.starts.length = 0;
    if (keepPlaces) {
      const lastRadii = sameMembers ? this.assignedRadii : this.assignedRadii.slice();
      for (let index = 0; index < count; index++) {
        const lastIndex =
          memberIds && !sameMembers ? (this.memberIds?.indexOf(memberIds[index]) ?? -1) : index;
        const spot = this.placements[lastIndex];
        this.previous.push(spot);
        this.starts.push(spot && { x: spot.x - stepX / reach, z: spot.z - stepZ / reach });
        if (spot) this.assignedRadii[index] = lastRadii[lastIndex];
      }
    }
    this.memberIds = memberIds;
    this.placements.length = 0;
    if (moved || !sameMembers || !keepPlaces) {
      this.parkedTargets = [];
      this.parkedPaths.length = 0;
      this.parkedCount = 0;
    }
    if (
      !moved &&
      keepPlaces &&
      sameMembers &&
      station &&
      squaredGap(station.station, parent) < 1e-8 &&
      reach === 1 &&
      count <= CREW_INDIVIDUAL_LIMIT &&
      station.spots.length >= count &&
      this.parkedTargets.length === 0 &&
      this.previous.some(
        (spot, index) =>
          spot &&
          (!clearsOnScreen(spot, ORIGIN) ||
            this.previous.slice(0, index).some((other) => other && !clearsOnScreen(spot, other))),
      )
    ) {
      const targets = station.spots.slice(0, count);
      if (
        targets.every(
          (spot, index) =>
            clearsOnScreen(spot, ORIGIN) &&
            targets.slice(0, index).every((other) => clearsOnScreen(spot, other)),
        )
      ) {
        this.parkedTargets = parkingTargets(this.starts, targets);
      }
    }
    const parked = this.parkedTargets.filter((target, index) => {
      const start = this.starts[index];
      return start && distance(start, target) < 1e-8;
    });
    // A sibling that reaches its bay becomes a fixed obstacle for the remaining paths.
    if (this.parkedCount !== parked.length) {
      this.parkedPaths.length = 0;
      this.parkedCount = parked.length;
    }
    const clearsSiblings = (index: number, from: Point, candidate: Point) =>
      this.starts.every((start, sibling) => {
        if (!start || sibling === index) return true;
        const end = this.placements[sibling] ?? start;
        return (
          squaredDistanceToWalk(
            { x: from.x - start.x, z: from.z - start.z },
            { x: candidate.x - end.x, z: candidate.z - end.z },
            ORIGIN,
          ) +
            1e-8 >=
          HELPER_CLEARANCE ** 2
        );
      });

    // Reserve the clear positions first. A blocked helper can wait on the same ground
    // while adjusting its route, so siblings also give its previous position room.
    for (const [index, spot] of this.previous.entries()) {
      const start = this.starts[index];
      if (!spot || !start) continue;
      const firstRow = index < CREW_INDIVIDUAL_LIMIT;
      const parking = this.parkedTargets[index];
      if (
        preserveOffsets ||
        (parking
          ? distance(parking, spot) < 1e-8
          : (!firstRow || visible(spot)) &&
            spot.radius <= this.assignedRadii[index] + MAX_OFFSET_DRIFT &&
            clearFooting(parent, spot, reach, atWorld(previousParent, spot, reach), ownStop) &&
            clearsSiblings(index, start, spot))
      ) {
        this.placements[index] = spot;
        this.occupied.push(spot);
        if (firstRow) this.visible.push(spot);
      }
    }

    // Where the parent stands, spots and ways to the door are chosen together.
    const planning = !keepPlaces || (!moved && this.doorsAt(parent, reach));
    if (!keepPlaces) {
      this.doors.clear();
      this.standAt(parent, reach);
    }
    const clearGround = onGround(parent, reach, ownStop);
    const taken: Point[][] = [];
    for (const [index, spot] of this.placements.entries()) {
      const door = this.doors.get(this.idAt(index));
      if (planning && spot && door !== undefined) taken.push(wayHome(spot, door));
    }

    let cursor = 0;
    let overflow = 0;
    for (let index = 0; index < count; index++) {
      const held = this.placements[index];
      const travel = TRAVEL_FORMATION[index];
      const target = station?.spots[index];
      const parking = this.parkedTargets[index];
      const approach = target && (travel ? towardStation(travel, target, weight) : target);
      const firstRow = index < CREW_INDIVIDUAL_LIMIT;
      const plans = planning && !held && index < DOOR_GROUP_LIMIT;
      let searches = 0;
      // A spot on somebody's way is never taken; finding no way of its own is, in the end.
      const leavesWay = (candidate: Placement) =>
        !plans ||
        (keepsApart([offset(candidate)], taken) &&
          (++searches > WAY_SEARCH_LIMIT || !!freeWay(candidate, taken, clearGround)));
      const fits = (candidate: Placement) =>
        (!firstRow || visible(candidate)) &&
        spaced(candidate) &&
        clear(candidate) &&
        leavesWay(candidate);
      let spot = held;
      const displaced = held ? undefined : this.previous[index];
      spot ??= parking;
      if (!spot && approach && fits(approach)) spot = approach;
      if (!spot && travel && fits(travel)) spot = travel;
      // A station's own places are clear of its neighbors. A grouped helper leaves the first
      // seven to their owners; later helpers can use whichever of those the group passed over.
      if (!spot && !displaced && planning && station)
        spot = station.spots.slice(plans ? DOOR_GROUP_LIMIT + 1 : 0).find(fits);
      if (!spot && firstRow) {
        if (displaced) {
          let nearest = Infinity;
          for (const candidate of FIRST_CHOICES) {
            const gap = distance(candidate, displaced);
            if (gap < nearest && fits(candidate)) {
              nearest = gap;
              spot = candidate;
            }
          }
        }
        // Leave the nearby grid points available to the expanded rows.
        spot ??= FIRST_CHOICES.find(fits) ?? FALLBACK_GRID.find(fits);
      }
      while (!spot && cursor < FALLBACK_GRID.length) {
        const candidate = FALLBACK_GRID[cursor++];
        if (!clear(candidate)) continue;
        if (!spaced(candidate)) this.overflow.push(candidate);
        else if (leavesWay(candidate)) spot = candidate;
      }
      const previous = this.starts[index];
      if (displaced && displaced.radius > 0 && previous) {
        const stride = (this.walkBudget ?? 0) / reach;
        const from = atWorld(previousParent, displaced, reach);
        const goal = spot ?? displaced;
        let aim: Point = goal;
        if (parking) {
          let path = this.parkedPaths[index];
          if (!path) {
            path = parkingPath(
              previous,
              parking,
              (start, end) =>
                clearsDoor(start, end) &&
                parked.every(
                  (sibling) =>
                    squaredDistanceToWalk(start, end, sibling) + 1e-8 >= HELPER_CLEARANCE ** 2,
                ) &&
                clearFooting(parent, end, reach, atWorld(parent, start, reach), ownStop),
            );
            this.parkedPaths[index] = path;
          }
          if (path[0] && distance(previous, path[0]) < 1e-8) path.shift();
          aim = path[0] ?? previous;
        } else if (displaced.radius > this.assignedRadii[index] + MAX_OFFSET_DRIFT) {
          aim = this.towardTrail(parent, goal, from, reach, ownStop);
        }
        spot =
          aim === previous
            ? displaced
            : followStep(
                previous,
                aim,
                stride,
                (point) =>
                  clearsSiblings(index, previous, point) &&
                  clearFooting(parent, point, reach, from, ownStop),
                (point) => !!parking || !firstRow || visible(point),
                !!parking,
              );
        this.settling ||= moved || distance(previous, spot) > 1e-8;
      }
      // Exceptionally large families can share reachable ground after exhausting the grid.
      // Keep their bots individually represented so their attention cues still draw.
      spot ??= this.overflow.length
        ? this.overflow[overflow++ % this.overflow.length]
        : (this.occupied[0] ?? AT_PARENT);
      this.placements[index] = spot;
      if (plans) {
        // With no free way, it goes straight in.
        const found = freeWay(spot, taken, clearGround);
        this.doors.set(this.idAt(index), found?.angle ?? spot.angle);
        taken.push(found?.way ?? wayHome(spot, spot.angle));
      }
      if (!held) {
        if (!displaced) this.assignedRadii[index] = spot.radius;
        this.occupied.push(spot);
        if (firstRow) this.visible.push(spot);
      }
      this.spots[index] ??= { angle: 0, radius: 0 };
      const result = this.spots[index];
      result.angle = spot.angle;
      result.radius = spot.radius * reach;
    }
    this.assignedRadii.length = count;
    this.spots.length = count;
    this.assignDoors(parent, reach, moved);
    return this.spots;
  }

  private idAt(index: number): string {
    return this.memberIds?.[index] ?? String(index);
  }

  private doorsAt(parent: Point, reach: number): boolean {
    return this.doorX === parent.x && this.doorZ === parent.z && this.doorReach === reach;
  }

  private standAt(parent: Point, reach: number): void {
    this.doorX = parent.x;
    this.doorZ = parent.z;
    this.doorReach = reach;
  }

  /**
   * Give each helper of a group its own way to the door, clear of every other helper's whole
   * way, so the order and timing of their returns do not matter. A helper keeps its way while
   * others come and go. Once the parent has stopped somewhere new, ways that no longer fit
   * there are chosen again.
   */
  private assignDoors(parent: Point, reach: number, moving: boolean): void {
    const ids = this.spots.map((_, index) => this.idAt(index));
    for (const id of this.doors.keys()) if (!ids.includes(id)) this.doors.delete(id);
    const recheck = !this.doorsAt(parent, reach) && !moving && !this.settling;
    if (recheck) this.standAt(parent, reach);

    const pending: number[] = [];
    for (const [index, id] of ids.entries()) {
      const kept = this.doors.get(id);
      this.spots[index].doorAngle = kept;
      if (index < DOOR_GROUP_LIMIT && (kept === undefined || recheck)) pending.push(index);
    }
    if (pending.length === 0) return;

    const spots = this.spots.map(({ angle, radius }) => ({ angle, radius: radius / reach }));
    const taken = spots.slice(0, DOOR_GROUP_LIMIT).flatMap((spot, index) => {
      const kept = this.doors.get(ids[index]);
      return kept === undefined || recheck ? [] : [wayHome(spot, kept)];
    });

    const ownStop = this.ownStation ?? STOPS.find((stop) => distance(stop, parent) < 0.01);
    const clearGround = onGround(parent, reach, ownStop);
    // A helper shut out by the ones before it gets the first choice on the next try.
    let order = pending;
    const first = new Set<number>();
    let chosen: number[] = [];
    let shutOut: number | undefined;
    do {
      const ways = [...taken];
      chosen = [];
      shutOut = undefined;
      for (const [turn, index] of order.entries()) {
        const spot = spots[index];
        // Helpers still without a way will stand on their spots, so leave those free too.
        const waiting = order.slice(turn + 1).map((other) => [offset(spots[other])]);
        const kept = first.size ? undefined : this.doors.get(ids[index]);
        const found = freeWay(spot, [...ways, ...waiting], clearGround, kept);
        if (!found && !first.has(index)) shutOut ??= index;
        chosen[index] = found?.angle ?? spot.angle;
        ways.push(found?.way ?? wayHome(spot, spot.angle));
      }
      if (shutOut !== undefined) {
        first.add(shutOut);
        order = [shutOut, ...order.filter((index) => index !== shutOut)];
      }
    } while (shutOut !== undefined);
    for (const index of pending) {
      this.doors.set(ids[index], chosen[index]);
      this.spots[index].doorAngle = chosen[index];
    }
  }

  /**
   * The radial animation uses the same ground clearance as the following walk.
   * If a helper finishes while detouring, it walks back around the obstruction.
   */
  doorStep(parent: Point, point: Point, from: Point, reach: number): Point {
    if (this.walkBudget === undefined) return point;
    const ownStop = this.ownStation ?? STOPS.find((stop) => distance(stop, parent) < 0.01);
    const start = { x: (from.x - parent.x) / reach, z: (from.z - parent.z) / reach };
    // Check the whole step in the moving parent's frame as well as on the ground.
    const relativeFrom = {
      x: start.x + this.parentStep.x / reach,
      z: start.z + this.parentStep.z / reach,
    };
    const goal = { x: point.x / reach, z: point.z / reach };
    const minRadius = Math.min(DOOR_INNER_RADIUS, distance(relativeFrom, ORIGIN));
    const clear = (candidate: Point) =>
      squaredDistanceToWalk(relativeFrom, candidate, ORIGIN) + 1e-8 >= minRadius ** 2 &&
      clearsGround(from, atWorld(parent, candidate, reach), BODY_MARGIN * reach, ownStop);
    const aim =
      clearDoorTarget(goal, clear) ?? this.towardTrail(parent, goal, from, reach, ownStop);
    const next = followStep(start, aim, this.walkBudget / reach, clear, () => true);
    return { x: next.x * reach, z: next.z * reach };
  }

  // When a helper falls behind a landmark, the parent's recent route offers
  // waypoints around it. Only use a waypoint the helper can actually walk to.
  private towardTrail(
    parent: Point,
    goal: Point,
    from: Point,
    reach: number,
    ownStop?: Point,
  ): Point {
    const margin = BODY_MARGIN * reach;
    if (clearsGround(from, atWorld(parent, goal, reach), margin, ownStop)) return goal;
    let shortest = Infinity;
    let aim = goal;
    for (const [index, waypoint] of this.trail.entries()) {
      const gap = distance(from, waypoint);
      const length = gap + (this.trail.length - index) * TRAIL_SPACING;
      if (gap > 0.12 && length < shortest && clearsGround(from, waypoint, margin, ownStop)) {
        shortest = length;
        aim = { x: (waypoint.x - parent.x) / reach, z: (waypoint.z - parent.z) / reach };
      }
    }
    return aim;
  }
}

/** The work spot for one member, optionally adjusted for the parent's live city anchor. */
export function workSpot(index: number, reach: number, parent?: Point): Spot {
  if (parent) return new CrewFormation().at(parent, reach, index + 1)[index];
  const base = ROW[index % ROW.length] ?? FIRST_SPOT;
  return {
    angle: base.angle,
    radius: (base.radius + ROW_STEP * Math.floor(index / ROW.length)) * reach,
  };
}

export function markerSpot(reach: number): Spot {
  return { angle: 2.4, radius: FIRST_RADIUS * reach };
}
