import { Object3D, Vector3 } from "three";
import { expect, it, vi } from "vitest";
import { userEvent } from "vitest/browser";
import { projectColor } from "../../agents/identity.ts";
import { ROLES } from "../../agents/robot/geometry.ts";
import { suitColor } from "../../agents/robot/materials.ts";
import { materialsOf, raisesPalm, robotIn } from "../../agents/robot/testRobot.ts";
import { agentAnchorId } from "../../movement/anchorId.ts";
import { RETURN_MS } from "./lifecycle.ts";
import {
  agent,
  FRAME_WAIT,
  isShown,
  LEAD,
  mount,
  partsOf,
  sub,
  T,
  WORKING_MS,
} from "./testScene.tsx";

// M11.15: a helper drawn by the crew layer walks the way it goes, answers to a click on its
// raised palm and wears its project's color.

const KID = sub("kid", "lead");

it("keeps the standing foot planted while it follows its parent", async () => {
  const scene = await mount([LEAD, KID], { anchor: [0, 0, 0] });
  try {
    await scene.frames(3);
    scene.clock.now = WORKING_MS;
    await scene.frames(5);
    const bot = scene.bot("kid");
    if (bot === undefined) throw new Error("No helper");
    const { skeleton } = robotIn(bot);
    const feet = ["footLeft", "footRight"].map((name) => {
      const bone = skeleton.getBoneByName(name);
      if (bone === undefined) throw new Error(`No ${name}`);
      return bone;
    });
    const { advance } = scene.root();
    const at = () => feet.map((foot) => foot.getWorldPosition(new Vector3()));
    let before = at();
    let planted = 0;
    for (let i = 1; i <= 120; i++) {
      // The parent walks along the street; its helper stands at its side.
      scene.anchors.setAnchor(agentAnchorId("lead"), [0, 0, i * 0.03]);
      scene.clock.now += 16;
      advance(scene.clock.now / 1000);
      const now = at();
      now.forEach((foot, side) => {
        const last = before[side] as Vector3;
        if (i < 5 || foot.y > 1e-6 || last.y > 1e-6) return;
        expect(Math.hypot(foot.x - last.x, foot.z - last.z)).toBeLessThan(0.006);
        planted++;
      });
      before = now;
    }
    expect(planted).toBeGreaterThan(60);
  } finally {
    await scene.unmount();
  }
}, 30_000);

it("is selected by a click on its raised palm, and wears its project's color", async () => {
  const scene = await mount([LEAD, KID], {
    anchor: [0, 0, 0],
    interaction: true,
    size: [900, 700],
    needsYou: ["kid"],
  });
  try {
    await scene.frames(3);
    scene.clock.now = WORKING_MS;
    await scene.frames(5);
    const bot = scene.bot("kid");
    if (bot === undefined) throw new Error("No helper");
    const mark = materialsOf(bot)[ROLES.indexOf("mark")] as unknown as {
      color: { getHexString(): string };
    };
    const { projectId } = scene.store.getState();
    expect(`#${mark.color.getHexString()}`).toBe(suitColor(projectColor(projectId ?? "")));

    const palm = robotIn(bot).skeleton.getBoneByName("palm");
    if (palm === undefined) throw new Error("No palm");
    const { camera, gl } = scene.root();
    const p = palm.localToWorld(new Vector3(0, -0.03, 0.02)).project(camera);
    const box = gl.domElement.getBoundingClientRect();
    await userEvent.click(gl.domElement, {
      position: { x: ((p.x + 1) / 2) * box.width, y: ((1 - p.y) / 2) * box.height },
    });
    await vi.waitFor(() => expect(scene.selection.getSnapshot()).toBe("kid"), FRAME_WAIT);
  } finally {
    await scene.unmount();
  }
}, 30_000);

it("shows no result cube while the hands ask for you", async () => {
  const scene = await mount([LEAD, KID], { anchor: [0, 0, 0] });
  try {
    await scene.frames(3);
    scene.clock.now = WORKING_MS;
    await scene.frames(3);
    const done = sub("kid", "lead", { finishedAt: T });
    scene.set([LEAD, done]);
    await scene.frames(3);
    scene.clock.now += RETURN_MS / 2;
    await scene.frames(3);
    const { cube } = partsOf(scene.bot("kid") ?? new Object3D());
    expect(cube.visible).toBe(true);
    scene.set([LEAD, done], ["kid"]);
    await scene.frames(3);
    expect(raisesPalm(scene.bot("kid") ?? new Object3D())).toBe(true);
    expect(cube.visible).toBe(false);
  } finally {
    await scene.unmount();
  }
}, 30_000);

it("anchors a helper behind the deeper pill where that pill is, also after an orbit", async () => {
  const scene = await mount(
    [LEAD, KID, sub("two", "kid"), sub("three", "two"), sub("four", "three")],
    { anchor: [0, 0, 0] },
  );
  try {
    await scene.frames(3);
    scene.clock.now = WORKING_MS;
    await scene.frames(5);
    const deepest = scene.find((o) => Array.isArray(o.userData.crewAgentIds))[0];
    if (deepest === undefined) throw new Error("No deeper pill");
    const id = (deepest.userData.crewAgentIds as string[])[0] as string;
    const { camera } = scene.root();
    for (const from of [
      [0, 3, 6],
      [6, 3, 0],
    ] as const) {
      camera.position.set(from[0], from[1], from[2]);
      camera.lookAt(0, 0, 0);
      await scene.frames(3);
      const pill = scene.at(deepest);
      const anchor = scene.anchors.getAnchor(agentAnchorId(id));
      expect(anchor?.[0]).toBeCloseTo(pill.x, 5);
      expect(anchor?.[2]).toBeCloseTo(pill.z, 5);
      // On the viewer's right of the robot that carries it.
      const right = pill.clone().project(camera).x;
      const parent = scene.at(deepest.parent as Object3D).project(camera).x;
      expect(right).toBeGreaterThan(parent);
    }
  } finally {
    await scene.unmount();
  }
}, 30_000);

it("keeps the +N crew pill under the feet after an orbit", async () => {
  const kids = ["a", "b", "c", "d"].map((id) => sub(id, "lead"));
  const scene = await mount([LEAD, ...kids], { anchor: [0, 0, 0] });
  try {
    await scene.frames(3);
    scene.clock.now = WORKING_MS;
    await scene.frames(5);
    const pill = scene.find((o) => o.userData.crewControl === true)[0];
    if (pill === undefined) throw new Error("No crew pill");
    const { camera } = scene.root();
    for (const angle of [0, 1, 2, 3, 4, 5]) {
      camera.position.set(Math.sin(angle) * 6, 3, Math.cos(angle) * 6);
      camera.lookAt(0, 0, 0);
      await scene.frames(3);
      expect(pill.visible).toBe(true);
      const { x, z } = scene.at(pill);
      const anchor = scene.anchors.getAnchor(agentAnchorId("d"));
      expect(anchor?.[0]).toBeCloseTo(x, 5);
      expect(anchor?.[2]).toBeCloseTo(z, 5);
      const { x: across, y: up } = scene.at(pill).project(camera);
      expect(across).toBeCloseTo(0, 3);
      expect(up).toBeLessThan(-0.1);
    }
  } finally {
    await scene.unmount();
  }
}, 30_000);

it("opens one crew with a click where the pills of two overlap", async () => {
  const crew = (lead: string) => ["1", "2", "3", "4"].map((n) => sub(`${lead}${n}`, lead));
  const scene = await mount([LEAD, agent("other"), ...crew("lead"), ...crew("other")], {
    anchor: [0, 0, 0],
    size: [600, 450],
  });
  try {
    scene.anchors.setAnchor(agentAnchorId("other"), [0, 0, 0]);
    await scene.frames(3);
    scene.clock.now = WORKING_MS;
    await scene.frames(5);
    const pill = scene.find((o) => o.userData.crewControl === true && isShown(o))[0];
    if (pill === undefined) throw new Error("No crew pill");
    const { camera, gl } = scene.root();
    const at = scene.at(pill).project(camera);
    const { width, height } = gl.domElement.getBoundingClientRect();
    expect([scene.shown("lead4"), scene.shown("other4")]).toEqual([false, false]);
    await userEvent.click(gl.domElement, {
      position: { x: ((at.x + 1) * width) / 2, y: ((1 - at.y) * height) / 2 },
    });
    await scene.frames(3);
    expect([scene.shown("lead4"), scene.shown("other4")].filter(Boolean)).toHaveLength(1);
  } finally {
    await scene.unmount();
  }
}, 30_000);

it.each([
  { way: "beside it", turn: Math.PI / 2 },
  { way: "after it", turn: 0 },
  { way: "away from it", turn: Math.PI },
])(
  "holds its result out to a parent that walks $way",
  async ({ turn }) => {
    const scene = await mount([LEAD, KID], { anchor: [0, 0, 0] });
    try {
      await scene.frames(3);
      scene.clock.now = WORKING_MS;
      await scene.frames(3);
      const bot = scene.bot("kid");
      if (bot === undefined) throw new Error("No helper");
      scene.set([LEAD, sub("kid", "lead", { finishedAt: T })]);
      await scene.frames(3);
      const { advance } = scene.root();
      // Home, and then along with its parent.
      scene.clock.now += RETURN_MS + 100;
      advance(scene.clock.now / 1000);
      const door = scene.at(bot);
      const toward = Math.atan2(door.x, door.z) + turn;
      const { cube } = partsOf(bot);
      for (let i = 1; i <= 20; i++) {
        const parent = { x: Math.sin(toward) * i * 0.03, z: Math.cos(toward) * i * 0.03 };
        scene.anchors.setAnchor(agentAnchorId("lead"), [parent.x, 0, parent.z]);
        scene.clock.now += 16;
        advance(scene.clock.now / 1000);
        if (i < 3) continue;
        const feet = scene.at(bot);
        const held = scene.at(cube);
        const gap = (from: Vector3) => Math.hypot(from.x - parent.x, from.z - parent.z);
        expect(gap(held), `frame ${i}`).toBeLessThan(gap(feet) - 0.3);
      }
    } finally {
      await scene.unmount();
    }
  },
  30_000,
);
