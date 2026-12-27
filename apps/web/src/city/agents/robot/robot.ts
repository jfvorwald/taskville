import {
  Bone,
  type BufferGeometry,
  Group,
  type Material,
  MathUtils,
  Matrix4,
  Mesh,
  type Object3D,
  Quaternion,
  Skeleton,
  SkinnedMesh,
  Sphere,
  Vector3,
} from "three";
import { CITY_CAMERA } from "../../layout/index.ts";
import { agentScale } from "../scale.ts";
import { LOOP_SECONDS, type WorkArea } from "../workLoop.ts";
import {
  armGeometry,
  BODY_SCALE,
  BONES,
  type BoneName,
  headReachGeometry,
  heldGeometry,
  legGeometry,
  legLength,
  PROPORTIONS,
  packGeometry,
  palmGeometry,
  type RobotKind,
  robotGeometry,
  WRIST,
} from "./geometry.ts";
import { pointerMaterial, robotMaterials } from "./materials.ts";

export { BODY_SCALE, type BoneName, type RobotKind } from "./geometry.ts";

// One robot: a skinned mesh over shared geometry, and the few bones that pose it. A frame writes
// bone transforms through module scratch objects and allocates nothing.

/** Ground covered by one full walk cycle, in units of the geometry; see `footPath`. */
const STRIDE = 0.6;
/** Part of a cycle in which the first step grows out of the standing pose. */
const STEP_OFF = 0.2;
/** How far the toes point outward, standing and walking. */
const TOES_OUT = 0.135;
const TOES_OUT_WALKING = 0.047;
/** Seconds in which the boots come together after the last step. */
const SETTLE_SECONDS = 0.44;
/** The hips turning by more than this at once, on the spot or at a corner, starts a new step. */
const PIVOT = 0.15;
/** A turn on the spot by more than this takes two rounds, or one boot would cross the other. */
const HALF_TURN = 1.6;
/** The upper body turns no farther than this away from the legs. */
const TWIST = 1.3;
/** A longer gap between frames than this is a seek or a hidden tab. */
const MAX_GAP_SECONDS = 0.5;
/** Farther than this in one frame is a new place, not a step. */
export const MAX_STEP = 1.5;
export const STEP_EPSILON = 1e-4;
/** Someone who needs you turns to the viewer, a little off so the visor keeps its depth. */
const ASIDE_OF_VIEWER = -0.13;
/** Turned further than this from the viewer, a robot shows mostly its back. */
const AWAY = (2 * Math.PI) / 3;
/** Whoever turns round from there ends three quarters towards the viewer. */
const THREE_QUARTERS = Math.PI / 4;
/** How far a viewer orbits while a robot turns round, or from one side to the other. */
const TURNS_WITHIN = Math.PI / 18;
/** The way to the viewer before any orbit. */
export const DEFAULT_VIEWER = (CITY_CAMERA.azimuth * Math.PI) / 180;

/** The short way around from one heading to another. */
const turnBetween = (from: number, to: number) =>
  Math.atan2(Math.sin(to - from), Math.cos(to - from));

/**
 * How far from the viewer a robot rests that was stopped `off` from it: as it was, or three
 * quarters toward the viewer, on the same side, if that would show its back. A viewer who orbits
 * sees it turn between these; it does not jump.
 */
function restsAt(off: number): number {
  const beyond = (Math.abs(off) - AWAY) / TURNS_WITHIN;
  if (beyond <= 0) return off;
  const round = MathUtils.lerp(AWAY, THREE_QUARTERS, Math.min(1, beyond));
  return Math.sign(off) * round * Math.min(1, (Math.PI - Math.abs(off)) / TURNS_WITHIN);
}

/** The way from the city to `camera`, as a heading. */
export function viewerOf({ matrixWorld: { elements } }: Object3D): number {
  return Math.atan2(elements[8], elements[10]);
}

export interface RobotInput {
  /** Where the feet are in the city; only the distance walked since the last update counts. */
  x: number;
  z: number;
  heading: number;
  work: WorkArea | undefined;
  asking: boolean;
  /** At rest, turn round if it would show the viewer its back. The city's two layers ask for it. */
  front?: boolean;
  /** At rest, stand this way instead of the heading: the place it stands at says so. */
  stands?: number | undefined;
  /** Where the viewer looks from, as a heading (`viewerOf`). Default: the city's own view. */
  viewer?: number;
  /** Where the upper body turns to on the way, as a heading. Default: ahead. */
  faces?: number | undefined;
  /** Both hands hold something in front, also on the way. */
  carrying?: boolean;
  /** The clock the work loops follow. */
  seconds: number;
  /** Reduced motion: no walking, no work loops. */
  still: boolean;
}

export interface Robot {
  /** Add this to the agent's group, which owns the position, the heading and the scale. */
  readonly root: Group;
  readonly mesh: SkinnedMesh;
  /** Top of the helmet above the ground, in world meters at scale 1. */
  readonly crown: number;
  update(input: RobotInput): void;
  bone(name: BoneName): Bone;
  boneIndex(name: BoneName): number;
  /** Lays `object`, a child of the same group as `root`, over a bone or between the gloves. */
  follow(name: "body" | "head" | "grip", object: Object3D): void;
  setMaterials(materials: Material[]): void;
  dispose(): void;
}

const NEUTRAL = { suit: "#8d8ae0" };
const TAU = Math.PI * 2;
const UP = new Vector3(0, 1, 0);

/** Where each glove is while it holds a result, beside the middle of the cube. */
const GRIP = { x: 0.13, y: 0.1, z: 0.29 } as const;
const gripMatrix = new Matrix4().makeTranslation(0, GRIP.y, GRIP.z);

const shoulder = new Vector3();
const palm = new Vector3();
const elbow = new Vector3();
const wrist = new Vector3();
const pole = new Vector3();
const span = new Vector3();
const ankle = new Vector3();
const socket = new Vector3();
const knee = new Vector3();
const foot = { y: 0, z: 0 };
const turnTo = new Quaternion();
const composed = new Matrix4();

/** One foot over a cycle: planted while the body passes, then lifted and brought forward. */
export function footPath(cycle: number, out: { y: number; z: number }): void {
  const phase = cycle - Math.floor(cycle);
  if (phase <= 0.5) {
    out.y = 0;
    out.z = STRIDE / 4 - STRIDE * phase;
    return;
  }
  const q = 2 * phase - 1;
  out.y = 0.078 * Math.sin(Math.PI * q) ** 2;
  out.z = -STRIDE / 4 + (STRIDE / 2) * q - (STRIDE * Math.sin(TAU * q)) / TAU;
}

/** Stands `bone` on `from`, its length along the way to `to`. */
function link(bone: Bone, from: Vector3, to: Vector3): void {
  bone.position.copy(from);
  bone.quaternion.setFromUnitVectors(UP, span.subVectors(to, from).normalize());
}

/** The elbow for a palm: `pole` picks the way it folds. */
function bendArm(upper: number, forearm: number): void {
  span.subVectors(palm, shoulder);
  const distance = span.length();
  span.divideScalar(distance);
  const along = (distance * distance + upper * upper - forearm * forearm) / (2 * distance);
  const bend = Math.sqrt(Math.max(0, upper * upper - along * along));
  pole.addScaledVector(span, -span.dot(pole)).normalize();
  elbow.copy(shoulder).addScaledVector(span, along).addScaledVector(pole, bend);
}

export function createRobot(kind: RobotKind): Robot {
  const size = PROPORTIONS[kind];
  const pip = kind === "pip";
  const worldStride = STRIDE * BODY_SCALE * agentScale(pip ? "subagent" : "session");
  const leg = legLength(size.hip);

  const root = new Group();
  const turn = new Group();
  turn.scale.setScalar(BODY_SCALE);
  root.add(turn);

  const bones = BONES.map((name) => {
    const bone = new Bone();
    bone.name = name;
    return bone;
  });
  const byName = Object.fromEntries(BONES.map((name, i) => [name, bones[i]])) as Record<
    BoneName,
    Bone
  >;
  turn.add(byName.ground, byName.body);
  byName.body.add(
    byName.head,
    byName.book,
    byName.upperArmLeft,
    byName.forearmLeft,
    byName.handLeft,
    byName.upperArmRight,
    byName.forearmRight,
    byName.handRight,
  );
  byName.handLeft.add(byName.fingers, byName.palm);
  byName.handRight.add(byName.hammer, byName.beaker);
  const legs = ([1, -1] as const).map((s) => {
    const side = s === 1 ? "Left" : "Right";
    const parts = {
      s,
      thigh: byName[`thigh${side}`],
      shin: byName[`shin${side}`],
      foot: byName[`foot${side}`],
      // Where the boot is, and where the step off or the settling began.
      x: s * (size.legX + 0.023),
      y: 0,
      z: 0.018 * s,
      yaw: s * TOES_OUT,
      // How far that is from its place in the walk or at rest, which it makes up for in the air.
      fromX: 0,
      fromY: 0,
      fromZ: 0,
      fromYaw: 0,
      // Cycles since then, and from then until this boot leaves the ground.
      begun: 0,
      lifts: 0,
      // Whether it has settled already, while the other one still does.
      down: false,
      // Whether it was in the air on the last frame of the walk.
      flying: false,
    };
    turn.add(parts.thigh, parts.shin, parts.foot);
    return parts;
  });
  const arms = ([1, -1] as const).map((s) => {
    const side = s === 1 ? "Left" : "Right";
    return {
      s,
      upper: byName[`upperArm${side}`],
      fore: byName[`forearm${side}`],
      hand: byName[`hand${side}`],
    };
  });
  byName.head.position.y = size.head;
  byName.book.position.set(0, 0.08, 0.278);
  byName.book.rotation.x = 0.45;

  const mesh = new SkinnedMesh(robotGeometry(kind), robotMaterials(NEUTRAL));
  // Parts are modelled around their own bone, so every inverse is the identity.
  mesh.bind(
    new Skeleton(
      bones,
      bones.map(() => new Matrix4()),
    ),
    new Matrix4(),
  );
  // three.js would measure the posed body once and keep that; this holds any pose.
  mesh.boundingSphere = new Sphere(new Vector3(0, 0.6, 0), 1);
  // The hover glow and the pointer use the plain shapes beside it (`AgentBlock`, `SubagentCrew`).
  mesh.userData.isHull = true;
  mesh.raycast = () => {};
  turn.add(mesh);
  // The limbs move outside those shapes, so each part carries its own. A lowered palm
  // and a prop that is put away have no size.
  const reach = (bone: Bone, geometry: BufferGeometry) => {
    const hit = new Mesh(geometry, pointerMaterial());
    hit.userData.isHull = true;
    bone.add(hit);
  };
  reach(byName.head, headReachGeometry(kind));
  reach(byName.body, packGeometry(kind));
  reach(byName.palm, palmGeometry());
  for (const prop of ["book", "hammer", "beaker"] as const) reach(byName[prop], heldGeometry(prop));
  for (const { thigh, shin, foot: boot } of legs) {
    reach(thigh, legGeometry(kind, "thigh"));
    reach(shin, legGeometry(kind, "shin"));
    reach(boot, legGeometry(kind, "foot"));
  }
  for (const { upper, fore } of arms) {
    reach(upper, armGeometry(kind, "upperArm"));
    reach(fore, armGeometry(kind, "forearm"));
  }

  let lastX: number | undefined;
  let lastZ = 0;
  let lastSeconds = 0;
  let cycle = 0;
  let stepping = false;
  /** 1 or -1: the way through the cycle. */
  let direction = 1;
  /** How far the settling has come, 0 to 1. */
  let settled = 1;
  /** The boot that settles first; the other one stands until then. */
  let first = legs[0];
  /** How far this round of settling leaves the boots turned away from the hips. */
  let aim = 0;
  /** Which way the hips last faced in the city. */
  let facing: number | undefined;

  /** The boots stay where they are in the city while the hips turn by `angle`. */
  const pivot = (angle: number) => {
    const sin = Math.sin(angle);
    const cos = Math.cos(angle);
    for (const l of legs) {
      const { x, z } = l;
      l.x = x * cos - z * sin;
      l.z = x * sin + z * cos;
      l.yaw = turnBetween(angle, l.yaw);
    }
  };

  /** The same for where the boots began to settle. */
  const pivotStart = (angle: number) => {
    const sin = Math.sin(angle);
    const cos = Math.cos(angle);
    for (const l of legs) {
      const { fromX, fromZ } = l;
      l.fromX = fromX * cos - fromZ * sin;
      l.fromZ = fromX * sin + fromZ * cos;
      l.fromYaw -= angle;
    }
  };

  const phaseOf = ({ s }: { s: number }) => {
    const phase = cycle + (s === 1 ? 0.5 : 0);
    return phase - Math.floor(phase);
  };

  /** The walk goes on from where the boot is: on the ground it stays there until it lifts. */
  const keep = (l: (typeof legs)[number]) => {
    const phase = phaseOf(l);
    footPath(phase, foot);
    l.fromX = l.x - l.s * (size.legX + 0.023);
    l.fromY = l.y - foot.y;
    l.fromZ = l.z - foot.z;
    l.fromYaw = l.yaw - l.s * TOES_OUT_WALKING;
    l.begun = 0;
    l.lifts = phase > 0.5 ? 0 : direction < 0 ? phase : 0.5 - phase;
  };

  /** Starts the cycle on the boot in front, where it stands, so that it stays there. */
  const stepOff = () => {
    const [left, right] = legs as [(typeof legs)[number], (typeof legs)[number]];
    const leftFirst = left.y === right.y ? (left.z - right.z) * direction >= 0 : left.y < right.y;
    const standing = leftFirst ? left : right;
    const phase = Math.min(0.5, Math.max(0, (STRIDE / 4 - standing.z) / STRIDE));
    cycle = phase - (standing.s === 1 ? 0.5 : 0);
    for (const l of legs) keep(l);
  };

  const update = (input: RobotInput) => {
    const { asking, still } = input;
    const goneX = lastX === undefined ? 0 : input.x - lastX;
    const goneZ = lastX === undefined ? 0 : input.z - lastZ;
    const step = Math.hypot(goneX, goneZ);
    lastX = input.x;
    lastZ = input.z;
    const walking = !still && step > STEP_EPSILON && step < MAX_STEP;
    // The cycle follows the ground covered, so the standing foot stays where it is.
    // Someone who backs off walks the same cycle the other way.
    const ahead = goneX * Math.sin(input.heading) + goneZ * Math.cos(input.heading);
    // On the way only the body turns to the viewer; the legs keep to the path.
    const viewer = input.viewer ?? DEFAULT_VIEWER;
    const toViewer = asking ? viewer + ASIDE_OF_VIEWER - input.heading : 0;
    const off = turnBetween(viewer, input.heading);
    const round = input.front === true ? restsAt(off) - off : 0;
    const rest = input.stands === undefined ? round : turnBetween(input.heading, input.stands);
    turn.rotation.y = walking ? 0 : asking ? toViewer : rest;
    const hips = input.heading + turn.rotation.y;
    const swing = facing === undefined ? 0 : turnBetween(facing, hips);
    facing = hips;
    const pivots = Math.abs(swing) > PIVOT;
    const turns = !still && Math.abs(swing) > 1e-6;
    if (turns) pivot(swing);
    let holds = false;
    let cut = false;
    if (walking) {
      const back = direction;
      direction = ahead < 0 ? -1 : 1;
      // What it moves sideways, into its lane or out of it, is not in the cycle.
      const local = STRIDE / worldStride;
      const aside = (goneX * Math.cos(input.heading) - goneZ * Math.sin(input.heading)) * local;
      const drifts = Math.abs(aside) > 1e-6;
      if (!stepping || pivots) stepOff();
      else {
        for (const l of legs) {
          // A boot that came down beside its place stays there for this step too.
          const beside = l.begun > l.lifts && l.begun < l.lifts + STEP_OFF;
          if ((turns || drifts || direction !== back || beside) && phaseOf(l) <= 0.5) keep(l);
        }
      }
      for (const l of legs) if (phaseOf(l) <= 0.5) l.fromX -= aside;
      for (const l of legs) l.flying = phaseOf(l) > 0.5;
      cycle = (cycle + ahead / worldStride) % 1;
      for (const l of legs) {
        l.begun += Math.abs(ahead) / worldStride;
        // One that lands before it has made up for everything is set down where it is.
        const beside = l.begun > l.lifts && l.begun < l.lifts + STEP_OFF;
        if (l.flying && beside && phaseOf(l) <= 0.5) keep(l);
      }
    } else {
      // Hips that turn slowly leave the boots behind until those need a step.
      const twisted = settled >= 1 && legs.some((l) => Math.abs(l.yaw - l.s * TOES_OUT) > PIVOT);
      const settles = stepping || pivots || twisted;
      const stood = settled >= 1 && !settles;
      if (settles) {
        settled = 0;
        // A boot in the air comes down first.
        first = legs[1].y > legs[0].y ? legs[1] : legs[0];
        const off = turnBetween(first.s * TOES_OUT, first.yaw);
        aim = Math.abs(off) > HALF_TURN ? off / 2 : 0;
        for (const l of legs) {
          l.fromX = l.x;
          l.fromY = l.y;
          l.fromZ = l.z;
          const toes = l.s * TOES_OUT + aim;
          l.fromYaw = toes + turnBetween(toes, l.yaw);
          l.down = false;
        }
      } else if (turns && !stood) pivotStart(swing);
      const gap = input.seconds - lastSeconds;
      cut = still || step >= MAX_STEP || gap < 0 || gap > MAX_GAP_SECONDS;
      if (cut) aim = 0;
      settled = cut ? 1 : Math.min(1, settled + gap / SETTLE_SECONDS);
      holds = stood && !cut;
    }
    stepping = walking;
    lastSeconds = input.seconds;
    const work = walking || asking ? undefined : input.work;
    const loop = still ? 0.25 : input.seconds / LOOP_SECONDS;
    const beat = Math.sin(loop * TAU);
    const reading = work === "archives";
    const carrying = input.carrying === true && !asking;

    const sway = walking ? Math.sin(cycle * TAU) : 0;
    const tilt = walking ? Math.cos(cycle * TAU) : 0;
    const { body, head } = byName;
    const aside =
      !walking || input.faces === undefined
        ? 0
        : Math.max(-TWIST, Math.min(TWIST, turnBetween(input.heading, input.faces)));
    body.position.set(
      0.012 * sway,
      size.hip + (walking ? -0.018 * Math.cos(cycle * TAU * 2) : 0),
      0,
    );
    body.rotation.set(
      asking ? 0 : walking ? 0.105 : work === undefined ? 0 : 0.044,
      asking && walking ? toViewer : aside - 0.102 * tilt,
      asking ? 0.045 : -sway * 0.038,
    );
    head.rotation.set(
      asking
        ? -0.21
        : reading
          ? 0.02 + 0.01 * beat
          : work !== undefined
            ? -0.08
            : walking
              ? -0.148
              : -0.16,
      asking ? 0.07 : tilt * 0.084,
      asking ? 0.09 : walking ? sway * 0.024 : pip ? 0.039 : -0.046,
    );
    head.position.z = reading ? 0.043 : 0;

    byName.palm.scale.setScalar(asking ? 1.08 : 0);
    byName.fingers.scale.setScalar(asking ? 0 : 1);
    byName.book.scale.setScalar(reading ? 1 : 0);
    byName.hammer.scale.setScalar(work === "workshop" ? 1 : 0);
    byName.beaker.scale.setScalar(work === "testLab" ? 1 : 0);

    const away = walking ? 0 : aim;
    const sin = Math.sin(away);
    const cos = Math.cos(away);
    for (const l of legs) {
      const beside = l.s * (size.legX + 0.023);
      const rest = 0.018 * l.s * cos - beside * sin;
      const side = beside * cos + 0.018 * l.s * sin;
      let x = side;
      const standing = l.yaw;
      l.yaw = l.s * (walking ? TOES_OUT_WALKING : TOES_OUT) + away;
      if (walking) {
        footPath(phaseOf(l), foot);
        // A boot on the ground keeps its place there until it lifts.
        const left = Math.min(1, Math.max(0, 1 - (l.begun - l.lifts) / STEP_OFF));
        l.yaw += l.fromYaw * left;
        x += l.fromX * left;
        // What it still has to make up for in the air is a step of its own.
        const owed = Math.min(1, Math.hypot(l.fromX, l.fromZ) / 0.1);
        const hop = phaseOf(l) > 0.5 ? 0.16 * owed * left * (1 - left) : 0;
        foot.y = Math.max(foot.y / 4, foot.y + l.fromY * Math.max(0, 1 - l.begun / STEP_OFF)) + hop;
        foot.z += l.fromZ * left;
      } else if (holds || (l.down && !cut)) {
        x = l.x;
        l.yaw = standing;
        foot.y = l.y;
        foot.z = l.z;
      } else if (settled < 1) {
        const come = Math.min(1, Math.max(0, 2 * settled - (l === first ? 0 : 1)));
        l.down = come === 1;
        const twist = Math.abs(l.fromYaw - l.yaw) / 0.3;
        const apart = Math.hypot(l.fromX - side, l.fromZ - rest) / 0.1;
        const lift = Math.min(1, apart + twist) * 0.04;
        x = l.fromX + (side - l.fromX) * come;
        l.yaw += (l.fromYaw - l.yaw) * (1 - come);
        foot.y = l.fromY * (1 - come) + lift * Math.sin(Math.PI * come);
        foot.z = l.fromZ + (rest - l.fromZ) * come;
      } else {
        foot.y = 0;
        foot.z = rest;
      }
      l.x = x;
      l.y = foot.y;
      l.z = foot.z;
      ankle.set(x, 0.089 + foot.y, foot.z);
      socket.set(l.s * size.legX + 0.012 * sway, body.position.y - 0.015, 0);
      const bend = Math.sqrt(Math.max(0, leg * leg - socket.distanceToSquared(ankle) / 4));
      pole
        .set(l.s * 0.08, (ankle.z - socket.z) / (socket.y - ankle.y), 1)
        .normalize()
        .multiplyScalar(bend);
      knee.addVectors(ankle, socket).multiplyScalar(0.5).add(pole);
      link(l.thigh, knee, socket);
      link(l.shin, ankle, knee);
      l.foot.position.set(x, foot.y, foot.z);
      l.foot.rotation.set(foot.y * 2.2, l.yaw, 0);
    }

    for (const { s, upper, fore, hand } of arms) {
      const raised = s === 1 && asking;
      let settle = 0.68;
      shoulder.set(s * size.shoulder[0], size.shoulder[1], 0.003);
      pole.set(s * 0.12, 0, -1);
      if (raised) {
        pole.set(s * 0.9, -0.47, -0.24);
        palm.set(pip ? 0.461 : 0.478, pip ? 0.475 : 0.479, -0.016);
        hand.rotation.set(-0.29, 0.26, Math.PI - 0.13);
        settle = 0;
      } else if (reading || carrying) {
        pole.set(s * 0.45, -1, 0);
        if (reading) palm.set(s * 0.168, 0.078, 0.234);
        else palm.set(s * GRIP.x, GRIP.y, GRIP.z);
        hand.rotation.set(-1.68, -s * 0.4, 0);
        settle = 0.48;
      } else if (work === "workshop") {
        pole.set(s * 0.5, -1, -0.2);
        if (s === -1) {
          // Raise the hammer, strike, recover; the other hand steadies the work. The top of the
          // swing stays under the eyes, seen from the default view.
          palm.set(-0.16, 0.13 + 0.09 * beat, 0.22);
          hand.rotation.set(-0.35 - 0.75 * beat, 0, 0);
        } else {
          palm.set(0.11, -0.01, 0.23);
          hand.rotation.set(-1.4, 0, 0);
        }
        settle = 0;
      } else if (work === "testLab") {
        pole.set(s * 0.5, -1, -0.2);
        if (s === -1) {
          palm.set(-0.1, 0.1, 0.24);
          hand.rotation.set(0.1, 0, 0.3 * beat);
        } else {
          palm.set(0.12, 0.03, 0.22);
          hand.rotation.set(-1.3, 0, 0);
        }
        settle = 0;
      } else if (walking) {
        palm.set(s * 0.19, -0.105 + 0.061 * tilt * s, 0.051 + 0.218 * tilt * s);
        hand.rotation.set(-0.4 - 0.57 * tilt * s, s * 0.55, s * 0.1);
      } else {
        palm.set(s * 0.209, pip ? -0.124 : -0.166, 0.08);
        hand.rotation.set(-0.23, s * 0.55, s * 0.1);
      }
      bendArm(size.upperArm, size.forearm);
      hand.position.copy(palm);
      if (settle > 0) {
        span.subVectors(elbow, palm).normalize();
        hand.quaternion.slerp(turnTo.setFromUnitVectors(UP, span), settle);
      }
      wrist.lerpVectors(palm, elbow, WRIST);
      link(upper, elbow, shoulder);
      link(fore, wrist, elbow);
    }
  };

  const robot: Robot = {
    root,
    mesh,
    crown: (size.hip + size.head + size.helmetTop) * BODY_SCALE,
    update,
    bone: (name) => byName[name],
    boneIndex: (name) => BONES.indexOf(name),
    follow(name, object) {
      turn.updateMatrix();
      byName.body.updateMatrix();
      composed.multiplyMatrices(turn.matrix, byName.body.matrix);
      if (name === "head") {
        byName.head.updateMatrix();
        composed.multiply(byName.head.matrix);
      } else if (name === "grip") composed.multiply(gripMatrix);
      composed.decompose(object.position, object.quaternion, object.scale);
    },
    setMaterials(materials) {
      if (mesh.material !== materials) mesh.material = materials;
    },
    dispose() {
      mesh.skeleton.dispose();
    },
  };
  update({ x: 0, z: 0, heading: 0, work: undefined, asking: false, seconds: 0, still: true });
  lastX = undefined;
  return robot;
}
