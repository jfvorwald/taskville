// A small modelling kit: rounded blocks, prisms, lathes and tubes, merged per surface so a whole
// building is a handful of draw calls. Colours live in the vertices, darker toward the ground.
import * as THREE from "three";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";

const tmp = new THREE.Color();

function dress(geometry, color, ground) {
  const g = geometry.index === null ? geometry : geometry.toNonIndexed();
  for (const name of Object.keys(g.attributes)) {
    if (name !== "position" && name !== "normal") g.deleteAttribute(name);
  }
  g.clearGroups();
  const { position } = g.attributes;
  const colors = new Float32Array(position.count * 3);
  tmp.set(color);
  for (let i = 0; i < position.count; i += 1) {
    const y = position.getY(i);
    const shade = ground ? 0.62 + 0.38 * Math.min(1, Math.max(0, y / 0.9)) ** 0.7 : 1;
    colors[i * 3] = tmp.r * shade;
    colors[i * 3 + 1] = tmp.g * shade;
    colors[i * 3 + 2] = tmp.b * shade;
  }
  g.setAttribute("color", new THREE.BufferAttribute(colors, 3));
  return g;
}

export class Kit {
  constructor({ ground = true } = {}) {
    this.ground = ground;
    this.parts = { matte: [], glow: [], lamp: [], glass: [] };
    this.at = new THREE.Matrix4();
  }

  add(geometry, color, surface = "matte", matrix) {
    if (matrix !== undefined) geometry.applyMatrix4(matrix);
    geometry.applyMatrix4(this.at);
    this.parts[surface].push(dress(geometry, color, this.ground && surface === "matte"));
    return this;
  }

  /** A block whose base centre is at (x, y, z). `turn` spins it about its own upright axis. */
  box(
    w,
    h,
    d,
    x,
    y,
    z,
    color,
    { r = 0.035, surface = "matte", turn = 0, tilt = 0, lean = 0 } = {},
  ) {
    const small = Math.min(w, h, d);
    const g =
      r > 0 && small > 0.03
        ? new RoundedBoxGeometry(w, h, d, 2, Math.min(r, small * 0.45))
        : new THREE.BoxGeometry(w, h, d);
    const m = new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(tilt, turn, lean, "YXZ"));
    m.setPosition(x, y + h / 2, z);
    return this.add(g, color, surface, m);
  }

  post(r, h, x, y, z, color, { top = r, surface = "matte", sides = 14 } = {}) {
    const m = new THREE.Matrix4().setPosition(x, y + h / 2, z);
    return this.add(new THREE.CylinderGeometry(top, r, h, sides), color, surface, m);
  }

  /** A flat shape in the given upright plane, pushed `depth` along its normal. */
  extrude(points, depth, matrix, color, { surface = "matte", bevel = 0.015, holes = [] } = {}) {
    const shape = new THREE.Shape(points.map(([a, b]) => new THREE.Vector2(a, b)));
    for (const hole of holes)
      shape.holes.push(new THREE.Path(hole.map(([a, b]) => new THREE.Vector2(a, b))));
    const g = new THREE.ExtrudeGeometry(shape, {
      depth,
      bevelEnabled: bevel > 0,
      bevelSize: bevel,
      bevelThickness: bevel,
      bevelSegments: 2,
      curveSegments: 20,
    });
    return this.add(g, color, surface, matrix);
  }

  build(surfaces) {
    const group = new THREE.Group();
    for (const [name, list] of Object.entries(this.parts)) {
      if (list.length === 0) continue;
      const mesh = new THREE.Mesh(mergeGeometries(list), surfaces[name]);
      mesh.name = name;
      mesh.castShadow = name === "matte";
      mesh.receiveShadow = name === "matte";
      if (name === "glass") mesh.renderOrder = 3;
      group.add(mesh);
    }
    return group;
  }
}

export function place(x, y, z, { turn = 0, tilt = 0, lean = 0, scale = 1 } = {}) {
  return new THREE.Matrix4().compose(
    new THREE.Vector3(x, y, z),
    new THREE.Quaternion().setFromEuler(new THREE.Euler(tilt, turn, lean, "YXZ")),
    new THREE.Vector3(scale, scale, scale),
  );
}
