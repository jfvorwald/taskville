import { type Bone, Sprite, Vector3 } from "three";
import { describe, expect, it } from "vitest";
import { LABEL_HEIGHT } from "../../../src/city/agents/labelEntries.ts";
import { ROLES } from "../../../src/city/agents/robot/geometry.ts";
import {
  type BoneName,
  createRobot,
  type Robot,
  type RobotInput,
} from "../../../src/city/agents/robot/robot.ts";
import { agentScale } from "../../../src/city/agents/scale.ts";
import { EMOTE_SIZE, placeEmote } from "../../../src/city/attention/marks.ts";
import { HELPER_SCALE } from "../../../src/city/crew/subagents/generation.ts";
import { PILL_SIZE, placePill } from "../../../src/city/crew/subagents/resources.ts";
import {
  CITY_CAMERA,
  CITY_LAYOUT,
  fitZoom,
  projectToScreen,
} from "../../../src/city/layout/index.ts";

// M11.15: Courier (sessions) and Pip (helpers) as the desktop view shows them. Every size here is
// in CSS pixels of the city camera at 1440 by 900.

const VIEW = { width: 1440, height: 900 };
const ZOOM = fitZoom(VIEW, CITY_CAMERA, CITY_LAYOUT);

const STILL: RobotInput = {
  x: 0,
  z: 0,
  heading: 0,
  work: undefined,
  asking: false,
  seconds: 0,
  still: false,
};

/** Both renderers draw these: `AgentBlock` either one, the crew layer Pip at `HELPER_SCALE`. */
const KINDS = [
  { kind: "courier", scale: agentScale("session") },
  { kind: "pip", scale: agentScale("subagent") },
  { kind: "pip", scale: HELPER_SCALE },
] as const;

/** Poses the robot and puts it where a renderer would, with world matrices up to date. */
function pose(robot: Robot, scale: number, over: Partial<RobotInput> = {}) {
  const input = { ...STILL, ...over };
  robot.update(input);
  robot.root.position.set(input.x, 0, input.z);
  robot.root.rotation.y = input.heading;
  robot.root.scale.setScalar(scale);
  robot.root.updateMatrixWorld(true);
}

const at = new Vector3();

/** World positions of every body vertex that moves with one of `bones`. */
function vertices(robot: Robot, bones: readonly BoneName[]): Vector3[] {
  const { mesh } = robot;
  const skin = mesh.geometry.getAttribute("skinIndex");
  const indices = new Set(bones.map((name) => robot.boneIndex(name)));
  const out: Vector3[] = [];
  for (let i = 0; i < skin.count; i++) {
    if (!indices.has(skin.getX(i))) continue;
    mesh.getVertexPosition(i, at);
    out.push(at.clone().applyMatrix4(mesh.matrixWorld));
  }
  expect(out.length).toBeGreaterThan(0);
  return out;
}

function extent(points: readonly Vector3[]) {
  const seen = points.map((p) => projectToScreen(p, ZOOM, VIEW, CITY_CAMERA));
  const xs = seen.map(({ x }) => x);
  const ys = seen.map(({ y }) => y);
  return {
    left: Math.min(...xs),
    right: Math.max(...xs),
    top: Math.min(...ys),
    bottom: Math.max(...ys),
  };
}

const worldOf = (bone: Bone) => bone.getWorldPosition(new Vector3());

describe.each(KINDS)("$kind at scale $scale", ({ kind, scale }) => {
  it.each([0, 0.9, Math.PI / 2, Math.PI, -2.2])(
    "raises an open palm that clears the visor, whatever way it stood (heading %f)",
    (heading) => {
      const robot = createRobot(kind);
      pose(robot, scale, { asking: true, heading });
      const palm = extent(vertices(robot, ["palm"]));
      const head = extent(vertices(robot, ["head"]));
      expect(palm.left - head.right).toBeGreaterThan(0);
      // Above the shoulder, and the ordinary glove is not drawn over it.
      expect(palm.bottom).toBeLessThan(extent(vertices(robot, ["body"])).top + 8);
      expect(robot.bone("fingers").scale.x).toBe(0);
    },
  );

  it("keeps the palm out of sight when nobody is asked", () => {
    const robot = createRobot(kind);
    pose(robot, scale);
    expect(robot.bone("palm").scale.x).toBe(0);
    expect(robot.bone("fingers").scale.x).toBe(1);
  });

  it("keeps the standing foot planted and swings the other one", () => {
    const robot = createRobot(kind);
    const step = 0.02;
    pose(robot, scale, { x: 0 });
    let planted = 0;
    let previous: Vector3[] | undefined;
    for (let i = 1; i <= 400; i++) {
      // Walks towards +x, so it faces that way.
      pose(robot, scale, { x: i * step, heading: Math.PI / 2 });
      const feet = [worldOf(robot.bone("footLeft")), worldOf(robot.bone("footRight"))];
      const before = previous;
      if (before !== undefined) {
        const slides = feet.map((foot, side) => Math.abs(foot.x - (before[side] as Vector3).x));
        // One foot rests on the ground while the body passes over it.
        const resting = feet.map((foot) => foot.y < 1e-6);
        expect(resting.some(Boolean)).toBe(true);
        for (const side of [0, 1]) {
          if (!resting[side]) continue;
          if ((before[side] as Vector3).y > 1e-6) continue;
          expect(slides[side]).toBeLessThan(step * 0.1);
          planted++;
        }
      }
      previous = feet;
    }
    expect(planted).toBeGreaterThan(300);
  });

  it("swings each arm against the leg on its side", () => {
    const robot = createRobot(kind);
    const local = (name: BoneName) => robot.root.worldToLocal(worldOf(robot.bone(name)));
    let opposed = 0;
    let counted = 0;
    for (let i = 0; i <= 200; i++) {
      pose(robot, scale, { x: i * 0.05, heading: Math.PI / 2 });
      const foot = local("footLeft").z - local("footRight").z;
      const hand = local("handLeft").z - local("handRight").z;
      if (Math.abs(foot) < 0.3 || i < 2) continue;
      counted++;
      if (Math.sign(foot) !== Math.sign(hand)) opposed++;
    }
    expect(counted).toBeGreaterThan(50);
    expect(opposed / counted).toBeGreaterThan(0.95);
  });

  it("holds a book in front and looks down at it while reading", () => {
    const robot = createRobot(kind);
    pose(robot, scale);
    const gaze = (r: Robot) => r.bone("head").getWorldDirection(new Vector3()).y;
    const ahead = gaze(robot);
    expect(robot.bone("book").scale.x).toBe(0);
    pose(robot, scale, { work: "archives" });
    expect(robot.bone("book").scale.x).toBe(1);
    expect(gaze(robot)).toBeLessThan(ahead - 0.2);
    expect(worldOf(robot.bone("book")).z).toBeGreaterThan(0.3 * scale);
  });

  it("puts everything down to ask, and while it walks", () => {
    for (const work of ["archives", "workshop", "testLab"] as const) {
      const robot = createRobot(kind);
      const prop = ({ archives: "book", workshop: "hammer", testLab: "beaker" } as const)[work];
      pose(robot, scale, { work });
      expect(robot.bone(prop).scale.x).toBe(1);
      pose(robot, scale, { work, asking: true });
      expect(robot.bone(prop).scale.x).toBe(0);
      pose(robot, scale, { work, x: robot.root.position.x + 0.1 });
      expect(robot.bone(prop).scale.x).toBe(0);
    }
  });

  it("stands still under reduced motion", () => {
    const robot = createRobot(kind);
    const snapshot = () => robot.mesh.skeleton.bones.flatMap((bone) => bone.matrixWorld.elements);
    for (const over of [{}, { asking: true }, { work: "workshop" }, { work: "testLab" }] as const) {
      pose(robot, scale, { ...over, still: true, seconds: 1 });
      const first = [...snapshot()];
      pose(robot, scale, { ...over, still: true, seconds: 1.37 });
      expect(snapshot()).toEqual(first);
    }
  });

  it("writes the same bones every frame", () => {
    const robot = createRobot(kind);
    const { bones } = robot.mesh.skeleton;
    const parts = bones.map((bone) => [bone.position, bone.quaternion, bone.scale]);
    for (let i = 0; i < 50; i++) {
      pose(robot, scale, { x: i * 0.04, seconds: i / 60, work: i > 25 ? "archives" : undefined });
    }
    expect(robot.mesh.skeleton.bones).toBe(bones);
    bones.forEach((bone, i) => {
      expect([bone.position, bone.quaternion, bone.scale]).toEqual(parts[i]);
      for (const value of bone.matrixWorld.elements) expect(Number.isFinite(value)).toBe(true);
    });
  });
});

describe("sizes at 1440 by 900", () => {
  // The helmet's own top, without Courier's vane or Pip's antenna.
  const height = (kind: "courier" | "pip", scale: number) => {
    const robot = createRobot(kind);
    pose(robot, scale, { heading: Math.PI / 4 });
    return robot.crown * scale * ZOOM * Math.cos((CITY_CAMERA.elevation * Math.PI) / 180);
  };

  it("draws sessions 70 px and helpers 46 px from sole to crown", () => {
    expect(height("courier", agentScale("session"))).toBeCloseTo(70, 0);
    expect(height("pip", agentScale("subagent"))).toBeCloseTo(46, 0);
  });

  it("draws a helper the same size in the crew as on its own", () => {
    expect(HELPER_SCALE).toBe(agentScale("subagent"));
  });
});

describe("shared parts", () => {
  it("uses one geometry for every robot of a kind", () => {
    expect(createRobot("courier").mesh.geometry).toBe(createRobot("courier").mesh.geometry);
    expect(createRobot("pip").mesh.geometry).toBe(createRobot("pip").mesh.geometry);
    expect(createRobot("pip").mesh.geometry).not.toBe(createRobot("courier").mesh.geometry);
  });

  it("stays inside the budget for a crowd", () => {
    for (const kind of ["courier", "pip"] as const) {
      const { geometry } = createRobot(kind).mesh;
      // The warning outline is drawn only around a robot in trouble.
      const drawn = geometry.groups.filter((_, i) => ROLES[i] !== "warning");
      expect(drawn.reduce((sum, { count }) => sum + count / 3, 0)).toBeLessThan(6_000);
      // The block robot took nine draws.
      expect(drawn.length).toBeLessThanOrEqual(5);
    }
  });
});

describe("the room around the head", () => {
  const TURNS = [0, 1, 2, 3, 4, 5, 6, 7].map((n) => (n * Math.PI) / 4);

  /** Where a sprite that faces the camera is drawn, relative to the robot's feet. */
  function spriteBox(sprite: Sprite) {
    const { x, y } = projectToScreen(sprite.position, ZOOM, VIEW, CITY_CAMERA);
    const left = x - sprite.center.x * sprite.scale.x * ZOOM;
    const top = y - (1 - sprite.center.y) * sprite.scale.y * ZOOM;
    return {
      left,
      right: left + sprite.scale.x * ZOOM,
      top,
      bottom: top + sprite.scale.y * ZOOM,
    };
  }

  /** The label layer draws a name this far above its anchor. */
  const LABEL_GAP = 4;

  const apart = (a: ReturnType<typeof extent>, b: ReturnType<typeof extent>) =>
    a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top;

  it.each(KINDS)("puts the name of a $kind at scale $scale just above it", ({ kind, scale }) => {
    const robot = createRobot(kind);
    const label = projectToScreen(new Vector3(0, LABEL_HEIGHT * scale, 0), ZOOM, VIEW, CITY_CAMERA);
    for (const heading of TURNS) {
      for (const asking of [false, true]) {
        pose(robot, scale, { heading, asking });
        const { top } = extent(vertices(robot, ["head", "palm"]));
        expect(label.y, `heading ${heading}, asking ${asking}`).toBeLessThanOrEqual(top);
        expect(label.y).toBeGreaterThan(top - 14);
      }
    }
  });

  it.each(KINDS)("keeps the crew pills of a $kind at scale $scale off its signals", (shown) => {
    const { kind, scale } = shown;
    const robot = createRobot(kind);
    const emote = new Sprite();
    placeEmote(emote, scale);
    expect(emote.scale.x).toBe(EMOTE_SIZE);
    const label = projectToScreen(new Vector3(0, LABEL_HEIGHT * scale, 0), ZOOM, VIEW, CITY_CAMERA);
    for (const side of ["left", "right"] as const) {
      const pill = new Sprite();
      placePill(pill, side, scale);
      expect([pill.scale.x, pill.scale.y]).toEqual(PILL_SIZE);
      const box = spriteBox(pill);
      expect(box.top, "below the name").toBeGreaterThanOrEqual(label.y - LABEL_GAP);
      expect(apart(box, spriteBox(emote)), `${side} pill and emote`).toBe(true);
      pose(robot, scale, { asking: true });
      expect(apart(box, extent(vertices(robot, ["palm"]))), `${side} pill and palm`).toBe(true);
      expect(apart(box, extent(vertices(robot, ["head"]))), `${side} pill and head`).toBe(true);
    }
  });
});
