import { partCorners } from "../../buildings/Buildings.tsx";
import { buildingParts } from "../../buildings/parts.ts";
import { rayHitsBox, viewDirection } from "../../interaction/occlusion.ts";
import {
  CITY_CAMERA,
  CITY_LAYOUT,
  type Footprint,
  fitZoom,
  projectToScreen,
  type QueueArm,
  type WorkstationSlot,
} from "../../layout/index.ts";
import { CREW_INDIVIDUAL_LIMIT } from "./crew.ts";

// Where a family stands around its parent (+z is the front). Distances are for a full-size
// parent and shrink with `reach`. The "+N crew" marker has its own spot to the side.

const FIRST_RADIUS = 1.5;
// A little farther at a workstation, where the parent's tools and palm take room.
const STATION_RADIUS = 1.66;
const STATION_OUT = [0, 0.25];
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
const WAY_SEARCH_LIMIT = 16;
const BODY_MARGIN = 0.2;
// People in line stand too close together for the margin kept around other stops. This is the
// room a helper body and a standing person need between their centres.
const LINE_CLEARANCE = 0.52;
/** A place this near the parent is its own. */
const OWN_PLACE = 0.3;
// Waiting places looked at in each area: twelve, and one more in each arm behind the last.
const LINE_PLACES = 14;
// Someone in line has room for doors only across the front, so helpers head for its sides first.
const LINE_DOOR_ANGLE = Math.PI * 0.27;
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
// Another session and a helper as they are drawn in the default view, around their feet, as
// [left, top, right, bottom], from test/city/layout/drawnRobot.ts at every heading: the bodies as
// they stand, and of a session that asks its raised palm. A working session's tools swing further
// and may brush a helper: keeping those clear too turns a returning helper so far that it is late
// for its hand-over. Helpers among themselves keep their tools clear as well.
const DRAWN_SESSION = [-27, -84, 27, 10] as const;
const DRAWN_HAND = [14, -82, 44, -44] as const;
const DRAWN_HELPER = [-17, -58, 17, 7] as const;
const DRAWN_HELPER_AT_WORK = [-29, -58, 29, 7] as const;
// How far apart on screen two helpers, or a helper and its parent, have to stand to be drawn as
// two bodies, from test/city/layout/drawnRobot.ts at every heading, an edge brushing at most.
const PIP_APART = [28, 48] as const;
// Sideways, in front of its parent, behind it.
const PARENT_APART = [32, 52, 70] as const;
const HAND_STEP = 0.05;
const HAND_FAR = 2;
// Where helpers are first placed away from a workstation: their whole figures, box to box.
const BOX_APART = [26, 56] as const;
// At a workstation: two helpers that may both hold up a palm, a helper beside a parent at work,
// and half the width and the height of a helper as it has to miss its parent's palm.
const ROOM_APART = [36, 62] as const;
// From the edge of the ground, so that a helper moved to be seen hangs over it nowhere.
const ROOM_EDGE = 0.4;
const PALMS_APART = 32;
const WORK_SIDE = 36;
const PALM_SIDE = 12;
const PALM_TOP = 52;
const ASIDE_STEPS = 36;
const ASIDE_OUT = [0, 0.3, 0.6, 0.9, 1.2, 1.8, 2.4, 2.9];

interface Point {
  readonly x: number;
  readonly z: number;
}

/** How far from the parent's centre a bot stands at the door, to hand over its cube. */
export function doorRadius(reach: number): number {
  return DOOR_RADIUS * reach;
}

/**
 * The distance factor for a family whose parent is of `parentGeneration` (0: not a subagent).
 * Robots keep their size at every generation, so every family spreads over the same ground.
 */
export function reachOf(_parentGeneration: number): number {
  return 1;
}

/** How far from its parent a helper is drawn at least: facing it, all four boots have room. */
export function handoverRadius(parentGeneration: number): number {
  return parentGeneration < 1 ? 1.05 : 0.9;
}

/**
 * `place` moved straight out until a helper there stands clear of its parent: its `hand` where
 * the formation chose one. Only the drawing uses this: the helper stops a little earlier on the
 * way that was planned for it. A frame passes its own `out`, so that it allocates nothing.
 */
export function clearOfParent(
  place: Point,
  parentGeneration: number,
  spotRadius: number,
  out: { x: number; z: number } = { x: 0, z: 0 },
  hand = handoverRadius(parentGeneration),
): Point {
  const radius = Math.hypot(place.x, place.z);
  const clear = Math.max(handoverRadius(parentGeneration), hand);
  if (radius >= Math.max(clear, spotRadius) || radius === 0) return place;
  const door = Math.min(doorRadius(reachOf(parentGeneration)), spotRadius);
  const way = spotRadius > door ? Math.max(0, (radius - door) / (spotRadius - door)) : 0;
  const farther = (clear + way * Math.max(0, spotRadius - clear)) / radius;
  out.x = place.x * farther;
  out.z = place.z * farther;
  return out;
}

/**
 * Where a helper planned at `planned` is drawn: moved as far as `clearOfParent` moves the place
 * it was headed for, so that a step around something is drawn no longer than it is.
 */
export function drawnAside(
  planned: Point,
  desired: Point,
  parentGeneration: number,
  spot: Spot,
  out: { x: number; z: number } = { x: 0, z: 0 },
): Point {
  const clear = clearOfParent(desired, parentGeneration, spot.radius, out, spot.hand);
  const x = planned.x + (clear.x - desired.x);
  const z = planned.z + (clear.z - desired.z);
  out.x = x;
  out.z = z;
  return out;
}

/**
 * Whether helpers are to keep off a session at `point`: it asks for something, or stands at a
 * workstation. Anyone else is passing, and helpers that made way for them would never settle.
 */
export function standsBy(point: Point, asking: boolean): boolean {
  return asking || slots.some((slot) => squaredGap(slot, point) < 1e-4);
}

export interface Spot {
  /** Radians from the front, around the vertical axis. */
  readonly angle: number;
  readonly radius: number;
  /** Where this bot's way meets the door, when that is not straight in from its spot. */
  readonly doorAngle?: number | undefined;
  /** How far out it stands there, to be drawn apart from its parent and the others. */
  readonly hand?: number | undefined;
  /** Where it is drawn handing over, when its door leaves no room for that. */
  readonly handAngle?: number | undefined;
}

/**
 * Where a bot's feet are, in the parent's frame, `outward` of the way from the door to its spot.
 * `angle` is the direction it faces on the way out.
 */
export function groundSpot(
  spot: Spot,
  reach: number,
  outward: number,
  from = spot.doorAngle ?? spot.angle,
) {
  const door = Math.min(doorRadius(reach), spot.radius);
  const radius = door + (spot.radius - door) * outward;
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
// The first places of each line, by the navigator's rule: dealt to the arms in turn.
const WAITING_PLACES: readonly Point[] = areas.flatMap(({ queue }) =>
  Array.from({ length: LINE_PLACES }, (_, index) => {
    const arm = queue[index % queue.length] as QueueArm;
    return { x: arm.x + Math.floor(index / queue.length) * arm.step, z: arm.z };
  }),
);
const WORKSTATIONS = new Set<Point>(slots);
const NODES = new Map(graph.nodes.map((node) => [node.id, node]));
const MARKER = offset(markerSpot(1));
const ZOOM = fitZoom(DESKTOP, CITY_CAMERA, CITY_LAYOUT);
const screenOrigin = projectToScreen({ ...ORIGIN, y: 0 }, ZOOM, DESKTOP, CITY_CAMERA);
const screenX = projectToScreen({ x: 1, y: 0, z: 0 }, ZOOM, DESKTOP, CITY_CAMERA);
const screenZ = projectToScreen({ x: 0, y: 0, z: 1 }, ZOOM, DESKTOP, CITY_CAMERA);

// Each part of a building as the default view draws it: its outline on screen, and its box for
// whether it stands between a point and the viewer.
const TOWARD = viewDirection(CITY_CAMERA.azimuth, CITY_CAMERA.elevation, { x: 0, y: 0, z: 0 });
const PART_OUTLINES = areas.flatMap(buildingParts).map((part) => {
  const corners = partCorners(part);
  const outline = hull(
    corners.map((corner) => projectToScreen(corner, ZOOM, DESKTOP, CITY_CAMERA)),
  );
  const along = (axis: "x" | "y" | "z") => corners.map((corner) => corner[axis]);
  return {
    outline,
    left: Math.min(...outline.map(({ x }) => x)),
    right: Math.max(...outline.map(({ x }) => x)),
    top: Math.min(...outline.map(({ y }) => y)),
    bottom: Math.max(...outline.map(({ y }) => y)),
    box: {
      minX: Math.min(...along("x")),
      maxX: Math.max(...along("x")),
      minY: Math.min(...along("y")),
      maxY: Math.max(...along("y")),
      minZ: Math.min(...along("z")),
      maxZ: Math.max(...along("z")),
    },
  };
});

type OnScreen = { readonly x: number; readonly y: number };
function turns(o: OnScreen, a: OnScreen, b: OnScreen): number {
  return (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
}

/** The convex outline of `points`, going round one way. */
function hull(points: OnScreen[]): OnScreen[] {
  const sorted = points.sort((a, b) => a.x - b.x || a.y - b.y);
  const half = (from: readonly OnScreen[]) => {
    const chain: OnScreen[] = [];
    for (const point of from) {
      while (
        chain.length > 1 &&
        turns(chain.at(-2) as OnScreen, chain.at(-1) as OnScreen, point) <= 0
      )
        chain.pop();
      chain.push(point);
    }
    return chain.slice(0, -1);
  };
  return [...half(sorted), ...half([...sorted].reverse())];
}

// Points of a standing helper on screen, around its feet: across it, then up its head and body.
const ACROSS = [-13, -6, 0, 6, 13];
const HEAD_UP = [60, 54, 46, 40];
const BODY_UP = [30, 20, 10];
// As much of it as may be behind a building: none of the head, and under a third of it all.
const HIDDEN_LIMIT = 9;
// How many pixels a meter of height is.
const UP_PX = ZOOM * Math.sqrt(1 - TOWARD.y ** 2);
const RIGHT = { x: (screenX.x - screenOrigin.x) / ZOOM, z: (screenZ.x - screenOrigin.x) / ZOOM };

/** Whether the default view shows the head and most of the body of a helper standing at `at`. */
function inView(at: Point): boolean {
  const feet = projectToScreen({ x: at.x, y: 0, z: at.z }, ZOOM, DESKTOP, CITY_CAMERA);
  // Asked for thousands of places where nothing near is in view: no list is made unless needed.
  let near: typeof PART_OUTLINES | undefined;
  for (const part of PART_OUTLINES) {
    if (part.left >= feet.x + 13 || part.right <= feet.x - 13) continue;
    if (part.top >= feet.y - 10 || part.bottom <= feet.y - 60) continue;
    near ??= [];
    near.push(part);
  }
  if (near === undefined) return true;
  const hidden = (across: number, up: number) => {
    const x = at.x + (RIGHT.x * across) / ZOOM;
    const z = at.z + (RIGHT.z * across) / ZOOM;
    const point = { x: feet.x + across, y: feet.y - up };
    // The box first: it is the cheaper of the two, and rules most parts out.
    return near.some(
      ({ outline, box }) =>
        rayHitsBox(x, up / UP_PX, z, TOWARD.x, TOWARD.y, TOWARD.z, box, 0) &&
        outline.every(
          (from, i) => turns(from, outline[(i + 1) % outline.length] as OnScreen, point) >= 0,
        ),
    );
  };
  if (HEAD_UP.some((up) => ACROSS.some((across) => hidden(across, up)))) return false;
  const behind = BODY_UP.flatMap((up) => ACROSS.filter((across) => hidden(across, up)));
  return behind.length <= HIDDEN_LIMIT;
}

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

/**
 * The places around a parent that waits in line, where others may be standing. A parent
 * anywhere else has none, so its helpers stand where they always have.
 */
function lineAround(parent: Point): readonly Point[] {
  const own = WAITING_PLACES.find((place) => distance(place, parent) < 0.01);
  return own ? WAITING_PLACES.filter((place) => place !== own) : [];
}

/** First choices with the most room between them and the doors already in use come first. */
function farthestFromDoors(taken: readonly (readonly Point[])[]): readonly Placement[] {
  const doors = taken.flatMap(([door]) => (door ? [Math.atan2(door.x, door.z)] : []));
  const room = ({ angle }: Spot) =>
    Math.min(
      ...doors.map(
        (door) => Math.PI - Math.abs((Math.abs(angle - door) % (2 * Math.PI)) - Math.PI),
      ),
    );
  return doors.length ? [...FIRST_CHOICES].sort((a, b) => room(b) - room(a)) : FIRST_CHOICES;
}

const clearsLine = (from: Point, to: Point, line: readonly Point[]) =>
  line.every((place) => squaredDistanceToWalk(from, to, place) >= LINE_CLEARANCE ** 2);

/** The door a helper of someone in line tries first: the side its spot is on. */
const sideDoor = (spot: Spot, line: readonly Point[]) =>
  line.length ? Math.sign(spot.angle) * LINE_DOOR_ANGLE : undefined;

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
      // A helper that has ended up inside a stop's room may still step out of it.
      const room = Math.min(stopRadius(stop, margin) ** 2, squaredGap(from, stop));
      return (
        squaredGap(target, stop) + 1e-8 >= room &&
        squaredDistanceToWalk(from, target, stop) + 1e-8 >= room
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

/**
 * At a workstation a helper also keeps off its parent's raised palm, and two helpers leave room
 * for theirs.
 */
function clearsAtWork(point: Point, neighbor: Point): boolean {
  const { dx, dy } = screenGap(point, neighbor);
  if (neighbor !== ORIGIN) return Math.abs(dx) >= PALMS_APART || Math.abs(dy) >= PIP_APART[1];
  const [left, top, right, bottom] = DRAWN_HAND;
  const offHand =
    dx - PALM_SIDE >= right || dx + PALM_SIDE <= left || dy - PALM_TOP >= bottom || dy <= top;
  const [, front, behind] = PARENT_APART;
  const offBody = Math.abs(dx) >= WORK_SIDE || dy >= front || -dy >= behind;
  return offHand && offBody && clearsOnScreen(point, ORIGIN);
}

/** Away from a workstation: whether two helpers' whole figures are apart, box to box. */
function clearsBoxes(point: Point, other: Point, reach: number): boolean {
  const { dx, dy } = screenGap(point, other);
  return Math.abs(dx) * reach >= BOX_APART[0] || Math.abs(dy) * reach >= BOX_APART[1];
}

function firstChoices(radius = FIRST_RADIUS) {
  const firstAngles = [FIRST_SPOT.angle];
  for (let step = 1; step <= 18; step++) {
    firstAngles.push(
      FIRST_SPOT.angle + (step * Math.PI) / 18,
      FIRST_SPOT.angle - (step * Math.PI) / 18,
    );
  }
  return firstAngles.map((angle) => asPlacement({ angle, radius }));
}

const FIRST_CHOICES = firstChoices();

function buildStationFormations() {
  const candidates = gridPoints(7);
  // Nobody stands where somebody waits in line: the formation is the same whoever walked there.
  const safe = (parent: WorkstationSlot, point: Point) =>
    clearApproach(parent, point, distance(point, ORIGIN), 1, parent, SLOT_CLEARANCE) &&
    WAITING_PLACES.every(
      (place) => squaredGap(place, worldPoint(parent, point)) >= LINE_CLEARANCE ** 2,
    );

  const stations = slots
    .map((station) => {
      const workshop = station.areaId === "workshop";
      const available = candidates.filter(
        (point) => (!workshop || Math.abs(point.x) <= 2 * GRID_STEP) && safe(station, point),
      );
      // Where the line beside a desk takes the place, farther out before anywhere else.
      const outward = STATION_OUT.map((out) => firstChoices(STATION_RADIUS + out));
      const first = outward[0]
        .flatMap((_, turn) => outward.map((choices) => choices[turn]))
        .find(
          (point) =>
            safe(station, point) &&
            clearsAtWork(point, ORIGIN) &&
            inView(worldPoint(station, point)),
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
    // Room for raised palms first; a station without it settles for the bodies.
    for (const apart of [clearsAtWork, clearsOnScreen]) {
      // The three a family shows: each where the view shows it.
      const siblings = choices.filter(
        (point) =>
          unoccupied(station, point) &&
          apart(point, ORIGIN) &&
          apart(point, points[0]) &&
          inView(worldPoint(station, point)),
      );
      for (const [index, second] of siblings.entries()) {
        const third = siblings
          .slice(index + 1)
          .find((point) => distance(point, second) >= HELPER_CLEARANCE && apart(point, second));
        if (!third) continue;
        points.push(second, third);
        reserved.push(worldPoint(station, second), worldPoint(station, third));
        break;
      }
      if (points.length > 1) break;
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
// As far from the parent as a helper goes to stay in view.
const NEAR_M = 4.2;
const NEAR_GRID = [...FIRST_CHOICES, ...FALLBACK_GRID.filter(({ radius }) => radius <= NEAR_M)];
const FINE_STEP = 0.2;
const FINE_GRID = Array.from({ length: (2 * NEAR_M) / FINE_STEP + 1 }, (_, i) => i * FINE_STEP)
  .flatMap((x, _, steps) =>
    steps.map((z) => asPlacement(spotFrom({ x: x - NEAR_M, z: z - NEAR_M }))),
  )
  .filter(({ radius }) => radius <= NEAR_M)
  .sort((a, b) => a.radius - b.radius);
// The usual ways round a parent, the closest for where a wall or a stop leaves no wider one.
const WAYPOINTS = [
  ...FIRST_CHOICES,
  ...TRAVEL_FORMATION,
  ...FOLLOW_DIRECTIONS.map(({ x, z }) => ({ x: x * 0.9, z: z * 0.9 })),
];
const AT_PARENT = asPlacement({ angle: FIRST_SPOT.angle, radius: 0 });

function parkingPath(
  start: Point,
  goal: Point,
  clear: (from: Point, to: Point) => boolean,
): Point[] {
  if (clear(start, goal)) return [goal];
  // Search a fixed set of waypoints only when an arriving helper needs a detour. Keep the
  // resulting waypoints so it can round a corner without retargeting each frame.
  const near = pathThrough(start, goal, WAYPOINTS, clear);
  if (near.length) return near;
  // Around a building or a stop the usual places give no way: every point of the ground will do.
  const reach = Math.max(distance(start, ORIGIN), distance(goal, ORIGIN)) + 1.5;
  const ground = FALLBACK_GRID.filter(({ radius }) => radius <= reach);
  return pathThrough(start, goal, ground, clear);
}

function pathThrough(
  start: Point,
  goal: Point,
  waypoints: readonly Point[],
  clear: (from: Point, to: Point) => boolean,
): Point[] {
  const points = [start, goal, ...waypoints];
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

/** Whether one point of a way will do, coming from the point before it. */
type Footstep = (point: Point, previous: Point) => boolean;

/**
 * A bot's whole way between the door and its spot, sampled in the parent's full-size frame.
 * Given `clear`, tracing stops at the first step that fails it and there is no way.
 */
function wayHome(spot: Spot, doorAngle: number): Point[];
function wayHome(spot: Spot, doorAngle: number, clear: Footstep): Point[] | undefined;
function wayHome(spot: Spot, doorAngle: number, clear?: Footstep): Point[] | undefined {
  const turn = Math.atan2(Math.sin(spot.angle - doorAngle), Math.cos(spot.angle - doorAngle));
  const length = Math.abs(spot.radius - DOOR_RADIUS) + Math.abs(turn) * spot.radius;
  const steps = Math.max(1, Math.ceil(length / PATH_STEP));
  const traced = { angle: spot.angle, radius: spot.radius, doorAngle };
  const way: Point[] = [];
  for (let step = 0; step <= steps; step++) {
    const point = groundSpot(traced, 1, step / steps);
    if (clear && !clear(point, way[step - 1] ?? point)) return;
    way.push(point);
  }
  return way;
}

const keepsApart = (way: readonly Point[], taken: readonly (readonly Point[])[]) =>
  way.every((point) =>
    taken.every((other) => other.every((near) => squaredGap(point, near) >= WAY_CLEARANCE ** 2)),
  );

/** Where `spot` can meet the door so that its way stays clear of the ways already taken. */
function freeWay(
  spot: Spot,
  taken: readonly (readonly Point[])[],
  onFoot: Footstep,
  preferred = spot.angle,
): { angle: number; way: Point[] } | undefined {
  // No door position helps a spot that is itself in the way.
  if (!keepsApart([offset(spot)], taken)) return;
  const clear: Footstep = (point, previous) =>
    keepsApart([point], taken) && onFoot(point, previous);
  const turns = Math.round(Math.PI / DOOR_TURN_STEP);
  for (let step = -1; step <= turns; step++) {
    for (const side of step > 0 ? [-1, 1] : [1]) {
      const angle = step < 0 ? preferred : spot.angle + side * step * DOOR_TURN_STEP;
      // Most door positions are ruled out by the door itself, without tracing the way.
      const door = offset({ angle, radius: Math.min(DOOR_RADIUS, spot.radius) });
      if (!clear(door, door)) continue;
      const way = wayHome(spot, angle, clear);
      if (way) return { angle, way };
    }
  }
}

/** Whether a step of a way has ground to walk on. */
function onGround(parent: Point, reach: number, ownStop?: Point): Footstep {
  const line = lineAround(parent);
  return (point, previous) => {
    const to = atWorld(parent, point, reach);
    const from = atWorld(parent, previous, reach);
    return clearsGround(from, to, BODY_MARGIN * reach, ownStop) && clearsLine(from, to, line);
  };
}

/** Screen pixels from `other` to `point`, both on the ground. */
function screenGap(point: Point, other: Point): { dx: number; dy: number } {
  const x = point.x - other.x;
  const z = point.z - other.z;
  return {
    dx: x * (screenX.x - screenOrigin.x) + z * (screenZ.x - screenOrigin.x),
    dy: x * (screenX.y - screenOrigin.y) + z * (screenZ.y - screenOrigin.y),
  };
}

function drawnApart(point: Point, others: readonly Point[]): boolean {
  const own = screenGap(point, ORIGIN);
  const [side, front, behind] = PARENT_APART;
  if (Math.abs(own.dx) < side && own.dy < front && -own.dy < behind) return false;
  return others.every((other) => {
    const { dx, dy } = screenGap(point, other);
    return Math.abs(dx) >= PIP_APART[0] || Math.abs(dy) >= PIP_APART[1];
  });
}

/**
 * How far out a helper on the way `angle` hands over: the nearest point towards its place where
 * it is drawn apart from its parent and the `taken` handovers, and its place where there is none.
 */
function handAt(angle: number, place: number, taken: readonly Point[]): number {
  let radius = Math.min(handoverRadius(0), place);
  while (radius < place && !drawnApart(offset({ angle, radius }), taken)) {
    radius = Math.min(place, radius + HAND_STEP);
  }
  return radius;
}

/**
 * A family's reusable allocation for its current anchor and visible size. Where it stands once its
 * parent does is chosen by a second one that never sees it walk, so that it comes from where the
 * parent stops and who is there, not from how often anybody looked on the way. The first walks
 * its helpers to those places.
 */
export class CrewFormation {
  private chooser: CrewFormation | undefined;
  private chosenFor: string | undefined;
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
  private stepped = false;
  /** The places to walk to while the parent stands; none while it is on its way. */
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
  private readonly spots: {
    angle: number;
    radius: number;
    doorAngle?: number | undefined;
    hand?: number | undefined;
    handAngle?: number | undefined;
  }[] = [];
  private readonly overflow: Placement[] = [];
  private readonly doors = new Map<string, number>();
  private readonly hands = new Map<string, number | undefined>();
  private readonly straight = new Set<string>();

  /** Set on the one that picks the standing places: it walks nobody. */
  private readonly chooses: boolean;

  constructor(chooses = false) {
    this.chooses = chooses;
  }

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
      // Arrived: what was carried along on the way is looked at where it now is.
      !this.stepped &&
      !this.settling &&
      (continuous || !this.following)
    ) {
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
    this.stepped = moved && keepPlaces;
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
    const line = lineAround(parent);
    // Standing, the family leaves every other desk and place in line to whoever may take it.
    const theirs =
      moved && keepPlaces
        ? []
        : [...slots, ...WAITING_PLACES].filter((place) => distance(place, parent) > OWN_PLACE);
    const leavesPlaces = (spot: Point) => {
      const at = atWorld(parent, spot, reach);
      return theirs.every((place) => squaredGap(at, place) >= LINE_CLEARANCE ** 2);
    };
    const clear = (spot: Placement) => {
      if (!leavesPlaces(spot)) return false;
      const door = (DOOR_RADIUS * reach) / spot.radius;
      return (
        clearApproach(parent, spot, spot.radius, reach, ownStop) &&
        clearsLine(
          { x: parent.x + spot.x * door, z: parent.z + spot.z * door },
          atWorld(parent, spot, reach),
          line,
        )
      );
    };
    const spaced = (spot: Point) =>
      this.occupied.every((other) => squaredGap(spot, other) >= HELPER_CLEARANCE ** 2);
    const courierOffset = courier && {
      x: (courier.x - parent.x) / reach,
      z: (courier.z - parent.z) / reach,
    };
    const visible = (spot: Point) =>
      clearsOnScreen(spot, ORIGIN, reach) &&
      (!courierOffset || clearsOnScreen(spot, courierOffset, reach, true)) &&
      this.visible.every(
        (other) =>
          clearsOnScreen(spot, other, reach) &&
          (station !== undefined || keepPlaces || clearsBoxes(spot, other, reach)),
      );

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
    if (moved || courierMoved || !sameMembers || !keepPlaces) {
      this.parkedPaths.length = 0;
      this.parkedCount = 0;
    }
    if (!keepPlaces) {
      this.doors.clear();
      this.hands.clear();
      this.straight.clear();
    }
    // Still, or seen afresh after a gap: the places are the chosen ones, and so are their doors.
    const still = !this.chooses && (!keepPlaces || (!moved && !courierMoved));
    this.parkedTargets = still ? this.choose(parent, reach, count, courier, memberIds) : [];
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
        parking
          ? distance(parking, spot) < 1e-8
          : preserveOffsets ||
            ((!firstRow || visible(spot)) &&
              leavesPlaces(spot) &&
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
    const planning = this.chooses;
    const onFoot = onGround(parent, reach, ownStop);
    const taken: Point[][] = [];
    for (const [index, spot] of this.placements.entries()) {
      const door = this.doors.get(this.idAt(index));
      if (planning && spot && door !== undefined) taken.push(wayHome(spot, door));
    }

    // Whether a point of the fine grid is shown and open ground: the same for every helper.
    const open = new Map<Placement, boolean>();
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
          (++searches > WAY_SEARCH_LIMIT ||
            !!freeWay(candidate, taken, onFoot, sideDoor(candidate, line))));
      // Judged where it is drawn, which is never nearer its parent than a hand-over.
      const seen = (spot: Placement) =>
        inView(atWorld(parent, clearOfParent(spot, 0, spot.radius), reach));
      let onlyInView = planning;
      const fits = (candidate: Placement) =>
        (!firstRow || visible(candidate)) &&
        spaced(candidate) &&
        clear(candidate) &&
        (!onlyInView || seen(candidate)) &&
        leavesWay(candidate);
      let spot = held;
      const displaced = held ? undefined : this.previous[index];
      spot ??= parking;
      // First a place the default view shows, near the parent; only then one behind a building.
      if (!spot && planning && firstRow && !station) {
        const usual = line.length ? farthestFromDoors(taken) : [approach, travel];
        // A place found for being seen keeps more room than the usual ones are known to have.
        const roomy = (c: Placement) => {
          const at = atWorld(parent, c, reach);
          const own = screenGap(c, ORIGIN);
          return (
            Math.min(bounds.maxX - Math.abs(at.x), bounds.maxZ - Math.abs(at.z)) >= ROOM_EDGE &&
            (Math.abs(own.dx) >= PARENT_APART[0] ||
              own.dy >= ROOM_APART[1] ||
              -own.dy >= PARENT_APART[2]) &&
            this.visible.every((other) => {
              const { dx, dy } = screenGap(c, other);
              return Math.abs(dx) >= ROOM_APART[0] || Math.abs(dy) >= ROOM_APART[1];
            })
          );
        };
        const shown = (c: Placement | undefined) => !!c && fits(c);
        // In view, with a way home on the ground, whatever ways the others take.
        const straightIn = (c: Placement) => {
          if (!spaced(c)) return false;
          let ground = open.get(c);
          if (ground === undefined) {
            ground = seen(c) && clear(c);
            open.set(c, ground);
          }
          return ground && !!freeWay(c, [], onFoot, sideDoor(c, line));
        };
        spot =
          usual.find(shown) ??
          NEAR_GRID.find((c) => roomy(c) && fits(c)) ??
          // Better seen, between the usual places and with its way home straight in, than behind
          // a building.
          FINE_GRID.find((c) => roomy(c) && straightIn(c)) ??
          // A line leaves no more room than a hand-over needs.
          (line.length
            ? FINE_GRID.find((c) => drawnApart(c, this.visible) && straightIn(c))
            : undefined);
      }
      onlyInView = false;
      // In line the door has little room, so helpers are spread around what there is.
      if (!spot && plans && line.length) {
        const spread = farthestFromDoors(taken);
        // Better partly behind the parent on screen than standing in another helper's way.
        spot =
          spread.find(fits) ??
          spread.find((candidate) => spaced(candidate) && clear(candidate) && leavesWay(candidate));
      }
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
            const way = (besides: readonly Point[]) =>
              parkingPath(
                previous,
                parking,
                (start, end) =>
                  clearsDoor(start, end) &&
                  besides.every(
                    (sibling) =>
                      squaredDistanceToWalk(start, end, sibling) + 1e-8 >= HELPER_CLEARANCE ** 2,
                  ) &&
                  clearFooting(parent, end, reach, atWorld(parent, start, reach), ownStop),
              );
            path = way(parked);
            if (!path.length) path = way([]);
            this.parkedPaths[index] = path;
          }
          if (path[0] && distance(previous, path[0]) < 1e-8) path.shift();
          aim = path[0] ?? previous;
        } else if (displaced.radius > this.assignedRadii[index] + MAX_OFFSET_DRIFT) {
          aim = this.towardTrail(parent, goal, from, reach, ownStop);
        }
        const step = (spacing: (point: Point) => boolean) =>
          followStep(
            previous,
            aim,
            stride,
            (point) => spacing(point) && clearFooting(parent, point, reach, from, ownStop),
            (point) => !!parking || !firstRow || visible(point),
            !!parking,
          );
        spot =
          aim === previous ? displaced : step((point) => clearsSiblings(index, previous, point));
        // Two that have to change sides pass each other: each must reach its chosen place.
        if (parking && aim !== previous && distance(previous, spot) < 1e-8) spot = step(() => true);
        this.settling ||=
          moved || distance(previous, spot) > 1e-8 || (!!parking && distance(spot, parking) > 1e-8);
      }
      // Exceptionally large families can share reachable ground after exhausting the grid.
      // Keep their bots individually represented so their attention cues still draw.
      spot ??= this.overflow.length
        ? this.overflow[overflow++ % this.overflow.length]
        : (this.occupied[0] ?? AT_PARENT);
      this.placements[index] = spot;
      if (plans) {
        // With no free way, it goes straight in.
        const found = freeWay(spot, taken, onFoot, sideDoor(spot, line));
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
    this.assignDoors(parent, reach);
    return this.spots;
  }

  private idAt(index: number): string {
    return this.memberIds?.[index] ?? String(index);
  }

  /** The places the family stands in with its parent still here, and their ways to the door. */
  private choose(
    parent: Point,
    reach: number,
    count: number,
    courier: Point | undefined,
    memberIds: readonly string[] | undefined,
  ): readonly Placement[] {
    let chooser = this.chooser;
    // Who comes and goes while the parent stands leaves the others where they are.
    if (
      !chooser ||
      chooser.x !== parent.x ||
      chooser.z !== parent.z ||
      chooser.reach !== reach ||
      chooser.courierX !== courier?.x ||
      chooser.courierZ !== courier?.z
    ) {
      chooser = new CrewFormation(true);
      this.chooser = chooser;
      this.chosenFor = undefined;
    }
    // Asked on every frame it stands: the choosing is done again only for another crew.
    const crew = `${count} ${memberIds?.join(" ") ?? ""}`;
    if (crew !== this.chosenFor) {
      chooser.at(parent, reach, count, 0, courier, memberIds);
      this.chosenFor = crew;
    }
    this.doors.clear();
    for (const [id, door] of chooser.doors) this.doors.set(id, door);
    this.hands.clear();
    for (const [id, hand] of chooser.hands) this.hands.set(id, hand);
    this.straight.clear();
    for (const id of chooser.straight) this.straight.add(id);
    return chooser.placements as Placement[];
  }

  /**
   * Give each helper of a group its own way to the door, clear of every other helper's whole
   * way, so the order and timing of their returns do not matter. A helper keeps its way while
   * others come and go.
   */
  private assignDoors(parent: Point, reach: number): void {
    const ids = this.spots.map((_, index) => this.idAt(index));
    for (const id of this.doors.keys()) if (!ids.includes(id)) this.doors.delete(id);
    for (const id of this.hands.keys()) {
      if (!ids.includes(id)) {
        this.hands.delete(id);
        this.straight.delete(id);
      }
    }
    const pending: number[] = [];
    for (const [index, id] of ids.entries()) {
      const kept = this.doors.get(id);
      this.spots[index].doorAngle = kept;
      if (index < DOOR_GROUP_LIMIT && kept === undefined) pending.push(index);
    }
    if (pending.length === 0) {
      this.assignHands(ids);
      return;
    }

    const spots = this.spots.map(({ angle, radius }) => ({ angle, radius: radius / reach }));
    const taken = spots.slice(0, DOOR_GROUP_LIMIT).flatMap((spot, index) => {
      const kept = this.doors.get(ids[index]);
      return kept === undefined ? [] : [wayHome(spot, kept)];
    });

    const ownStop = this.ownStation ?? STOPS.find((stop) => distance(stop, parent) < 0.01);
    const onFoot = onGround(parent, reach, ownStop);
    const line = lineAround(parent);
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
        const preferred = kept ?? sideDoor(spot, line);
        const found = freeWay(spot, [...ways, ...waiting], onFoot, preferred);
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
    this.assignHands(ids);
  }

  /**
   * Each helper drawn beside its parent keeps its own handover point, apart from the others. One
   * first seen beyond those has none, and neither has one that set out alone: it has no others
   * to keep apart from, and comes right up to its parent. Neither is moved by who joins later.
   */
  private assignHands(ids: readonly string[]): void {
    const taken: Point[] = [];
    // Where it is drawn handing over: by its door, or straight out from its parent.
    const at = (index: number, radius: number) => {
      const { doorAngle, angle } = this.spots[index];
      return offset({
        angle: this.straight.has(ids[index]) ? angle : (doorAngle ?? angle),
        radius,
      });
    };
    for (const [index, id] of ids.entries()) {
      if (!this.hands.has(id)) continue;
      const kept = this.hands.get(id) ?? Math.min(handoverRadius(0), this.spots[index].radius);
      taken.push(at(index, kept));
    }
    for (const [index, id] of ids.entries()) {
      const spot = this.spots[index];
      if (!this.hands.has(id)) {
        const shown = ids.length > 1 && index < CREW_INDIVIDUAL_LIMIT;
        const angle = spot.doorAngle ?? spot.angle;
        let hand = shown ? handAt(angle, spot.radius, taken) : undefined;
        // No room along the way its door is on: it is drawn straight out from its parent,
        // where there is room there. It never gets as near as the door, so nothing is in the way.
        // So is one far out: swinging round to the door from there, it can pass somebody.
        if (
          hand !== undefined &&
          angle !== spot.angle &&
          (hand === spot.radius || hand > HAND_FAR)
        ) {
          const straight = handAt(spot.angle, spot.radius, taken);
          if (
            hand > HAND_FAR ||
            drawnApart(offset({ angle: spot.angle, radius: straight }), taken)
          ) {
            hand = straight;
            this.straight.add(id);
          }
        }
        this.hands.set(id, hand);
        taken.push(at(index, hand ?? Math.min(handoverRadius(0), spot.radius)));
      }
      const hand = this.hands.get(id);
      spot.hand = hand === undefined ? undefined : Math.min(hand, spot.radius);
      spot.handAngle = this.straight.has(id) ? spot.angle : undefined;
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

/** A session standing by; one that asks holds its hand up. */
type Bystander = Point & { readonly asking?: boolean };

/** Whether a helper at `point` and the session at `other` are drawn apart. */
function clearsSession(point: Point, other: Bystander): boolean {
  const x = point.x - other.x;
  const z = point.z - other.z;
  const dx = x * (screenX.x - screenOrigin.x) + z * (screenZ.x - screenOrigin.x);
  const dy = x * (screenX.y - screenOrigin.y) + z * (screenZ.y - screenOrigin.y);
  const [left, top, right, bottom] = DRAWN_HELPER;
  const drawn = other.asking ? [DRAWN_SESSION, DRAWN_HAND] : [DRAWN_SESSION];
  return drawn.every(
    ([fromLeft, fromTop, fromRight, fromBottom]) =>
      dx + left >= fromRight ||
      dx + right <= fromLeft ||
      dy + top >= fromBottom ||
      dy + bottom <= fromTop,
  );
}

/** Whether two helpers' bodies are drawn apart. */
function clearsHelper(point: Point, other: Point): boolean {
  const x = point.x - other.x;
  const z = point.z - other.z;
  const dx = x * (screenX.x - screenOrigin.x) + z * (screenZ.x - screenOrigin.x);
  const dy = x * (screenX.y - screenOrigin.y) + z * (screenZ.y - screenOrigin.y);
  const [left, top, right, bottom] = DRAWN_HELPER_AT_WORK;
  return Math.abs(dx) >= right - left || Math.abs(dy) >= bottom - top;
}

/** Whether a helper can stand at `to`, coming straight from `door`. */
function standsOn(door: Point, to: Point, ownStop?: Point): boolean {
  return (
    to.x >= bounds.minX + BODY_MARGIN &&
    to.x <= bounds.maxX - BODY_MARGIN &&
    to.z >= bounds.minZ + BODY_MARGIN &&
    to.z <= bounds.maxZ - BODY_MARGIN &&
    OBSTACLES.every((footprint) => !crossesFootprint(door, to, footprint, BODY_MARGIN)) &&
    STOPS.every(
      (stop) => stop === ownStop || squaredGap(to, stop) >= stopRadius(stop, BODY_MARGIN) ** 2,
    )
  );
}

/**
 * Where a helper planned at `place`, from its parent's centre, is drawn: there, unless it would
 * cover a session standing by. Then it is turned around the parent, keeping its distance where it
 * can, and only turned where `atDoor`: handing over, it stands at the door. Only the drawing uses
 * this: planned in, it would send helpers to spots they have no way to.
 */
export function asideOfSessions(
  place: Point,
  parent: Point,
  sessions: readonly Bystander[],
  siblings: readonly Point[],
  atDoor = false,
  out: { x: number; z: number } = { x: 0, z: 0 },
  /** Helpers already standing where this one might land, from the parent's centre. */
  taken: readonly Point[] = [],
): Point {
  const beside = sessions.map(({ x, z, asking }) => ({
    x: x - parent.x,
    z: z - parent.z,
    asking: asking === true,
  }));
  const clear = (point: Point) =>
    beside.every((other) => clearsSession(point, other)) &&
    taken.every((other) => clearsHelper(point, other));
  if (clear(place)) return place;
  const radius = Math.hypot(place.x, place.z);
  const angle = Math.atan2(place.x, place.z);
  const ownStop = STOPS.find((stop) => distance(stop, parent) < 0.01);
  const line = lineAround(parent);
  for (const farther of atDoor ? [0] : ASIDE_OUT) {
    for (let step = 0; step <= ASIDE_STEPS / 2; step++) {
      for (const side of step % (ASIDE_STEPS / 2) === 0 ? [1] : [1, -1]) {
        const turned = angle + (side * step * 2 * Math.PI) / ASIDE_STEPS;
        const point = {
          x: Math.sin(turned) * (radius + farther),
          z: Math.cos(turned) * (radius + farther),
        };
        // No building on the way out from the parent's door, and nobody's stop underfoot.
        const door = DOOR_RADIUS / (radius + farther);
        const from = worldPoint(parent, { x: point.x * door, z: point.z * door });
        const to = worldPoint(parent, point);
        if (
          clear(point) &&
          // Handing over, it may touch its parent: that is the point of the visit.
          (atDoor || clearsOnScreen(point, ORIGIN)) &&
          siblings.every(
            (near) => clearsOnScreen(point, near) && distance(point, near) >= HELPER_CLEARANCE,
          ) &&
          standsOn(from, to, ownStop) &&
          clearsLine(to, to, line)
        ) {
          out.x = point.x;
          out.z = point.z;
          return out;
        }
      }
    }
  }
  return place;
}
