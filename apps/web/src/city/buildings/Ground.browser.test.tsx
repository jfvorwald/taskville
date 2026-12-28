import { Canvas, type RootState } from "@react-three/fiber";
import { type InstancedMesh, type Object3D, Vector3 } from "three";
import { expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";
import { CITY_LAYOUT } from "../layout/index.ts";
import { CityScene } from "./CityScene.tsx";

// M11.45: the roads of the outer ring join in a clean corner, and no road has a dotted edge. The
// ground alone is drawn, from the city's own camera, and read pixel by pixel.

async function drawGround() {
  let state: RootState | undefined;
  await render(
    <div style={{ width: 1440, height: 900 }}>
      <Canvas
        frameloop="never"
        dpr={1}
        onCreated={(s) => {
          state = s;
        }}
      >
        <hemisphereLight args={["#ffffff", "#8a8a7a", 1.4]} />
        <directionalLight position={[-4, 10, 3]} intensity={1.6} />
        <CityScene />
      </Canvas>
    </div>,
  );
  await vi.waitFor(() => expect(state?.scene.getObjectByName("city")).toBeDefined());
  await new Promise((done) => setTimeout(done, 300));
  const s = state as RootState;
  const city = s.scene.getObjectByName("city") as Object3D;
  for (const part of city.children) part.visible = part.name === "ground";
  const mesh = city.getObjectByName("ground")?.children[0] as InstancedMesh;
  expect(mesh.count).toBeGreaterThan(0);
  s.camera.updateMatrixWorld();
  s.gl.render(s.scene, s.camera);
  const gl = s.gl.getContext();
  const { drawingBufferWidth: width, drawingBufferHeight: height } = gl;
  const pixels = new Uint8Array(width * height * 4);
  gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
  /** The pixel a point of the ground is drawn in, `dx` and `dy` pixels aside. */
  return (x: number, z: number, dx = 0, dy = 0): readonly [number, number, number] => {
    const point = new Vector3(x, 0.014, z).project(s.camera);
    const px = Math.floor(((point.x + 1) / 2) * width) + dx;
    const py = Math.floor(((point.y + 1) / 2) * height) + dy;
    const at = (py * width + px) * 4;
    return [pixels[at] as number, pixels[at + 1] as number, pixels[at + 2] as number];
  };
}

const light = ([r, g, b]: readonly [number, number, number]) => 0.21 * r + 0.72 * g + 0.07 * b;

const max = Math.max(...CITY_LAYOUT.streets.map((street) => street.to));

it("joins the roads of the outer ring in clean corners", async () => {
  const seen = await drawGround();
  // Mid-block on an outer road, where nothing is painted.
  const road = seen(max, 3);
  expect(road).not.toEqual(seen(max - 3, 3));
  const corners = [-1, 1].flatMap((sx) => [-1, 1].map((sz) => [sx, sz] as const));
  // The whole square where two of them cross, out to its outer corner.
  const notched = corners.flatMap(([sx, sz]) =>
    [0.3, 0.6, 0.85].flatMap((dx) =>
      [0.3, 0.6, 0.85].flatMap((dz) => {
        const [x, z] = [sx * (max + dx), sz * (max + dz)];
        return seen(x, z).join() === road.join() ? [] : [`${x},${z}`];
      }),
    ),
  );
  expect(notched).toEqual([]);
});

it("has no dot along an edge of a road", async () => {
  const seen = await drawGround();
  const road = light(seen(max, 3));
  const beside = light(seen(max - 3, 3));
  const darkest = Math.min(road, beside);
  // Both sides of an outer road the camera looks at, between the streets that cross it.
  const dots: string[] = [];
  for (let along = -13; along <= 13; along += 0.02) {
    for (const [x, z] of [
      [max + 1, along],
      [along, max + 1],
    ] as const) {
      for (const [dx, dy] of [
        [0, 0],
        [0, 1],
        [0, -1],
      ] as const) {
        if (light(seen(x, z, dx, dy)) < darkest - 3) dots.push(`${x},${z.toFixed(2)}`);
      }
    }
  }
  expect(dots.length, dots.slice(0, 8).join(" ")).toBe(0);
});
