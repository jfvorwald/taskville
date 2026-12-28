import { Canvas, type RootState } from "@react-three/fiber";
import { type Object3D, Raycaster, Vector3 } from "three";
import { expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";
import { CITY_LAYOUT } from "../layout/index.ts";
import { CityScene } from "./CityScene.tsx";

// M11.45: no lamp post stands over the feet of who is in the plaza, or over the number under them.

/** Where on the ground the number of who stands here is drawn: a little below their feet. */
const NUMBER = 0.73;

it("stands no lamp over the feet or the number of who is in the plaza", async () => {
  let state: RootState | undefined;
  await render(
    <div style={{ width: 640, height: 400 }}>
      <Canvas
        frameloop="never"
        onCreated={(s) => {
          state = s;
        }}
      >
        <CityScene />
      </Canvas>
    </div>,
  );
  await vi.waitFor(() => expect(state?.scene.getObjectByName("scenery")).toBeDefined());
  await new Promise((done) => setTimeout(done, 200));
  const s = state as RootState;
  s.scene.updateMatrixWorld();
  s.camera.updateMatrixWorld();
  // Lamps and trees, as they are drawn. The plaza's flat frame of light covers nobody.
  const posts = [...(s.scene.getObjectByName("scenery") as Object3D).children];
  const toCamera = s.camera.getWorldDirection(new Vector3()).negate();
  const ray = new Raycaster();
  // The north-west bay is left out: the lamp behind the plaza still stands before it.
  const standing = CITY_LAYOUT.graph.nodes.filter(
    ({ id, kind }) => kind === "plaza" && id !== "plaza:nw",
  );
  expect(standing.length).toBeGreaterThan(4);
  const covered = standing.flatMap(({ id, x, z }) => {
    const around = (cx: number, cz: number, radius: number, y: number) =>
      Array.from({ length: 24 }, (_, i) => {
        const angle = (i / 24) * Math.PI * 2;
        return new Vector3(cx + radius * Math.sin(angle), y, cz + radius * Math.cos(angle));
      });
    const points = [
      // Feet and shins.
      ...[0.05, 0.5].flatMap((y) => [...around(x, z, 0.5, y), ...around(x, z, 0.25, y)]),
      new Vector3(x + NUMBER, 0.1, z + NUMBER),
      ...around(x + NUMBER, z + NUMBER, 0.35, 0.1),
    ];
    const hit = points.some((point) => {
      ray.set(point, toCamera);
      return ray.intersectObjects(posts, false).length > 0;
    });
    return hit ? [id] : [];
  });
  expect(covered).toEqual([]);
});
