import {
  CITY_CAMERA,
  CITY_LAYOUT,
  type Footprint,
  fitZoom,
  projectToScreen,
  type WorkstationSlot,
} from "../../layout/index.ts";
import { subagentScale } from "./generation.ts";

// Where a family stands around its parent (+z is the front). Distances are for a full-size
// parent and shrink with `reach`. The "+N crew" marker has its own spot to the side.

const FIRST_RADIUS = 1.5;
const ROW_STEP = 0.51;

const DOOR_RADIUS = 0.7;
const BODY_MARGIN = 0.2;
const SLOT_CLEARANCE = 0.701;
const HELPER_CLEARANCE = 0.52;
const GRID_STEP = 0.56;
const TRAVEL_GRID_STEP = 0.83;
const TRAVEL_EXTENT = 1.72;
// Start the station transition after the parent has left the passing street lane.
const STATION_BLEND_DISTANCE = 0.4;
const EXPANDED_CREW_SIZE = 21;
const ORIGIN = { x: 0, z: 0 };
const DESKTOP = { width: 1440, height: 900 };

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
const worldPoint = (parent: Point, point: Point) => ({
  x: parent.x + point.x,
  z: parent.z + point.z,
});
const spotFrom = ({ x, z }: Point): Spot => ({ angle: Math.atan2(x, z), radius: Math.hypot(x, z) });

function distanceToWalk(from: Point, to: Point, stop: Point): number {
  const dx = to.x - from.x;
  const dz = to.z - from.z;
  const along = ((stop.x - from.x) * dx + (stop.z - from.z) * dz) / (dx * dx + dz * dz);
  const t = Math.max(0, Math.min(1, along));
  return Math.hypot(from.x + t * dx - stop.x, from.z + t * dz - stop.z);
}

function crossesFootprint(from: Point, to: Point, { cx, cz, halfX, halfZ }: Footprint): boolean {
  let enter = 0;
  let leave = 1;
  for (const [first, last, center, half] of [
    [from.x, to.x, cx, halfX + BODY_MARGIN],
    [from.z, to.z, cz, halfZ + BODY_MARGIN],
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

function buildStationFormations() {
  const { areas, bounds, breakSites, graph, slots } = CITY_LAYOUT;
  const obstacles = [
    ...areas.map(({ footprint }) => footprint),
    ...breakSites.flatMap(({ props }) =>
      props.map(({ x: cx, z: cz, halfX, halfZ }) => ({ cx, cz, halfX, halfZ })),
    ),
  ];
  const occupied = [
    ...slots,
    ...graph.nodes.filter(({ kind }) => kind === "plaza" || kind === "break"),
  ];
  const zoom = fitZoom(DESKTOP, CITY_CAMERA, CITY_LAYOUT);
  const marker = offset(markerSpot(1));
  const grid = Array.from({ length: 15 }, (_, i) => (i - 7) * GRID_STEP);
  const candidates = grid
    .flatMap((x) => grid.map((z) => ({ x, z })))
    .sort((a, b) => distance(a, ORIGIN) - distance(b, ORIGIN));
  const firstAngles = [FIRST_SPOT.angle];
  for (let step = 1; step <= 18; step++) {
    firstAngles.push(
      FIRST_SPOT.angle + (step * Math.PI) / 18,
      FIRST_SPOT.angle - (step * Math.PI) / 18,
    );
  }
  const firstChoices = firstAngles.map((angle) => offset({ angle, radius: FIRST_RADIUS }));

  function safe(parent: WorkstationSlot, point: Point): boolean {
    const target = worldPoint(parent, point);
    const radius = distance(point, ORIGIN);
    if (
      radius < DOOR_RADIUS + 0.05 ||
      target.x < bounds.minX + BODY_MARGIN ||
      target.x > bounds.maxX - BODY_MARGIN ||
      target.z < bounds.minZ + BODY_MARGIN ||
      target.z > bounds.maxZ - BODY_MARGIN ||
      distance(point, marker) < HELPER_CLEARANCE
    ) {
      return false;
    }
    const door = worldPoint(parent, {
      x: (point.x * DOOR_RADIUS) / radius,
      z: (point.z * DOOR_RADIUS) / radius,
    });
    return (
      occupied.every(
        (stop) => stop === parent || distanceToWalk(door, target, stop) >= SLOT_CLEARANCE,
      ) && obstacles.every((footprint) => !crossesFootprint(door, target, footprint))
    );
  }

  // The desktop reserve uses the same courier and helper outlines as the placement trial.
  function clearsOnScreen(point: Point, neighbor: Point): boolean {
    const a = projectToScreen({ ...point, y: 0 }, zoom, DESKTOP, CITY_CAMERA);
    const b = projectToScreen({ ...neighbor, y: 0 }, zoom, DESKTOP, CITY_CAMERA);
    const parent = neighbor === ORIGIN;
    return (
      Math.abs(a.x - b.x) >= (parent ? 30.8 : 24.8) ||
      a.y - b.y >= 46.8 ||
      b.y - a.y >= (parent ? 70.8 : 46.8)
    );
  }

  const stations = slots
    .map((station) => {
      const workshop = station.areaId === "workshop";
      const available = candidates.filter(
        (point) => (!workshop || Math.abs(point.x) <= 2 * GRID_STEP) && safe(station, point),
      );
      const first = firstChoices.find(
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
  return stations.map(({ station, points }) => ({ station, spots: points.map(spotFrom) }));
}

// Compute the bounded set once, so a moving crew only reads a nearby station and interpolates.
const STATION_FORMATIONS = buildStationFormations();

function buildTravelFormation(): Spot[] {
  // Keep the visible siblings separated in the camera projection. The expanded crew fills
  // a compact grid around them, with space for the parent, its door and the crew marker.
  const visible = [
    offset(FIRST_SPOT),
    { x: 0.5, z: -1.53 },
    { x: -TRAVEL_EXTENT, z: TRAVEL_EXTENT },
  ];
  const marker = offset(markerSpot(1));
  const axis = Array.from({ length: 5 }, (_, index) => (index - 2) * TRAVEL_GRID_STEP);
  const expanded = axis
    .flatMap((x) => axis.map((z) => ({ x, z })))
    .filter(
      (point) =>
        distance(point, ORIGIN) > DOOR_RADIUS &&
        // The marker keeps its radius when the grid narrows at the ground edge.
        distance(point, marker) >= 0.72 &&
        visible.every((other) => distance(point, other) >= 0.6),
    )
    .sort((a, b) => distance(a, ORIGIN) - distance(b, ORIGIN));
  return [FIRST_SPOT, ...visible.slice(1).concat(expanded).map(spotFrom)];
}

const TRAVEL_FORMATION = buildTravelFormation();

/** The work spot for a crew member, optionally adjusted for the parent's live city anchor. */
export function workSpot(index: number, reach: number, parent?: Point): Spot {
  const base = ROW[index % ROW.length] ?? FIRST_SPOT;
  let angle = base.angle;
  let radius = base.radius + ROW_STEP * Math.floor(index / ROW.length);
  if (!parent) return { angle, radius: radius * reach };

  const { minX, maxX, minZ, maxZ } = CITY_LAYOUT.bounds;
  const margin = BODY_MARGIN * reach;
  const travel = TRAVEL_FORMATION[index];
  if (travel) {
    // Narrow the whole formation along each axis as the parent approaches a ground edge.
    // This keeps the rows distinct as the parent moves down a street or around a corner.
    const extent = TRAVEL_EXTENT * reach;
    const scaleX = Math.max(
      0,
      Math.min(1, (Math.min(parent.x - minX, maxX - parent.x) - margin) / extent),
    );
    const scaleZ = Math.max(
      0,
      Math.min(1, (Math.min(parent.z - minZ, maxZ - parent.z) - margin) / extent),
    );
    ({ angle, radius } = travel);
    if (scaleX !== 1 || scaleZ !== 1) {
      const { x, z } = offset(travel);
      ({ angle, radius } = spotFrom({ x: x * scaleX, z: z * scaleZ }));
    }
  }

  for (const { station, spots } of STATION_FORMATIONS) {
    const x = station.x - parent.x;
    const z = station.z - parent.z;
    const squared = x * x + z * z;
    if (squared >= STATION_BLEND_DISTANCE ** 2) continue;
    const target = spots[index];
    if (target) {
      const t = 1 - Math.sqrt(squared) / STATION_BLEND_DISTANCE;
      const weight = t * t * (3 - 2 * t);
      const turn = target.angle - angle;
      angle += Math.atan2(Math.sin(turn), Math.cos(turn)) * weight;
      radius += (target.radius - radius) * weight;
    }
    break;
  }

  const dx = Math.sin(angle);
  const dz = Math.cos(angle);
  const xClearance = dx >= 0 ? maxX - margin - parent.x : parent.x - minX - margin;
  const zClearance = dz >= 0 ? maxZ - margin - parent.z : parent.z - minZ - margin;
  const xLimit = dx === 0 ? Infinity : xClearance / Math.abs(dx);
  const zLimit = dz === 0 ? Infinity : zClearance / Math.abs(dz);
  return {
    angle,
    radius: Math.max(0, Math.min(radius * reach, xLimit, zLimit)),
  };
}

export function markerSpot(reach: number): Spot {
  return { angle: 2.4, radius: FIRST_RADIUS * reach };
}
