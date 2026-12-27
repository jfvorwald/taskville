import { describe, expect, it } from "vitest";
import { drawnHelpers, restingSessions } from "./bodies.ts";
import { agent, LEAD, mount, type Scene, sub, WORKING_MS } from "./testScene.tsx";

// M11.29: the one helper that would cover its parent's raised hand or head walks aside while the
// parent asks, and back afterwards.

// Dispatch's first desk: the first helper of one standing there covers its head.
const DESK: [number, number, number] = [-7.1, 0, -10.9];
const AGENTS = [LEAD, sub("s1", "lead"), agent("other")];
// The crew walks at 3 m/s.
const STRIDE = 3;

interface Point {
  readonly x: number;
  readonly z: number;
}

const gap = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.z - b.z);

async function family(reducedMotion = false) {
  const scene = await mount(AGENTS, { anchor: DESK, reducedMotion });
  restingSessions(scene.anchors).add("lead");
  scene.clock.now = WORKING_MS;
  await scene.frames(3);
  const where = (): Point => {
    const at = drawnHelpers(scene.anchors).get("s1");
    if (!at) throw new Error("The helper is not drawn");
    return { x: at.x, z: at.z };
  };
  /** Runs the clock on frame by frame and says where the helper was on each. */
  const run = async (ms: number, frames: readonly number[] = [50]) => {
    const seen: Point[] = [where()];
    for (let at = 0, i = 0; at < ms; i++) {
      const step = frames[i % frames.length] as number;
      at += step;
      scene.clock.now += step;
      await scene.frames(2);
      seen.push(where());
    }
    return seen;
  };
  const ask = (open: boolean) => scene.set(AGENTS, open ? ["lead"] : []);
  return { scene, where, run, ask };
}

/** The longest way between two frames of `seen`. */
const longest = (seen: readonly Point[]) =>
  Math.max(...seen.slice(1).map((at, i) => gap(at, seen[i] as Point)));

async function done({ scene }: { scene: Scene }) {
  await scene.unmount();
}

describe("a helper in the way of its parent's request", () => {
  it("walks aside when the parent asks, and back once answered", { timeout: 60_000 }, async () => {
    const crew = await family();
    const planned = crew.where();
    crew.ask(true);
    const out = await crew.run(1500);
    const aside = crew.where();
    expect(gap(aside, planned)).toBeGreaterThan(0.5);
    expect(longest(out)).toBeLessThan(STRIDE * 0.05 + 1e-6);
    crew.ask(false);
    const back = await crew.run(2500);
    expect(longest(back)).toBeLessThan(STRIDE * 0.05 + 1e-6);
    expect(gap(crew.where(), planned)).toBeLessThan(1e-3);
    await done(crew);
  });

  it("stays where it is for a parent still on its way", { timeout: 60_000 }, async () => {
    const crew = await family();
    const planned = crew.where();
    restingSessions(crew.scene.anchors).delete("lead");
    crew.ask(true);
    await crew.run(1000);
    expect(gap(crew.where(), planned)).toBeLessThan(1e-3);
    await done(crew);
  });

  it("turns back from where it is when answered on the way", { timeout: 60_000 }, async () => {
    const crew = await family();
    const planned = crew.where();
    crew.ask(true);
    while (gap(crew.where(), planned) < 0.2) await crew.run(50);
    const answeredAt = gap(crew.where(), planned);
    expect(answeredAt).toBeLessThan(0.6);
    crew.ask(false);
    const back = (await crew.run(2500)).map((at) => gap(at, planned));
    // Never farther out than a last stride, and once it has begun to return, only nearer.
    expect(Math.max(...back)).toBeLessThan(answeredAt + 0.2);
    const turned = back.indexOf(Math.max(...back));
    for (const [i, out] of back.slice(turned + 1).entries()) {
      expect(out).toBeLessThanOrEqual((back[turned + i] as number) + 1e-6);
    }
    expect(back.at(-1)).toBeLessThan(1e-3);
    await done(crew);
  });

  it("does not go back and forth when a second request follows at once", {
    timeout: 60_000,
  }, async () => {
    const crew = await family();
    crew.ask(true);
    await crew.run(1500);
    const aside = crew.where();
    crew.ask(false);
    const between = await crew.run(800);
    crew.ask(true);
    const after = await crew.run(1000);
    for (const at of [...between, ...after]) expect(gap(at, aside)).toBeLessThan(1e-3);
    await done(crew);
  });

  it("ends in the same place at any frame length", { timeout: 60_000 }, async () => {
    const places: Point[] = [];
    for (const frames of [[16], [50], [33, 120, 16, 70]]) {
      const crew = await family();
      crew.ask(true);
      await crew.run(1500, frames);
      places.push(crew.where());
      await done(crew);
    }
    for (const at of places) expect(gap(at, places[0] as Point)).toBeLessThan(1e-3);
  });

  // A fresh load with the request already open: the helper is drawn at its spot, though its walk
  // out is not yet over.
  it("stands aside with reduced motion for a request open from the start", {
    timeout: 60_000,
  }, async () => {
    const scene = await mount(AGENTS, { anchor: DESK, reducedMotion: true, needsYou: ["lead"] });
    restingSessions(scene.anchors).add("lead");
    scene.clock.now = 100;
    await scene.frames(3);
    const early = drawnHelpers(scene.anchors).get("s1");
    scene.clock.now = WORKING_MS;
    await scene.frames(3);
    const late = drawnHelpers(scene.anchors).get("s1");
    if (!early || !late) throw new Error("The helper is not drawn");
    expect(gap(early, late)).toBeLessThan(1e-3);
    await scene.unmount();
  });

  it("stands aside at once with reduced motion", { timeout: 60_000 }, async () => {
    const crew = await family(true);
    const planned = crew.where();
    crew.ask(true);
    await crew.run(50);
    const aside = crew.where();
    expect(gap(aside, planned)).toBeGreaterThan(0.5);
    await crew.run(100);
    expect(gap(crew.where(), aside)).toBeLessThan(1e-3);
    await done(crew);
  });
});
