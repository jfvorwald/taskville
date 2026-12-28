import { DoubleSide, Mesh, MeshBasicMaterial, Raycaster, Vector3 } from "three";
import { ConvexGeometry } from "three/examples/jsm/geometries/ConvexGeometry.js";
import { describe, expect, it } from "vitest";
import { agentScale } from "../../../../src/city/agents/scale.ts";
import { partCorners } from "../../../../src/city/buildings/Buildings.tsx";
import { buildingParts } from "../../../../src/city/buildings/parts.ts";
import {
  asideOfSessions,
  CrewFormation,
  drawnAside,
  groundSpot,
} from "../../../../src/city/crew/subagents/spots.ts";
import { viewDirection } from "../../../../src/city/interaction/occlusion.ts";
import { CITY_CAMERA, fitZoom, CITY_LAYOUT as L } from "../../../../src/city/layout/index.ts";
import { pixelsOf, STANDING, screenOf } from "../../layout/drawnRobot.ts";
import { type Point, walks } from "./walks.ts";

// M11.35: in the default view a helper shows its head and most of its body, wherever its parent
// stops. Judged here by the buildings themselves: a ray from each of its pixels to the camera.

const ZOOM = fitZoom({ width: 1440, height: 900 }, CITY_CAMERA, L);
const TOWARD = viewDirection(CITY_CAMERA.azimuth, CITY_CAMERA.elevation, new Vector3()) as Vector3;
const AZIMUTH = (CITY_CAMERA.azimuth * Math.PI) / 180;
const RIGHT = new Vector3(Math.cos(AZIMUTH), 0, -Math.sin(AZIMUTH));
const UP_PX = ZOOM * Math.cos((CITY_CAMERA.elevation * Math.PI) / 180);
// Above this many pixels over its feet is a helper's head.
const HEAD_PX = 36;

const material = new MeshBasicMaterial({ side: DoubleSide });
const solids = L.areas.flatMap(buildingParts).map((part) => {
  const corners = partCorners(part);
  const mesh = new Mesh(new ConvexGeometry(corners), material);
  const on = corners.map((c) => screenOf(c.x, c.z));
  // Screen y of a corner above the ground: its height lifts it.
  const ys = corners.map((c, i) => (on[i] as Point & { y: number }).y - c.y * UP_PX);
  const xs = on.map((p) => (p as unknown as { x: number }).x);
  return {
    mesh,
    left: Math.min(...xs),
    right: Math.max(...xs),
    top: Math.min(...ys),
    bottom: Math.max(...ys),
  };
});

/** The pixels of a standing helper, every third each way, around its feet. */
const BODY = [...pixelsOf(Math.PI / 4, STANDING, "pip", agentScale("subagent"))]
  .map((at) => at.split(",").map(Number) as [number, number])
  .filter(([x, y]) => x % 3 === 0 && y % 3 === 0);

const ray = new Raycaster();

/** The shares of its head and of the whole of it that are in view. */
function shown(at: Point): { head: number; whole: number } {
  const feet = screenOf(at.x, at.z);
  const near = solids.filter(
    (s) =>
      s.left < feet.x + 20 &&
      s.right > feet.x - 20 &&
      s.top < feet.y + 10 &&
      s.bottom > feet.y - 60,
  );
  if (near.length === 0) return { head: 1, whole: 1 };
  const meshes = near.map(({ mesh }) => mesh);
  let head = 0;
  let heads = 0;
  let whole = 0;
  for (const [x, y] of BODY) {
    const from = new Vector3(at.x, Math.max(0.01, -y / UP_PX), at.z).addScaledVector(
      RIGHT,
      x / ZOOM,
    );
    ray.set(from, TOWARD);
    const clear = ray.intersectObjects(meshes, false).length === 0;
    if (clear) whole++;
    if (-y >= HEAD_PX) {
      heads++;
      if (clear) head++;
    }
  }
  return { head: head / heads, whole: whole / BODY.length };
}

/** Where the helpers of a parent standing at `parent` are drawn. */
function family(parent: Point, count: number): Point[] {
  const spots = new CrewFormation().at(parent, 1, count);
  const around = spots.map((spot) => groundSpot(spot, 1, 1));
  return spots.map((spot, index) => {
    const desired = groundSpot(spot, 1, 1, spot.handAngle);
    const at = asideOfSessions(
      drawnAside(desired, desired, 0, spot),
      parent,
      [],
      around.filter((_, other) => other !== index),
    );
    around[index] = { x: at.x, z: at.z, angle: spot.angle };
    return { x: parent.x + at.x, z: parent.z + at.z };
  });
}

// Behind Archives, in Dispatch's line, no place near is in view, a helper's to take and apart
// from its parent and the others. At walk stop 120, beside Dispatch, one is in view only with less
// room than crews at the city's corners have to keep. At walk stop 175 the one place left lies
// between the points tried: a finer search finds it, at several times the cost of that frame.
const NO_PLACE: Record<number, string[]> = {
  1: [],
  2: ["dispatch line 2, helper 2", "dispatch line 3, helper 2", "walk stop 120, helper 2"],
  3: [
    "dispatch line 2, helper 2",
    "dispatch line 2, helper 3",
    "dispatch line 3, helper 2",
    "dispatch line 3, helper 3",
    "dispatch line 4, helper 3",
    "dispatch line 5, helper 3",
    "dispatch line 6, helper 3",
    "walk stop 120, helper 2",
    "walk stop 120, helper 3",
    "walk stop 175, helper 3",
  ],
};

const stops: (Point & { id: string })[] = [
  ...L.slots,
  ...L.graph.nodes.filter(({ kind }) => kind === "plaza" || kind === "break"),
  ...L.areas.flatMap(({ id, queue }) =>
    Array.from({ length: 12 }, (_, i) => {
      const arm = queue[i % queue.length] as (typeof queue)[number];
      const x = arm.x + Math.floor(i / queue.length) * arm.step;
      return { id: `${id} line ${i}`, x, z: arm.z };
    }),
  ),
];

describe("the helpers of a standing parent", () => {
  it.each([1, 2, 3])("of %i are all in view", { timeout: 300_000 }, (count) => {
    const all = [
      ...stops,
      ...walks().map((path, i) => ({ ...(path.at(-1) as Point), id: `walk stop ${i}` })),
    ];
    const hidden: string[] = [];
    for (const stop of all) {
      for (const [i, at] of family(stop, count).entries()) {
        const { head, whole } = shown(at);
        if (head < 0.9 || whole < 0.6) hidden.push(`${stop.id}, helper ${i + 1}`);
      }
    }
    expect(hidden).toEqual(NO_PLACE[count]);
  });
});
