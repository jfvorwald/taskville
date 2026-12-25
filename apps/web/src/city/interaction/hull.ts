import {
  BoxGeometry,
  type BufferGeometry,
  type Material,
  Mesh,
  type Object3D,
  Vector3,
} from "three";
import { ConvexGeometry } from "three/examples/jsm/geometries/ConvexGeometry.js";
import { partCorners } from "../buildings/Buildings.tsx";
import { buildingParts } from "../buildings/parts.ts";
import { CITY_LAYOUT } from "../layout/index.ts";

export interface Size3 {
  x: number;
  y: number;
  z: number;
}

/**
 * Scale for a hull mesh so it extends `thickness` meters past the part on every side, whatever
 * the part's size and world scale. `size` is the geometry's own size, `worldScale` the part's.
 */
export function hullScale(size: Size3, worldScale: Size3, thickness: number, out: Size3): Size3 {
  out.x = 1 + (2 * thickness) / Math.max(size.x * worldScale.x, 1e-6);
  out.y = 1 + (2 * thickness) / Math.max(size.y * worldScale.y, 1e-6);
  out.z = 1 + (2 * thickness) / Math.max(size.z * worldScale.z, 1e-6);
  return out;
}

export interface HullGlow {
  /** Puts an inverted hull under every mesh of `root`, replacing any previous target. */
  attach(root: Object3D): void;
  detach(): void;
  readonly target: Object3D | null;
}

const worldScale = new Vector3();
const scaleOut: Size3 = { x: 1, y: 1, z: 1 };
const meshes: Mesh[] = [];

function geometrySize(g: BufferGeometry, out: Size3): Size3 {
  if (g.boundingBox === null) g.computeBoundingBox();
  const b = g.boundingBox;
  out.x = b ? b.max.x - b.min.x : 1;
  out.y = b ? b.max.y - b.min.y : 1;
  out.z = b ? b.max.z - b.min.z : 1;
  return out;
}

const sizeOut: Size3 = { x: 1, y: 1, z: 1 };

/** A box inside a merged mesh, in the mesh's own space (`userData.boxes`). */
interface HullBox {
  position: Size3;
  size: Size3;
}

const unitBox = new BoxGeometry(1, 1, 1);

const same = (a: Size3, b: Size3) => a.x === b.x && a.y === b.y && a.z === b.z;

/**
 * The outlines of the parts that are not boxes: a dome's, made to fill the unit box the other
 * hulls are scaled from. Built on the first hover.
 */
let domes: (HullBox & { outline: BufferGeometry })[] | undefined;

function outlineOf(box: HullBox): BufferGeometry {
  domes ??= CITY_LAYOUT.areas
    .flatMap(buildingParts)
    .filter((part) => part.shape === "dome")
    .map((part) => {
      const { position, size } = part;
      const corners = partCorners(part).map((corner) =>
        corner.sub(position).set(corner.x / size.x, corner.y / size.y, corner.z / size.z),
      );
      return { position, size, outline: new ConvexGeometry(corners) };
    });
  return (
    domes.find((d) => same(d.position, box.position) && same(d.size, box.size))?.outline ?? unitBox
  );
}

/**
 * The glow is an inverted hull, not bloom: a slightly larger copy of each mesh, drawn back faces
 * only with a flat color, so a rim shows past the silhouette. Hulls are children of the meshes
 * they copy, so they follow animation for free. They are pooled: moving the glow from one thing
 * to another reuses the same Mesh objects, and nothing is created per frame.
 */
export function createHullGlow(material: Material, thickness: number): HullGlow {
  const pool: Mesh[] = [];
  let active = 0;
  let current: Object3D | null = null;

  const take = (): Mesh => {
    let hull = pool[active];
    if (hull === undefined) {
      hull = new Mesh(undefined, material);
      hull.userData.isHull = true;
      hull.raycast = () => {};
      hull.castShadow = false;
      hull.receiveShadow = false;
      pool.push(hull);
    }
    active++;
    return hull;
  };

  const detach = () => {
    for (let i = 0; i < active; i++) pool[i]?.removeFromParent();
    active = 0;
    current = null;
  };

  return {
    attach(root) {
      detach();
      root.updateWorldMatrix(true, true);
      meshes.length = 0;
      root.traverse((o) => {
        const m = o as Mesh;
        if (
          m.isMesh === true &&
          !(m as unknown as { isInstancedMesh?: boolean }).isInstancedMesh &&
          o.userData.isHull !== true
        ) {
          meshes.push(m);
        }
      });
      for (const mesh of meshes) {
        // A merged mesh (a building) lists its boxes: one hull per box outlines each part, as
        // when every box was its own mesh. Scaling the whole merged shape would not.
        const boxes = mesh.userData.boxes as readonly HullBox[] | undefined;
        if (boxes !== undefined) {
          mesh.getWorldScale(worldScale);
          for (const box of boxes) {
            const boxHull = take();
            boxHull.geometry = outlineOf(box);
            hullScale(box.size, worldScale, thickness, scaleOut);
            boxHull.scale.set(
              box.size.x * scaleOut.x,
              box.size.y * scaleOut.y,
              box.size.z * scaleOut.z,
            );
            boxHull.position.set(box.position.x, box.position.y, box.position.z);
            mesh.add(boxHull);
          }
          continue;
        }
        const hull = take();
        hull.geometry = mesh.geometry;
        mesh.getWorldScale(worldScale);
        hullScale(geometrySize(mesh.geometry, sizeOut), worldScale, thickness, scaleOut);
        hull.scale.set(scaleOut.x, scaleOut.y, scaleOut.z);
        hull.position.set(0, 0, 0);
        mesh.add(hull);
      }
      meshes.length = 0;
      current = root;
    },
    detach,
    get target() {
      return current;
    },
  };
}
