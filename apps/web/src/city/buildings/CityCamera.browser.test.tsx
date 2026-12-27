import { Canvas, useThree } from "@react-three/fiber";
import { Vector3 } from "three";
import { afterEach, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";
import { drawer } from "../../overlays/agent-list/drawer.ts";
import { CITY_CAMERA, CITY_LAYOUT, fitZoom } from "../layout/index.ts";
import { CityCamera } from "./CityCamera.tsx";

// M11.18: the open list stands on the left, so the city moves right into the room that is left,
// at the same scale, and comes back when it closes.

const size = { width: window.innerWidth, height: window.innerHeight };
afterEach(async () => {
  drawer.set(false);
  await page.viewport(size.width, size.height);
});

let seen: () => { x: number; zoom: number };
function Probe() {
  const get = useThree((state) => state.get);
  seen = () => {
    const { camera, size: canvas } = get();
    camera.updateMatrixWorld();
    const point = new Vector3(0, 0, 0).project(camera);
    return { x: ((point.x + 1) / 2) * canvas.width, zoom: camera.zoom };
  };
  return null;
}

async function stage(width: number, height: number) {
  await page.viewport(width, height);
  await render(
    <div style={{ width, height }}>
      <Canvas frameloop="demand">
        <CityCamera />
        <Probe />
      </Canvas>
    </div>,
  );
  await vi.waitFor(() => expect(seen().x).toBeCloseTo(width / 2, -1));
  return seen();
}

it("moves right of the open list at the same scale, and back", async () => {
  const before = await stage(1440, 900);
  drawer.set(true);
  await vi.waitFor(() => expect(seen().x - before.x).toBeCloseTo(160, 0));
  expect(seen().zoom).toBe(before.zoom);
  drawer.set(false);
  await vi.waitFor(() => expect(seen().x).toBeCloseTo(before.x, 0));
});

it("stays put below the desktop size, where the list is no drawer", async () => {
  const before = await stage(900, 700);
  drawer.set(true);
  await new Promise((done) => setTimeout(done, 100));
  expect(seen().x).toBeCloseTo(before.x, 0);
});

// M11.30: the camera buttons stand over the city's two empty corners, so under the desktop size
// the city takes the room, with little left empty around it. The desktop keeps its margin.
it("frames the city closer below the desktop size", async () => {
  const phone = await stage(390, 262);
  const fitted = fitZoom({ width: 390, height: 262 }, CITY_CAMERA, CITY_LAYOUT);
  expect(phone.zoom / fitted).toBeCloseTo(0.96 / (1 - CITY_CAMERA.margin), 5);
});

it("keeps the desktop framing", async () => {
  const desktop = await stage(1440, 900);
  expect(desktop.zoom).toBeCloseTo(
    fitZoom({ width: 1440, height: 900 }, CITY_CAMERA, CITY_LAYOUT),
    5,
  );
});
