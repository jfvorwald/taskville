import {
  BoxGeometry,
  Color,
  DirectionalLight,
  HemisphereLight,
  InstancedMesh,
  type Material,
  Matrix4,
  MeshLambertMaterial,
  NoToneMapping,
  OrthographicCamera,
  Quaternion,
  Scene,
  Vector3,
  WebGLRenderer,
  WebGLRenderTarget,
} from "three";
import { expect, it } from "vitest";
import { flatLitMaterial } from "./flatLit.ts";

// The ground is lit at its corners to draw faster. It must look as the lit material did.

const SIZE = 64;

function scene(material: Material) {
  const city = new Scene();
  city.background = new Color("#0c1629");
  const sun = new DirectionalLight("#ffe9cf", 1.7);
  sun.position.set(-0.44, 1, 0.34);
  city.add(new HemisphereLight("#8fb4ff", "#31405c", 1.2), sun);
  const boxes = new InstancedMesh(new BoxGeometry(1, 1, 1), material, 3);
  const turn = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), 0.4);
  for (const [i, [color, x, scale, yaw]] of (
    [
      ["#34496f", -1.3, new Vector3(1, 0.3, 2), new Quaternion()],
      ["#7186a0", 0, new Vector3(0.7, 1.4, 0.7), turn],
      ["#d9c7a3", 1.3, new Vector3(1.2, 0.05, 1.2), new Quaternion()],
    ] as const
  ).entries()) {
    boxes.setMatrixAt(i, new Matrix4().compose(new Vector3(x, 0, 0), yaw, scale));
    boxes.setColorAt(i, new Color(color));
  }
  city.add(boxes);
  return city;
}

function pictures(material: Material) {
  const renderer = new WebGLRenderer({ preserveDrawingBuffer: true });
  renderer.setSize(SIZE, SIZE);
  renderer.toneMapping = NoToneMapping;
  const camera = new OrthographicCamera(-2.2, 2.2, 2.2, -2.2, 0.1, 20);
  camera.position.set(4, 4, 4);
  camera.lookAt(0, 0, 0);
  const city = scene(material);
  const context = renderer.getContext();
  const screen = () => {
    renderer.setRenderTarget(null);
    renderer.render(city, camera);
    const pixels = new Uint8Array(SIZE * SIZE * 4);
    context.readPixels(0, 0, SIZE, SIZE, context.RGBA, context.UNSIGNED_BYTE, pixels);
    return pixels;
  };
  const target = new WebGLRenderTarget(SIZE, SIZE);
  const offscreen = () => {
    renderer.setRenderTarget(target);
    renderer.render(city, camera);
    const pixels = new Uint8Array(SIZE * SIZE * 4);
    renderer.readRenderTargetPixels(target, 0, 0, SIZE, SIZE, pixels);
    return pixels;
  };
  // Turn about, so that what it keeps for one is not carried to the other.
  const result = { screen: screen(), offscreen: offscreen(), again: screen() };
  target.dispose();
  renderer.dispose();
  return result;
}

const furthest = (a: Uint8Array, b: Uint8Array) =>
  a.reduce((most, value, i) => Math.max(most, Math.abs(value - (b[i] as number))), 0);

it("colors flat boxes as the lit material does, on the screen and off it", () => {
  const lit = pictures(new MeshLambertMaterial());
  const flat = pictures(flatLitMaterial());
  // Something is drawn, and the screen's picture is not the linear one.
  expect(new Set(lit.screen).size).toBeGreaterThan(8);
  expect(furthest(lit.screen, lit.offscreen)).toBeGreaterThan(20);
  expect(furthest(flat.screen, lit.screen)).toBeLessThanOrEqual(2);
  expect(furthest(flat.offscreen, lit.offscreen)).toBeLessThanOrEqual(2);
  expect(furthest(flat.again, lit.again)).toBeLessThanOrEqual(2);
});
