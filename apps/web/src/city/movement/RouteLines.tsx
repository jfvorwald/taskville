import { useFrame } from "@react-three/fiber";
import { useCallback, useEffect, useMemo, useRef } from "react";
import {
  AlwaysDepth,
  type BufferGeometry,
  CircleGeometry,
  Color,
  DynamicDrawUsage,
  Float32BufferAttribute,
  type InstancedMesh,
  Matrix4,
  type Mesh,
  MeshBasicMaterial,
  type Object3D,
  Shape,
  ShapeGeometry,
} from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { NO_PROJECT, PROJECT_HUES, projectColor } from "../agents/identity.ts";
import type { Navigator } from "./navigator.ts";
import { routeDots } from "./routeDots.ts";

// The reason for a walk, on the ground: a dotted route to the place of the agent's work, with an
// arrowhead there, in the color of the walker's project, shown only while it walks to it (living
// miniature design). It lies over the buildings, or a walk behind one would have no reason, and
// under the robots.

const SPACING = 0.65;
/** No dot under the walker's own feet. */
const CLEAR = 0.6;
const CAPACITY = 400;
const HEADS = 40;
/** Above the streets, the plaza and the light that lies on them. */
const Y = 0.11;
/** White, so that a mark's own color shows in it as it is. */
const FILL = "#ffffff";
/**
 * A rim around each mark, so that it reads on the pale grounds too. The walker's color is laid
 * over it as over the fill, which only darkens it: every project's hue keeps 3 to 1 against it.
 */
const RIM = "#0b2a3d";
/** Made once: a walk asks for its color in every frame. */
const HUES = new Map([...PROJECT_HUES, NO_PROJECT].map((hue) => [hue, new Color(hue)]));
/** After the city, which leaves its render order at 0. */
const ORDER = 1;

function paint(geometry: BufferGeometry, color: string): BufferGeometry {
  const { r, g, b } = new Color(color);
  const colors: number[] = [];
  for (let i = 0; i < geometry.getAttribute("position").count; i++) colors.push(r, g, b);
  return geometry.setAttribute("color", new Float32BufferAttribute(colors, 3));
}

/** The rim first: without a depth test, what comes later lies on top. */
function mark(rim: BufferGeometry, fill: BufferGeometry): BufferGeometry {
  const merged = mergeGeometries([paint(rim, RIM), paint(fill, FILL)]);
  rim.dispose();
  fill.dispose();
  return merged.rotateX(-Math.PI / 2);
}

const dot = () => mark(new CircleGeometry(0.22, 14), new CircleGeometry(0.16, 14));

/** A chevron whose nose is +z once laid flat (the shape's y is -z). */
function chevron(scale: number): BufferGeometry {
  const at = (x: number, z: number): [number, number] => [x * scale, -(0.04 + (z - 0.04) * scale)];
  const shape = new Shape();
  shape.moveTo(...at(0, 0.3));
  shape.lineTo(...at(-0.24, -0.14));
  shape.lineTo(...at(0, -0.01));
  shape.lineTo(...at(0.24, -0.14));
  return new ShapeGeometry(shape);
}

const arrowhead = () => mark(chevron(1.35), chevron(1));

export function RouteLines({
  nav,
  ids,
  projectOf,
}: {
  nav: Navigator;
  ids: () => Iterable<string>;
  /** The project a walker works in, if it is known. */
  projectOf: (agentId: string) => string | null | undefined;
}) {
  const dotMesh = useRef<InstancedMesh>(null);
  const headMesh = useRef<InstancedMesh>(null);
  const geometries = useMemo(() => ({ dot: dot(), head: arrowhead() }), []);
  const material = useMemo(
    () =>
      new MeshBasicMaterial({
        vertexColors: true,
        // Over whatever is there, and then held: the ground is drawn after everything standing,
        // in a group of its own, and would paint over marks that write no depth.
        depthFunc: AlwaysDepth,
        toneMapped: false,
      }),
    [],
  );
  useEffect(
    () => () => {
      geometries.dot.dispose();
      geometries.head.dispose();
      material.dispose();
    },
    [geometries, material],
  );
  const matrix = useMemo(() => new Matrix4(), []);
  // Everything that is part of a robot is drawn after the route, and so over it.
  const raise = useCallback((object: Object3D) => {
    if (object.userData.agentId === undefined) return;
    object.traverse((part) => {
      if ((part as Mesh).isMesh) part.renderOrder = ORDER + 1;
    });
  }, []);

  // After navigation has moved everyone (priority -1).
  useFrame(({ scene }) => {
    const dots = dotMesh.current;
    const heads = headMesh.current;
    if (dots === null || heads === null) return;
    let count = 0;
    let ways = 0;
    let color = HUES.get(NO_PROJECT) as Color;
    // The mark at the destination itself is the arrowhead's place.
    const put = (x: number, z: number, index: number) => {
      if (index === 0) return;
      dots.setMatrixAt(count + index - 1, matrix.makeTranslation(x, Y, z));
      dots.setColorAt(count + index - 1, color);
    };
    for (const id of ids()) {
      const agent = nav.get(id);
      // Only a walk whose label names the place has a line.
      if (agent === undefined || agent.toward === null || ways === HEADS) continue;
      const way = nav.route(id);
      if (way === null) continue;
      // The color of its ring: `AgentBlock` asks the same of the same project.
      const project = projectOf(id) ?? null;
      color = HUES.get(project === null ? NO_PROJECT : projectColor(project)) as Color;
      const marks = routeDots(agent, way, SPACING, CLEAR, CAPACITY - count, put);
      // Near the end no dot is left, but the arrowhead stays until the walk is over.
      count += Math.max(0, marks - 1);
      let end = way.length - 1;
      const to = way[end] as { x: number; z: number };
      let from = way[--end] ?? agent;
      while (end >= 0 && Math.hypot(to.x - from.x, to.z - from.z) < 0.05) {
        from = way[--end] ?? agent;
      }
      matrix.makeRotationY(Math.atan2(to.x - from.x, to.z - from.z)).setPosition(to.x, Y, to.z);
      heads.setMatrixAt(ways, matrix);
      heads.setColorAt(ways++, color);
    }
    if (ways === 0 && heads.count === 0) return;
    dots.count = count;
    dots.instanceMatrix.needsUpdate = true;
    if (dots.instanceColor !== null) dots.instanceColor.needsUpdate = true;
    heads.count = ways;
    heads.instanceMatrix.needsUpdate = true;
    if (heads.instanceColor !== null) heads.instanceColor.needsUpdate = true;
    if (ways > 0) scene.traverse(raise);
  });

  const marks = (name: string, ref: typeof dotMesh, geometry: BufferGeometry, capacity: number) => (
    <instancedMesh
      ref={(m) => {
        if (m !== null && ref.current !== m) {
          m.count = 0;
          m.instanceMatrix.setUsage(DynamicDrawUsage);
          // Made now, so that the material is compiled once, with a color for each mark.
          m.setColorAt(0, HUES.get(NO_PROJECT) as Color);
          m.instanceColor?.setUsage(DynamicDrawUsage);
        }
        ref.current = m;
      }}
      name={name}
      args={[geometry, material, capacity]}
      renderOrder={ORDER}
      userData={{ isHull: true }}
      frustumCulled={false}
      raycast={() => {}}
    />
  );

  return (
    <>
      {marks("route-lines", dotMesh, geometries.dot, CAPACITY)}
      {marks("route-heads", headMesh, geometries.head, HEADS)}
    </>
  );
}
