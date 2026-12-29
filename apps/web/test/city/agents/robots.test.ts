import {
  type Bone,
  Box3,
  type BoxGeometry,
  type Intersection,
  Mesh,
  type MeshStandardMaterial,
  Raycaster,
  SkinnedMesh,
  Sprite,
  Vector3,
} from "three";
import { describe, expect, it } from "vitest";
import { projectColor } from "../../../src/city/agents/identity.ts";
import { LABEL_SIZE } from "../../../src/city/agents/LabelSprite.tsx";
import { LABEL_HEIGHT } from "../../../src/city/agents/labelEntries.ts";
import { ROLES } from "../../../src/city/agents/robot/geometry.ts";
import { robotMaterials } from "../../../src/city/agents/robot/materials.ts";
import {
  type BoneName,
  createRobot,
  DEFAULT_VIEWER,
  type Robot,
  type RobotInput,
} from "../../../src/city/agents/robot/robot.ts";
import { agentScale } from "../../../src/city/agents/scale.ts";
import {
  BADGE_ASIDE,
  BADGE_BELOW_EMOTE_Y,
  EMOTE_SIZE,
  EMOTE_Y,
  placeEmote,
} from "../../../src/city/attention/marks.ts";
import { PLAZA_HEIGHT } from "../../../src/city/buildings/Ground.tsx";
import { CREW_INDIVIDUAL_LIMIT } from "../../../src/city/crew/subagents/crew.ts";
import { HELPER_SCALE } from "../../../src/city/crew/subagents/generation.ts";
import {
  crewGeometries,
  PILL_SIZE,
  placeMarker,
  placePill,
} from "../../../src/city/crew/subagents/resources.ts";
import { CrewFormation, groundSpot, reachOf } from "../../../src/city/crew/subagents/spots.ts";
import {
  CITY_CAMERA,
  CITY_LAYOUT,
  cameraPosition,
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

function extent(points: readonly Vector3[], camera = CITY_CAMERA) {
  const seen = points.map((p) => projectToScreen(p, ZOOM, VIEW, camera));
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

/**
 * How much of each eye's face the default view sees: the share of rays from the camera to points
 * of it that nothing else of the robot stops.
 */
function eyesSeen(robot: Robot): number[] {
  const { mesh } = robot;
  mesh.computeBoundingSphere();
  const { position, skinIndex } = mesh.geometry.attributes;
  if (position === undefined || skinIndex === undefined) throw new Error("No skinned geometry");
  const light = ROLES.indexOf("light");
  const group = mesh.geometry.groups.find((g) => g.materialIndex === light);
  if (group === undefined) throw new Error("No lit group");
  const head = robot.boneIndex("head");
  const index = mesh.geometry.index;
  const used = new Set<number>();
  for (let i = group.start; i < group.start + group.count; i++) {
    const v = index === null ? i : index.getX(i);
    if (skinIndex.getX(v) === head) used.add(v);
  }
  const { x, y, z } = cameraPosition(CITY_CAMERA);
  const { target } = CITY_CAMERA;
  const toCamera = new Vector3(x - target.x, y - target.y, z - target.z).normalize();
  const ray = new Raycaster();
  return [-1, 1].map((side) => {
    const eye = [...used].filter((v) => Math.sign(position.getX(v)) === side);
    const front = Math.max(...eye.map((v) => position.getZ(v)));
    const face = eye.filter((v) => position.getZ(v) > front - 0.004);
    const points = face.map((v) => mesh.getVertexPosition(v, new Vector3()));
    const middle = points.reduce((sum, p) => sum.add(p), new Vector3()).divideScalar(points.length);
    const open = points.filter((p) => {
      // A little inside the rim, and seen from far off along the camera's line.
      const spot = p.lerp(middle, 0.15).applyMatrix4(mesh.matrixWorld);
      ray.set(spot.clone().addScaledVector(toCamera, 30), toCamera.clone().negate());
      // The drawn triangles: the robot's own `raycast` is what a pointer may hit.
      const hits: Intersection[] = [];
      SkinnedMesh.prototype.raycast.call(mesh, ray, hits);
      const [first] = hits
        .sort((a, b) => a.distance - b.distance)
        .filter((hit) => {
          const drawn = (mesh.material as { visible: boolean }[])[hit.face?.materialIndex ?? 0];
          return drawn?.visible === true;
        });
      return first !== undefined && first.distance > 30 - 0.03;
    });
    expect(points.length).toBeGreaterThan(8);
    return open.length / points.length;
  });
}

describe.each(KINDS)("$kind at scale $scale", ({ kind, scale }) => {
  // M11.30: the ways a workstation turns somebody, from the default view. The one desk that is
  // side on shows one eye whatever the head does.
  it.each(
    (["workshop", "testLab", "archives"] as const).flatMap((work) =>
      [22.5, 45, 67.5, 90].map((turned) => ({ work, turned })),
    ),
  )("shows both eyes at work in $work, turned $turned degrees", ({ work, turned }) => {
    const robot = createRobot(kind);
    for (const seconds of [0, 0.4, 0.8, 1.2]) {
      pose(robot, scale, { work, heading: (turned * Math.PI) / 180, seconds });
      const seen = eyesSeen(robot);
      expect(Math.min(...seen), `at ${seconds} s: ${seen}`).toBeGreaterThan(0.8);
      // Nor is the head bowed: from above, a bowed visor is mostly forehead.
      expect(robot.bone("head").getWorldDirection(new Vector3()).y).toBeGreaterThan(-0.1);
    }
  });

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

  it.each([0, 90, 180, -90])("turns the palm to a viewer who orbited by %i degrees", (offset) => {
    const robot = createRobot(kind);
    const camera = { ...CITY_CAMERA, azimuth: CITY_CAMERA.azimuth + offset };
    const viewer = (camera.azimuth * Math.PI) / 180;
    pose(robot, scale, { asking: true, heading: 1.1, viewer });
    const palm = extent(vertices(robot, ["palm"]), camera);
    const head = extent(vertices(robot, ["head"]), camera);
    expect(palm.left - head.right).toBeGreaterThan(0);
    // The visor faces the viewer too.
    const gaze = robot.bone("head").getWorldDirection(new Vector3());
    expect(gaze.x * Math.sin(viewer) + gaze.z * Math.cos(viewer)).toBeGreaterThan(0.85);
  });

  it.each([0, 1.6, Math.PI, -1.6])("keeps the palm to the viewer while it walks (%f)", (way) => {
    const robot = createRobot(kind);
    for (let i = 0; i < 48; i++) {
      const at = i * 0.05;
      const input = { x: at * Math.sin(way), z: at * Math.cos(way), heading: way };
      pose(robot, scale, { ...input, asking: true });
      if (i === 0) continue;
      const palm = extent(vertices(robot, ["palm"]));
      const head = extent(vertices(robot, ["head"]));
      expect(palm.left - head.right).toBeGreaterThan(0);
      // The legs still go the way it walks, once each boot has been lifted.
      if (i < 24) continue;
      const toes = robot.bone("footLeft").getWorldDirection(new Vector3());
      expect(toes.x * Math.sin(way) + toes.z * Math.cos(way)).toBeGreaterThan(0.8);
    }
  });

  it("keeps the standing foot planted while it backs off", () => {
    const robot = createRobot(kind);
    let before: Vector3[] | undefined;
    let planted = 0;
    for (let i = 0; i < 200; i++) {
      pose(robot, scale, { x: -i * 0.02, heading: Math.PI / 2 });
      const feet = [worldOf(robot.bone("footLeft")), worldOf(robot.bone("footRight"))];
      feet.forEach((foot, side) => {
        const last = before?.[side];
        if (last === undefined || i < 3 || foot.y > 1e-6 || last.y > 1e-6) return;
        expect(Math.abs(foot.x - last.x)).toBeLessThan(0.002);
        planted++;
      });
      before = feet;
    }
    expect(planted).toBeGreaterThan(150);
  });

  it("steps off and comes to rest without a jump of either boot", () => {
    for (const direction of [1, -1]) {
      for (let stop = 20; stop < 130; stop += 9) {
        const robot = createRobot(kind);
        let before: Vector3[] | undefined;
        for (let i = 0; i < stop + 60; i++) {
          const walked = Math.min(Math.max(0, i - 5), stop) * 0.02 * direction;
          pose(robot, scale, { x: walked, heading: Math.PI / 2, seconds: i / 60 });
          const feet = [worldOf(robot.bone("footLeft")), worldOf(robot.bone("footRight"))];
          feet.forEach((foot, side) => {
            const last = before?.[side];
            if (last !== undefined) expect(foot.distanceTo(last)).toBeLessThan(0.12);
          });
          before = feet;
        }
        // At rest the boots are side by side again.
        const [left, right] = before as [Vector3, Vector3];
        expect(Math.abs(left.x - right.x)).toBeLessThan(0.15);
        expect(left.y + right.y).toBeLessThan(1e-6);
      }
    }
  });

  it("turns to the viewer on its own two feet when it stops to ask", () => {
    for (const heading of [Math.PI / 4 + Math.PI, 0, -Math.PI / 2]) {
      const robot = createRobot(kind);
      let before: Vector3[] | undefined;
      for (let i = 0; i < 110; i++) {
        const walked = Math.min(i, 47) * 0.02;
        pose(robot, scale, {
          x: walked * Math.sin(heading),
          z: walked * Math.cos(heading),
          heading,
          asking: true,
          seconds: i / 60,
        });
        const feet = [worldOf(robot.bone("footLeft")), worldOf(robot.bone("footRight"))];
        feet.forEach((foot, side) => {
          const last = before?.[side];
          if (last !== undefined) expect(foot.distanceTo(last)).toBeLessThan(0.16);
        });
        before = feet;
      }
      // In the end the toes point to the viewer too.
      const toes = robot.bone("footLeft").getWorldDirection(new Vector3());
      expect((toes.x + toes.z) * Math.SQRT1_2).toBeGreaterThan(0.9);
    }
  });

  it("sets off another way without sliding the boot it stands on or pulling a leg apart", () => {
    for (const heading of [Math.PI / 4, Math.PI / 2, -Math.PI / 2, (3 * Math.PI) / 4, Math.PI]) {
      const robot = createRobot(kind);
      let before: Vector3[] | undefined;
      let planted = 0;
      for (let i = 0; i < 90; i++) {
        const walked = Math.max(0, i - 5) * 0.02;
        pose(robot, scale, {
          x: walked * Math.sin(heading),
          z: walked * Math.cos(heading),
          heading: i > 5 ? heading : 0,
          seconds: i / 60,
        });
        const feet = [worldOf(robot.bone("footLeft")), worldOf(robot.bone("footRight"))];
        feet.forEach((foot, side) => {
          const last = before?.[side];
          if (last === undefined || foot.y > 1e-6 || last.y > 1e-6) return;
          expect(foot.distanceTo(last), `heading ${heading}, frame ${i}`).toBeLessThan(0.006);
          planted++;
        });
        before = feet;
        for (const side of ["Left", "Right"] as const) {
          const [thigh, shin] = [
            vertices(robot, [`thigh${side}`]),
            vertices(robot, [`shin${side}`]),
          ];
          const gap = new Box3().setFromPoints(thigh).intersectsBox(new Box3().setFromPoints(shin));
          expect(gap, `heading ${heading}, frame ${i}`).toBe(true);
        }
      }
      expect(planted).toBeGreaterThan(30);
    }
  });

  it("rounds a corner on the boot it stands on, sharp or in a curve", () => {
    for (const [corner, curve] of [
      [Math.PI / 2, 1],
      [-Math.PI / 2, 1],
      [Math.PI / 2, 40],
    ] as const) {
      // Anywhere in the stride, the way a street bends does not wait for a step.
      for (let start = 20; start < 60; start += 7) {
        const robot = createRobot(kind);
        const place = { x: 0, z: 0 };
        let before: { at: Vector3; toes: Vector3 }[] | undefined;
        let planted = 0;
        for (let i = 0; i < 140; i++) {
          const heading = corner * Math.min(1, Math.max(0, (i - start) / curve));
          place.x += 0.02 * Math.sin(heading);
          place.z += 0.02 * Math.cos(heading);
          pose(robot, scale, { ...place, heading, seconds: i / 60 });
          const boots = (["footLeft", "footRight"] as const).map((name) => ({
            at: worldOf(robot.bone(name)),
            toes: robot.bone(name).getWorldDirection(new Vector3()).setY(0).normalize(),
          }));
          boots.forEach((boot, side) => {
            const last = before?.[side];
            if (last === undefined) return;
            const where = `corner ${corner} over ${curve} from ${start}, frame ${i}`;
            expect(boot.at.distanceTo(last.at), where).toBeLessThan(0.16);
            if (boot.at.y > 1e-6 || last.at.y > 1e-6) return;
            expect(boot.at.distanceTo(last.at), where).toBeLessThan(0.006);
            expect(boot.toes.angleTo(last.toes), where).toBeLessThan(0.02);
            planted++;
          });
          before = boots;
        }
        expect(planted).toBeGreaterThan(60);
        // The boots point along the new street again.
        const toes = robot.bone("footLeft").getWorldDirection(new Vector3());
        expect(toes.x * Math.sin(corner) + toes.z * Math.cos(corner)).toBeGreaterThan(0.9);
      }
    }
  });

  it("eases into its lane without sliding the boot it stands on", () => {
    const robot = createRobot(kind);
    let before: Vector3[] | undefined;
    let planted = 0;
    for (let i = 0; i < 160; i++) {
      // The street runs along z. The lane offset comes and goes, and the heading does not show it.
      const lane = 0.38 * (0.5 - 0.5 * Math.cos((Math.PI * Math.min(i, 80)) / 40));
      pose(robot, scale, { x: lane, z: i * 0.02, seconds: i / 60 });
      const feet = [worldOf(robot.bone("footLeft")), worldOf(robot.bone("footRight"))];
      feet.forEach((foot, side) => {
        const last = before?.[side];
        if (last === undefined || foot.y > 1e-6 || last.y > 1e-6) return;
        expect(foot.distanceTo(last), `frame ${i}`).toBeLessThan(0.006);
        planted++;
      });
      before = feet;
    }
    expect(planted).toBeGreaterThan(80);
  });

  it("follows a slow orbit with small steps, not by sliding its boots", () => {
    const robot = createRobot(kind);
    let before: { at: Vector3; toes: Vector3 }[] | undefined;
    let lifted = 0;
    const toViewer = (i: number) => DEFAULT_VIEWER + Math.min(i, 300) * 0.006;
    for (let i = 0; i < 340; i++) {
      pose(robot, scale, { asking: true, viewer: toViewer(i), seconds: i / 60 });
      const boots = (["footLeft", "footRight"] as const).map((name) => ({
        at: worldOf(robot.bone(name)),
        toes: robot.bone(name).getWorldDirection(new Vector3()).setY(0).normalize(),
      }));
      boots.forEach((boot, side) => {
        const last = before?.[side];
        // It stands a little aside of the viewer, toes outward, and may lag until the next step.
        const wanted = new Vector3(Math.sin(toViewer(i)), 0, Math.cos(toViewer(i)));
        expect(boot.toes.angleTo(wanted), `frame ${i}`).toBeLessThan(1.15);
        if (last === undefined) return;
        if (boot.at.y > 1e-6 || last.at.y > 1e-6) lifted++;
        else {
          expect(boot.at.distanceTo(last.at), `frame ${i}`).toBeLessThan(0.002);
          expect(boot.toes.angleTo(last.toes), `frame ${i}`).toBeLessThan(0.002);
        }
      });
      before = boots;
    }
    expect(lifted).toBeGreaterThan(20);
  });

  it("turns on the spot one boot at a time", () => {
    for (const viewer of [1.2, 2.4, -2]) {
      const robot = createRobot(kind);
      let lifted = 0;
      for (let i = 0; i < 60; i++) {
        pose(robot, scale, { asking: i > 5, viewer, heading: 0, seconds: i / 60 });
        const air = (["footLeft", "footRight"] as const).filter(
          (name) => worldOf(robot.bone(name)).y > 1e-6,
        );
        expect(air.length, `viewer ${viewer}, frame ${i}`).toBeLessThan(2);
        lifted += air.length;
      }
      expect(lifted).toBeGreaterThan(8);
    }
  });

  it("keeps its boots apart in every turn on the spot", () => {
    const [left, right] = [new Vector3(), new Vector3()];
    for (let viewer = -3; viewer <= 3.2; viewer += 0.25) {
      const robot = createRobot(kind);
      let nearest = Number.POSITIVE_INFINITY;
      for (let i = 0; i < 90; i++) {
        pose(robot, scale, { asking: i > 5, viewer, heading: 0, seconds: i / 60 });
        left.copy(worldOf(robot.bone("footLeft")));
        right.copy(worldOf(robot.bone("footRight")));
        nearest = Math.min(nearest, left.setY(0).distanceTo(right.setY(0)));
      }
      // Side by side they are 0.6 m apart at scale 1.
      expect(nearest, `viewer ${viewer}`).toBeGreaterThan(0.38 * scale);
      // And it ends facing the viewer, boots included. They stay behind in a turn too small to step.
      const rest = createRobot(kind);
      pose(rest, scale, { asking: true, viewer, heading: 0, seconds: 0, still: true });
      for (const name of ["footLeft", "footRight"] as const) {
        const gap = worldOf(robot.bone(name))
          .clone()
          .distanceTo(worldOf(rest.bone(name)));
        expect(gap, `${name}, viewer ${viewer}`).toBeLessThan(0.06 * scale);
      }
    }
  });

  // M11.30: nobody at rest shows only a back. The city asks for this; whoever was stopped facing
  // away turns round until it is three quarters from a face to face view.
  it.each([0, 0.9, Math.PI / 2, Math.PI, -Math.PI / 2, -2.4, 2.6])(
    "does not rest with its back to the viewer (%f)",
    (heading) => {
      for (const viewer of [DEFAULT_VIEWER, DEFAULT_VIEWER + Math.PI, -1.9]) {
        const robot = createRobot(kind);
        pose(robot, scale, { heading, viewer, front: true, still: true });
        const front = robot.bone("ground").getWorldDirection(new Vector3());
        const toViewer = front.x * Math.sin(viewer) + front.z * Math.cos(viewer);
        expect(toViewer, `viewer ${viewer}`).toBeGreaterThan(Math.cos((2 * Math.PI) / 3) - 1e-6);
      }
    },
  );

  it("turns with a viewer who orbits all the way round it, and never jumps", () => {
    const robot = createRobot(kind);
    const step = Math.PI / 360;
    let last: number | undefined;
    for (let i = 0; i <= 720; i++) {
      pose(robot, scale, { heading: 1, viewer: i * step, front: true, seconds: i / 60 });
      const front = robot.bone("ground").getWorldDirection(new Vector3());
      const faces = Math.atan2(front.x, front.z);
      if (last !== undefined) {
        const turned = Math.atan2(Math.sin(faces - last), Math.cos(faces - last));
        expect(Math.abs(turned), `after ${i / 2} degrees`).toBeLessThan(10 * step);
      }
      last = faces;
    }
  });

  it("faces where it goes while it walks, and turns round once it has stopped", () => {
    const robot = createRobot(kind);
    const north = Math.PI;
    const front = () => robot.bone("ground").getWorldDirection(new Vector3());
    for (let i = 0; i < 40; i++) {
      pose(robot, scale, { z: -i * 0.02, heading: north, front: true, seconds: i / 60 });
      if (i > 0) expect(front().z).toBeCloseTo(-1, 6);
    }
    for (let i = 40; i < 100; i++)
      pose(robot, scale, { z: -0.78, heading: north, front: true, seconds: i / 60 });
    // Round the side it was stopped toward: three quarters, to the east.
    expect(front().x).toBeCloseTo(1, 6);
    expect(robot.bone("footLeft").getWorldDirection(new Vector3()).x).toBeGreaterThan(0.8);
  });

  it("stands the way its place says while at rest, and faces where it goes on the way", () => {
    const robot = createRobot(kind);
    const front = () => robot.bone("ground").getWorldDirection(new Vector3());
    const stands = 0.4;
    for (let i = 0; i < 40; i++) {
      pose(robot, scale, { z: -i * 0.02, heading: Math.PI, stands, front: true, seconds: i / 60 });
      if (i > 0) expect(front().z).toBeCloseTo(-1, 6);
    }
    for (let i = 40; i < 100; i++)
      pose(robot, scale, { z: -0.78, heading: Math.PI, stands, front: true, seconds: i / 60 });
    expect(front().x).toBeCloseTo(Math.sin(stands), 6);
    expect(front().z).toBeCloseTo(Math.cos(stands), 6);
  });

  it("wears its project's color on its back too", () => {
    const robot = createRobot(kind);
    pose(robot, scale, {});
    const { geometry } = robot.mesh;
    const group = geometry.groups[ROLES.indexOf("mark")];
    if (group === undefined) throw new Error("No mark");
    const at = new Vector3();
    let rear = Infinity;
    for (let n = group.start; n < group.start + group.count; n++) {
      robot.mesh.getVertexPosition(geometry.index?.getX(n) ?? n, at);
      rear = Math.min(rear, at.applyMatrix4(robot.mesh.matrixWorld).z);
    }
    // Nothing of the body is behind it but its own outline.
    const body = Math.min(...vertices(robot, ["body"]).map(({ z }) => z));
    expect(rear - body).toBeLessThan(0.06 * scale);
  });

  it("can be picked by the side of its backpack", () => {
    const robot = createRobot(kind);
    pose(robot, scale, {});
    const body = vertices(robot, ["body"]);
    const end = Math.min(...body.map(({ z }) => z));
    const pack = body.filter(({ z }) => z < end + 0.1 * scale);
    const middle = new Box3().setFromPoints(pack).getCenter(new Vector3());
    const ray = new Raycaster(middle.setX(5), new Vector3(-1, 0, 0));
    expect(ray.intersectObject(robot.root).length).toBeGreaterThan(0);
  });

  it("can be picked by the front of its visor from the side", () => {
    const robot = createRobot(kind);
    pose(robot, scale, {});
    const head = vertices(robot, ["head"]);
    const end = Math.max(...head.map(({ z }) => z));
    const front = head.filter(({ z }) => z > end - 0.03 * scale);
    const middle = new Box3().setFromPoints(front).getCenter(new Vector3());
    const ray = new Raycaster(middle.setX(5), new Vector3(-1, 0, 0));
    expect(ray.intersectObject(robot.root).length).toBeGreaterThan(0);
  });

  it("can be picked by the outer edge of its ear dials", () => {
    const robot = createRobot(kind);
    pose(robot, scale, {});
    // At the lower half of the dials nothing else on the head is as wide.
    const { y } = worldOf(robot.bone("head"));
    const head = vertices(robot, ["head"]).filter((v) => v.y < y && v.y > y - 0.14 * scale);
    for (const side of [1, -1]) {
      const end = Math.max(...head.map(({ x }) => x * side));
      const edge = head.filter(({ x }) => x * side > end - 0.03 * scale);
      const middle = new Box3().setFromPoints(edge).getCenter(new Vector3());
      const ray = new Raycaster(middle.setZ(5), new Vector3(0, 0, -1));
      expect(ray.intersectObject(robot.root).length, `side ${side}`).toBeGreaterThan(0);
    }
  });

  it("can be picked by the tip of its vane or antenna", () => {
    const robot = createRobot(kind);
    for (const heading of [0, 2]) {
      pose(robot, scale, { heading });
      // The antenna is the highest part of Pip, the vane the rearmost of Courier's helmet.
      const back = new Vector3(-Math.sin(heading), 0, -Math.cos(heading));
      const out = kind === "pip" ? new Vector3(0, 1, 0) : back;
      const head = vertices(robot, ["head"]);
      const end = Math.max(...head.map((v) => v.dot(out)));
      const tip = head.filter((v) => v.dot(out) > end - 0.04 * scale);
      const middle = new Box3().setFromPoints(tip).getCenter(new Vector3());
      const toCity = new Vector3(-1, -1, -1).normalize();
      const ray = new Raycaster(middle.addScaledVector(toCity, -5), toCity);
      expect(ray.intersectObject(robot.root).length).toBeGreaterThan(0);
    }
  });

  it("can be picked by what it holds, and not once that is put away", () => {
    for (const [work, prop] of [
      ["workshop", "hammer"],
      ["testLab", "beaker"],
      ["archives", "book"],
    ] as const) {
      const robot = createRobot(kind);
      pose(robot, scale, { work });
      const held = robot.bone(prop).children.find((o) => (o as Mesh).isMesh === true) as Mesh;
      const middle = new Vector3();
      const box = new Box3().setFromObject(held);
      box.getCenter(middle);
      // Every drawn vertex is inside what the pointer hits.
      for (const point of vertices(robot, [prop])) {
        expect(box.clone().expandByScalar(0.001).containsPoint(point), prop).toBe(true);
      }
      const ray = new Raycaster(middle.clone().setY(9), new Vector3(0, -1, 0));
      expect(ray.intersectObject(held).length).toBeGreaterThan(0);
      pose(robot, scale, { asking: true });
      expect(ray.intersectObject(held)).toHaveLength(0);
    }
  });

  it("can be picked by a boot in full stride, and not where the boot no longer is", () => {
    const robot = createRobot(kind);
    const heading = -Math.PI / 4;
    let widest = 0;
    for (let i = 0; i < 80; i++) {
      const at = i * 0.02;
      pose(robot, scale, { x: at * Math.sin(heading), z: at * Math.cos(heading), heading });
      const feet = [robot.bone("footLeft"), robot.bone("footRight")].map(worldOf) as [
        Vector3,
        Vector3,
      ];
      const apartBy = feet[0].distanceTo(feet[1]);
      if (apartBy < 1.05 * scale || apartBy < widest) continue;
      widest = apartBy;
      const ray = new Raycaster();
      const from = new Vector3(
        1,
        Math.tan((CITY_CAMERA.elevation * Math.PI) / 180) * Math.SQRT2,
        1,
      );
      const hits = (p: Vector3) => {
        ray.set(p.clone().addScaledVector(from, 10), from.clone().negate().normalize());
        return ray.intersectObject(robot.root, true).length;
      };
      for (const name of ["footLeft", "footRight"] as const) {
        const points = vertices(robot, [name]);
        const middle = points.reduce((sum, p) => sum.add(p), new Vector3());
        expect(hits(middle.divideScalar(points.length))).toBeGreaterThan(0);
      }
      // The ground between the boots.
      expect(hits(feet[0].clone().add(feet[1]).divideScalar(2).setY(0.02))).toBe(0);
    }
    expect(widest).toBeGreaterThan(0);
  });

  it("can be picked by its arms and gloves, standing, walking and at work", () => {
    const robot = createRobot(kind);
    const ray = new Raycaster();
    const from = new Vector3(1, Math.tan((CITY_CAMERA.elevation * Math.PI) / 180) * Math.SQRT2, 1);
    const poses: Partial<RobotInput>[] = [
      {},
      { x: 0.2 },
      { x: 0.2, work: "workshop" },
      { x: 0.2, carrying: true },
    ];
    for (const over of poses) {
      pose(robot, scale, { heading: Math.PI / 4, ...over });
      for (const name of ["upperArm", "forearm", "hand"] as const) {
        for (const side of ["Left", "Right"] as const) {
          const points = vertices(robot, [`${name}${side}`]);
          const middle = points
            .reduce((sum, p) => sum.add(p), new Vector3())
            .divideScalar(points.length);
          ray.set(middle.addScaledVector(from, 10), from.clone().negate().normalize());
          expect(ray.intersectObject(robot.root, true).length, `${name}${side}`).toBeGreaterThan(0);
        }
      }
    }
  });

  it("can be picked by its raised palm, and only while it is raised", () => {
    const robot = createRobot(kind);
    const from = new Vector3(1, Math.tan((CITY_CAMERA.elevation * Math.PI) / 180) * Math.SQRT2, 1);
    pose(robot, scale, { asking: true });
    const points = vertices(robot, ["palm"]);
    const middle = points.reduce((sum, p) => sum.add(p), new Vector3()).divideScalar(points.length);
    const ray = new Raycaster(
      middle.clone().addScaledVector(from, 10),
      from.clone().negate().normalize(),
    );
    expect(ray.intersectObject(robot.root, true).length).toBeGreaterThan(0);
    pose(robot, scale);
    expect(ray.intersectObject(robot.root, true)).toHaveLength(0);
  });

  it("holds a result between its gloves, standing and walking", () => {
    const robot = createRobot(kind);
    const cube = new Mesh(crewGeometries().cube);
    for (const x of [0, 0, 0.2, 0.4, 0.6]) {
      pose(robot, scale, { x, heading: Math.PI / 2, carrying: true });
      robot.follow("grip", cube);
      cube.updateMatrix();
      const inCube = (name: BoneName) =>
        robot.root
          .worldToLocal(worldOf(robot.bone(name)))
          .applyMatrix4(cube.matrix.clone().invert());
      const half = (crewGeometries().cube as BoxGeometry).parameters.width / 2;
      for (const [name, side] of [
        ["handLeft", 1],
        ["handRight", -1],
      ] as const) {
        const hand = inCube(name);
        // The middle of the glove is half a glove from the side of the cube, level with it.
        expect(hand.x * side - half).toBeGreaterThan(0.02);
        expect(hand.x * side - half).toBeLessThan(0.055);
        expect(Math.abs(hand.y)).toBeLessThan(half);
        expect(Math.abs(hand.z)).toBeLessThan(half);
      }
    }
  });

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
      expect(drawn.length).toBeLessThanOrEqual(6);
    }
  });

  it("wears its project's color as suit, strap and clasp, whoever it is and whatever happens", () => {
    const project = projectColor("kite-fen");
    expect(projectColor("kite-fen")).toBe(project);
    expect(projectColor("lantern-shoal")).not.toBe(project);
    const roles = [ROLES.indexOf("suit"), ROLES.indexOf("mark")];
    for (const at of roles) {
      const calm = robotMaterials({ suit: project })[at] as MeshStandardMaterial;
      expect(`#${calm.color.getHexString()}`).toBe(project);
      expect(robotMaterials({ suit: project, trouble: true })[at]).toBe(calm);
      expect(robotMaterials({ suit: projectColor("lantern-shoal") })[at]).not.toBe(calm);
    }
    for (const kind of ["courier", "pip"] as const) {
      const { geometry } = createRobot(kind).mesh;
      for (const at of roles) expect(geometry.groups[at]?.count).toBeGreaterThan(0);
    }
  });

  it("keeps the visor dark in a copy that Crew view fades", () => {
    const shell = robotMaterials({ suit: "#6f7de0" })[ROLES.indexOf("shell")];
    if (shell === undefined) throw new Error("No shell material");
    const copy = shell.clone();
    expect(copy.customProgramCacheKey()).toBe(shell.customProgramCacheKey());
    expect(copy.onBeforeCompile).toBe(shell.onBeforeCompile);
    expect(copy.clone().onBeforeCompile).toBe(shell.onBeforeCompile);
  });

  it("drops the outline and the trouble hull from a copy that Crew view fades", () => {
    const look = robotMaterials({ suit: "#6f7de0", trouble: true });
    for (const role of ROLES) {
      const material = look[ROLES.indexOf(role)];
      if (material === undefined) throw new Error(`No ${role} material`);
      expect(material.visible, role).toBe(true);
      expect(material.clone().visible, role).toBe(role !== "outline" && role !== "warning");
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

  it("keeps the small badges of a teammate beside its helmet, not over it", () => {
    const robot = createRobot("courier");
    const emote = new Sprite();
    placeEmote(emote, 1);
    for (const y of [EMOTE_Y, BADGE_BELOW_EMOTE_Y]) {
      const badge = new Sprite();
      badge.scale.set(LABEL_SIZE[0], LABEL_SIZE[1], 1);
      badge.center.set(0.5 + BADGE_ASIDE / LABEL_SIZE[0], 0.5);
      badge.position.y = y;
      const box = spriteBox(badge);
      for (const heading of TURNS) {
        pose(robot, 1, { heading });
        expect(apart(box, extent(vertices(robot, ["head"]))), `heading ${heading}`).toBe(true);
      }
      if (y !== EMOTE_Y) expect(apart(box, spriteBox(emote))).toBe(true);
    }
  });

  it.each(KINDS)("lays the shadow of a $kind at scale $scale on the plaza too", (shown) => {
    const robot = createRobot(shown.kind);
    pose(robot, shown.scale);
    const shadow = vertices(robot, ["ground"]);
    expect(shadow.length).toBeGreaterThan(0);
    for (const { y } of shadow) {
      expect(y).toBeGreaterThan(PLAZA_HEIGHT + 0.005);
      expect(y).toBeLessThan(PLAZA_HEIGHT + 0.02);
    }
  });

  it("keeps the +N crew pill off its robot and the helpers that still show, from every side", () => {
    const { slots, graph, areas } = CITY_LAYOUT;
    const lines = areas.flatMap(({ queue }) =>
      queue.flatMap(({ x, z, step }) => [0, 1, 2, 3].map((n) => ({ x: x + n * step, z }))),
    );
    const bones = ["head", "body", "shinLeft", "shinRight", "footLeft", "footRight"] as const;
    const helper = createRobot("pip");
    /** The picture from `viewer`, with what is drawn turned instead of the camera. */
    const seen = (place: { x: number; z: number }, viewer: number) => {
      const turn = DEFAULT_VIEWER - viewer;
      return {
        x: place.x * Math.cos(turn) + place.z * Math.sin(turn),
        z: -place.x * Math.sin(turn) + place.z * Math.cos(turn),
      };
    };
    for (const generation of [0, 1, 2, 3]) {
      const { kind, scale } = generation === 0 ? KINDS[0] : KINDS[1];
      const parent = createRobot(kind);
      const reach = reachOf(generation);
      for (const at of [...slots, ...graph.nodes, ...lines]) {
        const places = new CrewFormation()
          .at(at, reach, CREW_INDIVIDUAL_LIMIT)
          .map((spot) => ({ ...spot, ...groundSpot(spot, reach, 1) }));
        for (let turn = 0; turn < 8; turn++) {
          const viewer = DEFAULT_VIEWER + (turn * Math.PI) / 4;
          const pill = new Sprite();
          placeMarker(pill, scale, viewer, places);
          const flat = seen(pill.position, viewer);
          pill.position.set(flat.x, pill.position.y, flat.z);
          const box = spriteBox(pill);
          const where = `generation ${generation} at ${at.x}, ${at.z} from ${turn}`;
          pose(parent, scale, { heading: turn });
          expect(apart(box, extent(vertices(parent, bones))), where).toBe(true);
          for (const place of places) {
            pose(helper, HELPER_SCALE, { ...seen(place, viewer), heading: turn });
            expect(apart(box, extent(vertices(helper, bones))), where).toBe(true);
          }
        }
      }
    }
    // Every place from eight sides, one by one: 30 s was not always enough on a busy runner.
  }, 120_000);

  it.each(KINDS)("keeps the crew pills of a $kind at scale $scale off its signals", (shown) => {
    const { kind, scale } = shown;
    const robot = createRobot(kind);
    const emote = new Sprite();
    placeEmote(emote, scale);
    expect(emote.scale.x).toBe(EMOTE_SIZE);
    const label = projectToScreen(new Vector3(0, LABEL_HEIGHT * scale, 0), ZOOM, VIEW, CITY_CAMERA);
    for (const side of ["left", "right"] as const) {
      const pill = new Sprite();
      placePill(pill, side, scale, (CITY_CAMERA.azimuth * Math.PI) / 180);
      // Its own place, not the robot's: a bubble and the selection ring go there.
      expect(Math.hypot(pill.position.x, pill.position.z)).toBeGreaterThan(1);
      expect(pill.center.x).toBe(0.5);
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
