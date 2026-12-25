import { useFrame } from "@react-three/fiber";
import { useEffect, useMemo, useRef } from "react";
import {
  CircleGeometry,
  DynamicDrawUsage,
  type InstancedMesh,
  Matrix4,
  MeshBasicMaterial,
} from "three";
import type { Navigator } from "./navigator.ts";
import { routeDots } from "./routeDots.ts";

// The reason for a walk, on the ground: a dotted route to the place of the agent's work, shown
// only while it walks there (living miniature design).

const SPACING = 0.5;
/** No dot under the walker's own feet. */
const CLEAR = 0.6;
const CAPACITY = 400;
/** Above the streets, the plaza and the light that lies on them. */
const Y = 0.11;
const RADIUS = 0.07;
const COLOR = "#7fd4ff";

export function RouteLines({ nav, ids }: { nav: Navigator; ids: () => Iterable<string> }) {
  const mesh = useRef<InstancedMesh>(null);
  const geometry = useMemo(() => new CircleGeometry(RADIUS, 10).rotateX(-Math.PI / 2), []);
  const material = useMemo(
    () =>
      new MeshBasicMaterial({ color: COLOR, transparent: true, opacity: 0.9, depthWrite: false }),
    [],
  );
  useEffect(
    () => () => {
      geometry.dispose();
      material.dispose();
    },
    [geometry, material],
  );
  const matrix = useMemo(() => new Matrix4(), []);

  // After navigation has moved everyone (priority -1).
  useFrame(() => {
    const dots = mesh.current;
    if (dots === null) return;
    let count = 0;
    const put = (x: number, z: number, index: number) => {
      dots.setMatrixAt(count + index, matrix.makeTranslation(x, Y, z));
    };
    for (const id of ids()) {
      const agent = nav.get(id);
      // Only a walk whose label names the place has a line.
      if (agent === undefined || agent.toward === null) continue;
      const way = nav.route(id);
      if (way === null) continue;
      count += routeDots(agent, way, SPACING, CLEAR, CAPACITY - count, put);
    }
    if (count === 0 && dots.count === 0) return;
    dots.count = count;
    dots.instanceMatrix.needsUpdate = true;
  });

  return (
    <instancedMesh
      ref={(m) => {
        if (m !== null && mesh.current !== m) {
          m.count = 0;
          m.instanceMatrix.setUsage(DynamicDrawUsage);
        }
        mesh.current = m;
      }}
      name="route-lines"
      args={[geometry, material, CAPACITY]}
      userData={{ isHull: true }}
      frustumCulled={false}
      raycast={() => {}}
    />
  );
}
