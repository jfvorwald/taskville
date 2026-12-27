import { Vector3 } from "three";
import { expect, it } from "vitest";
import { agentAnchorId } from "../../movement/anchorId.ts";
import { WALK_OUT_MS } from "./lifecycle.ts";
import { agent, flatDistance, LEAD, mount, type Scene, sub, T, WORKING_MS } from "./testScene.tsx";

// M11.16: a helper with an open request stops where it is drawn, on its own walk or behind a
// walking parent, and goes on from there once it is answered. Before it walks back it turns.

const KID = sub("kid", "lead");
const DONE = sub("kid", "lead", { finishedAt: T });
const STEP_MS = 50;

const helper = (scene: Scene) => {
  const bot = scene.bot("kid");
  if (bot === undefined) throw new Error("No helper");
  return bot;
};
const at = (scene: Scene) => {
  const p = scene.at(helper(scene));
  return { x: p.x, z: p.z, turn: helper(scene).rotation.y };
};
/** Draws `ms` more of the city in small steps, moving the parent as it goes. */
function play(scene: Scene, ms: number, parent?: (t: number) => [number, number, number]) {
  const { advance } = scene.root();
  for (let t = STEP_MS; t <= ms; t += STEP_MS) {
    if (parent !== undefined) scene.anchors.setAnchor(agentAnchorId("lead"), parent(t));
    scene.clock.now += STEP_MS;
    advance(scene.clock.now / 1000);
  }
}
async function started(needsYou: readonly string[] = []) {
  const scene = await mount([LEAD, KID], { anchor: [0, 0, 0], needsYou });
  scene.root().setFrameloop("never");
  play(scene, STEP_MS * 2);
  return scene;
}

it("stops on its walk out while it asks, and finishes the walk afterwards", async () => {
  const scene = await started();
  try {
    play(scene, WALK_OUT_MS / 2);
    const there = at(scene);
    const radius = () => flatDistance(scene.at(helper(scene)), { x: 0, z: 0 });
    const reached = radius();
    scene.set([LEAD, KID], ["kid"]);
    await new Promise((r) => setTimeout(r, 50));
    play(scene, 10_000);
    expect(flatDistance(scene.at(helper(scene)), there)).toBeLessThan(0.1);
    scene.set([LEAD, KID]);
    await new Promise((r) => setTimeout(r, 50));
    play(scene, 4_000);
    // The rest of the way out to its spot.
    expect(radius()).toBeGreaterThan(reached + 0.15);
  } finally {
    await scene.unmount();
  }
}, 30_000);

it("stays where it asked while its parent walks on, then follows from there", async () => {
  const scene = await started();
  try {
    scene.clock.now = WORKING_MS;
    play(scene, 500);
    const there = at(scene);
    scene.set([LEAD, KID], ["kid"]);
    await new Promise((r) => setTimeout(r, 50));
    play(scene, 4_000, (t) => [0, 0, t * 0.0015]);
    expect(flatDistance(scene.at(helper(scene)), there)).toBeLessThan(0.01);
    expect(scene.anchors.getAnchor(agentAnchorId("kid"))?.[2]).toBeCloseTo(there.z, 2);

    scene.set([LEAD, KID]);
    await new Promise((r) => setTimeout(r, 50));
    let previous = there;
    let worst = 0;
    for (let i = 0; i < 120; i++) {
      play(scene, STEP_MS);
      const now = at(scene);
      worst = Math.max(worst, flatDistance(scene.at(helper(scene)), previous));
      previous = now;
    }
    // Walked, never jumped.
    expect(worst).toBeLessThan(0.25);
    const beside = flatDistance(scene.at(helper(scene)), { x: 0, z: 6 });
    expect(beside).toBeGreaterThan(0.9);
    expect(beside).toBeLessThan(2.2);
  } finally {
    await scene.unmount();
  }
}, 30_000);

it("turns on the spot before it walks back", async () => {
  const scene = await started();
  try {
    scene.clock.now = WORKING_MS;
    play(scene, 500);
    const there = at(scene);
    scene.set([LEAD, DONE]);
    await new Promise((r) => setTimeout(r, 50));
    play(scene, 200);
    const turned = at(scene);
    expect(flatDistance(scene.at(helper(scene)), there)).toBeLessThan(0.01);
    expect(
      Math.abs(Math.atan2(Math.sin(turned.turn - there.turn), Math.cos(turned.turn - there.turn))),
    ).toBeGreaterThan(1.6);
    play(scene, 2_300);
    expect(flatDistance(scene.at(helper(scene)), there)).toBeGreaterThan(0.4);
  } finally {
    await scene.unmount();
  }
}, 30_000);

it("stands at its spot when the city opens on its open request", async () => {
  const scene = await started(["kid"]);
  try {
    const there = at(scene);
    play(scene, WALK_OUT_MS);
    expect(flatDistance(scene.at(helper(scene)), there)).toBeLessThan(0.01);
    expect(flatDistance(scene.at(helper(scene)), { x: 0, z: 0 })).toBeGreaterThan(1);
  } finally {
    await scene.unmount();
  }
}, 30_000);

it("keeps an unrelated parent's state out of it", async () => {
  const scene = await mount([agent("lead", { kind: "lead" }), KID], {
    anchor: [0, 0, 0],
    needsYou: ["lead"],
  });
  try {
    scene.root().setFrameloop("never");
    play(scene, STEP_MS * 2);
    const door = at(scene);
    play(scene, WALK_OUT_MS);
    expect(flatDistance(scene.at(helper(scene)), door)).toBeGreaterThan(0.3);
  } finally {
    await scene.unmount();
  }
}, 30_000);

const FOUR = ["k1", "k2", "k3", "k4"].map((id) => sub(id, "lead"));
/** A click on the "+N crew" pill: every helper comes out for a few seconds. */
function fanOut(scene: Scene) {
  const [pill] = scene.find((o) => o.userData.crewControl === true);
  const onClick = (
    pill as unknown as { __r3f?: { props?: { onClick?: (e: unknown) => void } } } | undefined
  )?.__r3f?.props?.onClick;
  if (onClick === undefined) throw new Error("No crew pill");
  onClick({ stopPropagation() {} });
}

// Its request keeps it out of the pill. Answered, it goes behind the pill again, having been
// left behind by its parent: far enough to leave a way to follow, or by less than that.
it.each([
  ["follows from where it stood after being answered behind the crew pill", 0.003],
  ["keeps its place behind the pill when its parent barely moved", 0.00015],
])(
  "%s",
  async (_, speed) => {
    const scene = await mount([LEAD, ...FOUR], { anchor: [0, 0, 0] });
    try {
      scene.root().setFrameloop("never");
      play(scene, STEP_MS * 2);
      scene.clock.now = WORKING_MS;
      play(scene, 200);
      fanOut(scene);
      play(scene, 1_000);
      const bot = () => {
        const found = scene.bot("k4");
        if (found === undefined) throw new Error("No fourth helper");
        return found;
      };
      expect(scene.shown("k4")).toBe(true);
      const there = scene.at(bot()).clone();
      scene.set([LEAD, ...FOUR], ["k4"]);
      await new Promise((r) => setTimeout(r, 50));
      play(scene, 2_000, (t) => [0, 0, t * speed]);
      play(scene, 3_000);
      expect(scene.shown("k4")).toBe(true);

      scene.set([LEAD, ...FOUR]);
      await new Promise((r) => setTimeout(r, 50));
      play(scene, 1_000);
      expect(scene.shown("k4")).toBe(false);
      fanOut(scene);
      play(scene, STEP_MS);
      expect(scene.shown("k4")).toBe(true);
      expect(flatDistance(scene.at(bot()), there)).toBeLessThan(0.1);
      play(scene, 3_500);
      // Its place beside the parent, where it has gone to.
      const place = { x: there.x, z: there.z + 2_000 * speed };
      expect(flatDistance(scene.at(bot()), place)).toBeLessThan(2.5);
    } finally {
      await scene.unmount();
    }
  },
  30_000,
);

it("hands over at the door however far it had to catch up, and only then fades", async () => {
  const scene = await started();
  try {
    scene.clock.now = WORKING_MS;
    play(scene, 500);
    scene.set([LEAD, KID], ["kid"]);
    await new Promise((r) => setTimeout(r, 50));
    // The parent walks 14 m on while the helper waits for its answer.
    play(scene, 6_000, (t) => [0, 0, t * 0.0024]);
    scene.set([LEAD, DONE]);
    await new Promise((r) => setTimeout(r, 50));
    // The last known door holds once the parent has left the city.
    scene.anchors.removeAnchor(agentAnchorId("lead"));
    const door = { x: 0, z: 14.4 };
    let last = Number.POSITIVE_INFINITY;
    let ms = 0;
    while (ms < 20_000 && scene.shown("kid")) {
      last = flatDistance(scene.at(helper(scene)), door);
      play(scene, STEP_MS);
      ms += STEP_MS;
    }
    expect(scene.shown("kid")).toBe(false);
    expect(last).toBeLessThan(1.5);
  } finally {
    await scene.unmount();
  }
}, 30_000);

// M11.30: whoever rests is turned to the viewer. One that goes home is not at rest.
it("faces its parent from its turn home until it has handed over, seen from behind too", async () => {
  const scene = await started();
  try {
    scene.clock.now = WORKING_MS;
    play(scene, 500);
    const from = scene.at(helper(scene)).setY(0).normalize();
    const { camera } = scene.root();
    camera.position.copy(from).multiplyScalar(10).setY(6);
    camera.lookAt(0, 0, 0);
    camera.updateMatrixWorld();
    scene.set([LEAD, DONE]);
    await new Promise((r) => setTimeout(r, 50));
    play(scene, STEP_MS);
    let looks = 0;
    for (let ms = 0; ms < 20_000 && scene.shown("kid"); ms += STEP_MS) {
      const way = helper(scene).getObjectByName("ground")?.getWorldDirection(new Vector3());
      const home = scene.at(helper(scene)).setY(0).normalize().negate();
      expect(way?.dot(home), `after ${ms} ms`).toBeGreaterThan(0.7);
      looks++;
      play(scene, STEP_MS);
    }
    expect(looks).toBeGreaterThan(10);
  } finally {
    await scene.unmount();
  }
}, 30_000);
