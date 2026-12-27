import {
  Color,
  DoubleSide,
  DynamicDrawUsage,
  InstancedBufferAttribute,
  InstancedMesh,
  Matrix4,
  MeshBasicMaterial,
  type Object3D,
  Quaternion,
  RingGeometry,
  type Scene,
  Vector3,
} from "three";
import { REQUEST, requestRingGeometry } from "./resources.ts";

// The rings on the ground: a thin quiet one in the project's color under everyone, a thick amber
// one with its pool of light in its place under whoever asks. Each kind is one instanced draw for
// the whole scene. They follow the bodies just before the scene is drawn, after everything that
// moves a body in that frame has run.

/** World meters above the street: just over the raised plaza, where people stop to ask. */
const RING_LIFT = 0.1;
/** How strong the quiet one is, and how much of that is left in Crew view's background. */
const QUIET = 0.8;
const DIMMED = 0.2;
/** The radii of the quiet ring under a full-size person. */
const QUIET_INNER = 1.2;
const QUIET_OUTER = 1.32;
/** How many rings the meshes start with room for. */
const ROOM = 32;

/** What one person's ring shows. The owner changes it in place; nothing is allocated per frame. */
export interface GroundRing {
  /** The body it lies under. `userData.dimmed` and `userData.fade` weaken it. */
  readonly root: Object3D;
  color: string;
  /** The strength of the request ring, 0..1, or null while nobody is asked. */
  request: number | null;
}

interface Kind {
  mesh: InstancedMesh;
  alpha: InstancedBufferAttribute;
}

interface Ground {
  rings: Set<GroundRing>;
  quiet: Kind;
  request: Kind;
  before: Scene["onBeforeRender"];
}

const grounds = new WeakMap<Scene, Ground>();
const colors = new Map<string, Color>();
const matrix = new Matrix4();
const position = new Vector3();
const scale = new Vector3();
const flat = new Quaternion();

/** Each instance says its own opacity: a pulse, a fade or Crew view's background. */
function material(color: string, vertexColors: boolean): MeshBasicMaterial {
  const m = new MeshBasicMaterial({
    color,
    side: DoubleSide,
    transparent: true,
    vertexColors,
    depthWrite: false,
    toneMapped: false,
    // Flat on the ground, one side at a time is ever seen: without this each kind is drawn twice.
    forceSinglePass: true,
  });
  m.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace(
        "#include <common>",
        "#include <common>\nattribute float ringAlpha;\nvarying float vRingAlpha;",
      )
      .replace("#include <begin_vertex>", "#include <begin_vertex>\nvRingAlpha = ringAlpha;");
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", "#include <common>\nvarying float vRingAlpha;")
      .replace(
        "#include <color_fragment>",
        "#include <color_fragment>\ndiffuseColor.a *= vRingAlpha;",
      );
  };
  m.customProgramCacheKey = () => "ground-ring";
  return m;
}

function createKind(name: "quiet" | "request", room: number): Kind {
  // The geometry carries the per-instance opacity, so each mesh has its own.
  const geometry =
    name === "quiet"
      ? new RingGeometry(QUIET_INNER, QUIET_OUTER, 40).rotateX(-Math.PI / 2)
      : requestRingGeometry();
  const alpha = new InstancedBufferAttribute(new Float32Array(room), 1);
  alpha.setUsage(DynamicDrawUsage);
  geometry.setAttribute("ringAlpha", alpha);
  const mesh = new InstancedMesh(
    geometry,
    name === "quiet" ? material("#ffffff", false) : material(REQUEST, true),
    room,
  );
  mesh.name = `ground-rings-${name}`;
  mesh.instanceMatrix.setUsage(DynamicDrawUsage);
  // Decoration: the hover glow skips it and picking passes through it.
  mesh.userData.isHull = true;
  mesh.raycast = () => {};
  mesh.frustumCulled = false;
  mesh.renderOrder = name === "quiet" ? 4 : 5;
  mesh.count = 0;
  return { mesh, alpha };
}

function disposeKind({ mesh }: Kind): void {
  mesh.removeFromParent();
  mesh.geometry.dispose();
  (mesh.material as MeshBasicMaterial).dispose();
  mesh.dispose();
}

/** Whether the body is in this scene and nothing above it is hidden. */
function isDrawn(body: Object3D, scene: Scene): boolean {
  for (let at: Object3D | null = body; at !== null; at = at.parent) {
    if (!at.visible) return false;
    if (at === scene) return true;
  }
  return false;
}

function put(kind: Kind, alpha: number, color: string | null): void {
  const i = kind.mesh.count++;
  kind.mesh.setMatrixAt(i, matrix);
  kind.alpha.setX(i, alpha);
  if (color === null) return;
  let parsed = colors.get(color);
  if (parsed === undefined) {
    parsed = new Color(color);
    colors.set(color, parsed);
  }
  kind.mesh.setColorAt(i, parsed);
}

function draw(scene: Scene, ground: Ground): void {
  ground.quiet.mesh.count = 0;
  ground.request.mesh.count = 0;
  for (const ring of ground.rings) {
    const { root } = ring;
    if (!isDrawn(root, scene)) continue;
    root.matrixWorld.decompose(position, flat, scale);
    // Where they stand, not where a hop has them this frame.
    position.y += RING_LIFT - ((root.userData.lift as number | undefined) ?? 0);
    matrix.makeScale(scale.x, 1, scale.x).setPosition(position);
    const fade = (root.userData.fade as number | undefined) ?? 1;
    const weight = fade * (root.userData.dimmed === true ? DIMMED : 1);
    if (ring.request === null) put(ground.quiet, QUIET * weight, ring.color);
    else put(ground.request, ring.request * weight, null);
  }
  for (const { mesh, alpha } of [ground.quiet, ground.request]) {
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor !== null) mesh.instanceColor.needsUpdate = true;
    alpha.needsUpdate = true;
  }
}

/** Makes room for one more person than the meshes can hold. */
function grow(scene: Scene, ground: Ground): void {
  const room = ground.quiet.mesh.instanceMatrix.count * 2;
  disposeKind(ground.quiet);
  disposeKind(ground.request);
  ground.quiet = createKind("quiet", room);
  ground.request = createKind("request", room);
  scene.add(ground.quiet.mesh, ground.request.mesh);
}

/** Lays a ring under a body until the returned function is called. */
export function addGroundRing(scene: Scene, ring: GroundRing): () => void {
  let ground = grounds.get(scene);
  if (ground === undefined) {
    const made: Ground = {
      rings: new Set(),
      quiet: createKind("quiet", ROOM),
      request: createKind("request", ROOM),
      before: scene.onBeforeRender,
    };
    scene.onBeforeRender = function (...args) {
      made.before.apply(this, args);
      draw(scene, made);
    };
    scene.add(made.quiet.mesh, made.request.mesh);
    grounds.set(scene, made);
    ground = made;
  }
  if (ground.rings.size === ground.quiet.mesh.instanceMatrix.count) grow(scene, ground);
  ground.rings.add(ring);
  const held = ground;
  return () => {
    held.rings.delete(ring);
    if (held.rings.size > 0) return;
    disposeKind(held.quiet);
    disposeKind(held.request);
    scene.onBeforeRender = held.before;
    grounds.delete(scene);
  };
}
