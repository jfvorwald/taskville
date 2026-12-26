import { Vector3 } from "three";
import { ROLES, type RobotKind } from "../../../src/city/agents/robot/geometry.ts";
import { createRobot } from "../../../src/city/agents/robot/robot.ts";
import type { WorkArea } from "../../../src/city/agents/workLoop.ts";
import {
  CITY_CAMERA,
  CITY_LAYOUT,
  fitZoom,
  projectToScreen,
} from "../../../src/city/layout/index.ts";

// The pixels a robot covers in the default desktop view, drawn from the robot itself: its shell,
// tools and raised palm, without the contact shadow, outlines or the request's glow.

const VIEW = { width: 1440, height: 900 };
const ZOOM = fitZoom(VIEW, CITY_CAMERA, CITY_LAYOUT);
const ORIGIN = projectToScreen({ x: 0, y: 0, z: 0 }, ZOOM, VIEW, CITY_CAMERA);
const HIDDEN_ROLES = new Set(["shadow", "outline", "warning"]);

export interface Pose {
  readonly work?: WorkArea;
  readonly asking?: boolean;
}

export const STANDING: readonly Pose[] = [{}];
/** Standing, every work loop and asking. */
export const EVERY_POSE: readonly Pose[] = [
  {},
  { work: "workshop" },
  { work: "testLab" },
  { work: "archives" },
  { asking: true },
];

type Point = { readonly x: number; readonly y: number };
/** Covered pixels around the feet, as `x,y`. */
export type Pixels = ReadonlySet<string>;

export function screenOf(x: number, z: number): Point {
  return projectToScreen({ x, y: 0, z }, ZOOM, VIEW, CITY_CAMERA);
}

function fill(into: Set<string>, a: Point, b: Point, c: Point): void {
  const area = (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
  if (area === 0) return;
  const low = (p: number, q: number, r: number) => Math.floor(Math.min(p, q, r));
  const high = (p: number, q: number, r: number) => Math.ceil(Math.max(p, q, r));
  for (let y = low(a.y, b.y, c.y); y <= high(a.y, b.y, c.y); y++) {
    for (let x = low(a.x, b.x, c.x); x <= high(a.x, b.x, c.x); x++) {
      const px = x + 0.5 - a.x;
      const py = y + 0.5 - a.y;
      const u = ((b.x - a.x) * py - (b.y - a.y) * px) / area;
      const w = (px * (c.y - a.y) - py * (c.x - a.x)) / area;
      if (u >= 0 && w >= 0 && u + w <= 1) into.add(`${x},${y}`);
    }
  }
}

const drawnBefore = new Map<string, Pixels>();

type Corners = (a: Vector3, b: Vector3, c: Vector3) => void;

/** Every visible triangle of that robot, around its feet, in meters. */
export function eachTriangle(
  heading: number,
  poses: readonly Pose[],
  kind: RobotKind,
  scale: number,
  visit: Corners,
): void {
  for (const { work, asking = false } of poses) {
    // Eight points of a work loop catch the tool at both ends of its swing.
    for (let step = 0; step < (work ? 8 : 1); step++) {
      const { root, mesh, bone, update, dispose } = createRobot(kind);
      update({ x: 0, z: 0, heading, work, asking, seconds: step * 0.15, still: !work });
      root.rotation.y = heading;
      root.updateMatrixWorld(true);
      const { geometry } = mesh;
      const skin = geometry.getAttribute("skinIndex");
      const names = mesh.skeleton.bones.map(({ name }) => name as Parameters<typeof bone>[0]);
      const index = geometry.index;
      if (!index) throw new Error("The robot geometry has no index");
      const [a, b, c] = [new Vector3(), new Vector3(), new Vector3()];
      const place = (into: Vector3, i: number) =>
        mesh.getVertexPosition(i, into).applyMatrix4(mesh.matrixWorld).multiplyScalar(scale);
      geometry.groups.forEach(({ start, count }, role) => {
        if (HIDDEN_ROLES.has(ROLES[role] as string)) return;
        for (let i = start; i < start + count; i += 3) {
          const corners = [index.getX(i), index.getX(i + 1), index.getX(i + 2)] as const;
          // Props and the palm are folded away to a point.
          if (
            corners.some((v) => bone(names[skin.getX(v)] as (typeof names)[number]).scale.x === 0)
          )
            continue;
          visit(place(a, corners[0]), place(b, corners[1]), place(c, corners[2]));
        }
      });
      dispose();
    }
  }
}

/** A robot of `kind` at `scale`, facing `heading`, over all of `poses`. */
export function pixelsOf(
  heading: number,
  poses: readonly Pose[],
  kind: RobotKind = "courier",
  scale = 1,
): Pixels {
  const key = `${heading.toFixed(3)} ${JSON.stringify(poses)} ${kind} ${scale}`;
  const known = drawnBefore.get(key);
  if (known) return known;
  const pixels = new Set<string>();
  const at = (vertex: Vector3): Point => {
    const point = projectToScreen(vertex, ZOOM, VIEW, CITY_CAMERA);
    return { x: point.x - ORIGIN.x, y: point.y - ORIGIN.y };
  };
  eachTriangle(heading, poses, kind, scale, (a, b, c) => fill(pixels, at(a), at(b), at(c)));
  drawnBefore.set(key, pixels);
  return pixels;
}

/** Pixels covered by both, with `b`'s feet `dx`, `dy` from `a`'s on screen. */
export function shared(a: Pixels, b: Pixels, dx: number, dy: number): number {
  if (Math.abs(dx) > 160 || Math.abs(dy) > 160) return 0;
  const x = Math.round(dx);
  const y = Math.round(dy);
  let count = 0;
  for (const pixel of b) {
    const comma = pixel.indexOf(",");
    if (a.has(`${Number(pixel.slice(0, comma)) + x},${Number(pixel.slice(comma + 1)) + y}`))
      count++;
  }
  return count;
}
