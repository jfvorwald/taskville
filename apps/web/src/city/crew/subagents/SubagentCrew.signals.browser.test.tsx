import { Vector3 } from "three";
import { expect, it, vi } from "vitest";
import { userEvent } from "vitest/browser";
import { projectColor } from "../../agents/identity.ts";
import { ROLES } from "../../agents/robot/geometry.ts";
import { suitColor } from "../../agents/robot/materials.ts";
import { materialsOf, robotIn } from "../../agents/robot/testRobot.ts";
import { agentAnchorId } from "../../movement/anchorId.ts";
import { FRAME_WAIT, LEAD, mount, sub, WORKING_MS } from "./testScene.tsx";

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
