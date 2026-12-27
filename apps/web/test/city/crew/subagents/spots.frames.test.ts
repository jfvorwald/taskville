import { beforeAll, describe, expect, it } from "vitest";
import {
  asideOfSessions,
  CrewFormation,
  drawnAside,
  groundSpot,
} from "../../../../src/city/crew/subagents/spots.ts";
import { CITY_LAYOUT as L } from "../../../../src/city/layout/index.ts";
import {
  CONFIRM_MS,
  createNavigator,
  type NavIntent,
} from "../../../../src/city/movement/navigator.ts";

// M11.35: where a family stands once its parent has stopped comes from where that is and who
// stands there, not from how often the crew layer looked while the parent was on its way.

interface Point {
  readonly x: number;
  readonly z: number;
}

/** Every walk from one area to another, stopped by a request at every second and a half. */
function walks(): Point[][] {
  const paths: Point[][] = [];
  const areas = L.areas.map((a) => a.id);
  for (const from of areas) {
    for (const to of areas) {
      if (from === to) continue;
      for (let askAt = 1000; ; askAt += 1500) {
        const work: NavIntent = { id: "a", area: from, rest: "working" };
        const nav = createNavigator({ confirmMs: CONFIRM_MS });
        nav.sync([work], { place: true });
        nav.tick(0);
        const path: Point[] = [];
        let asked = false;
        for (let now = 0; now <= 3000 + askAt + 8000; now += 1) {
          if (now === 3000) nav.sync([{ ...work, area: to }], { nowMs: now });
          if (now === 3000 + askAt) {
            asked = nav.get("a")?.state === "walking";
            nav.sync([{ ...work, area: to, hold: true }], { nowMs: now });
          }
          if (now % 10 === 0) nav.tick(now);
          const at = nav.get("a") as Point;
          path.push({ x: at.x, z: at.z });
        }
        if (!asked) break;
        paths.push(path);
      }
    }
  }
  return paths;
}

const irregular = () => {
  let seed = 7;
  return () => {
    seed = (seed * 48271) % 2147483647;
    return 8 + Math.round((seed / 2147483647) * 112);
  };
};
const FRAMES: Record<string, () => () => number> = {
  "16 ms": () => () => 16,
  "50 ms": () => () => 50,
  "100 ms": () => () => 100,
  irregular,
};

/** Where the helpers are drawn, from the parent's centre, as the crew layer turns their spots. */
function drawn(formation: ReturnType<CrewFormation["at"]>, door: Point): Point[] {
  const around = formation.map((spot) => groundSpot(spot, 1, 1));
  return formation.map((spot, index) => {
    const desired = groundSpot(spot, 1, 1, spot.handAngle);
    const apart = drawnAside(desired, desired, 0, spot);
    const at = asideOfSessions(
      apart,
      door,
      [],
      around.filter((_, other) => other !== index),
      false,
      { x: 0, z: 0 },
    );
    around[index] = { x: at.x, z: at.z, angle: spot.angle };
    return { x: door.x + at.x, z: door.z + at.z };
  });
}

/** The places after the parent has walked `path` and stood, looked at every `frame` ms. */
function walked(path: readonly Point[], count: number, frame: () => number): Point[] {
  const formation = new CrewFormation();
  const ids = Array.from({ length: count }, (_, i) => `h${i}`);
  const last = path.length - 1;
  for (let now = frame(); ; now = Math.min(last, now + frame())) {
    const door = path[now] as Point;
    const spots = formation.at(door, 1, count, now, undefined, ids);
    if (now >= last) return drawn(spots, door);
  }
}

const apart = (a: readonly Point[], b: readonly Point[]) =>
  Math.max(...a.map((p, i) => Math.hypot(p.x - (b[i] as Point).x, p.z - (b[i] as Point).z)));

describe("a family after its parent has walked", () => {
  let paths: Point[][] = [];
  beforeAll(() => {
    paths = walks();
  }, 120_000);

  it.each([1, 2, 3])(
    "of %i stands in the same places at every frame length",
    { timeout: 200_000 },
    (count) => {
      expect(paths.length).toBeGreaterThan(300);
      const differ: string[] = [];
      for (const [stop, path] of paths.entries()) {
        const end = path.at(-1) as Point;
        // Where it would stand had nobody seen the parent walk there.
        const state = drawn(new CrewFormation().at(end, 1, count), end);
        for (const [name, frames] of Object.entries(FRAMES)) {
          const gap = apart(walked(path, count, frames()), state);
          if (gap > 0.01) differ.push(`stop ${stop}, ${name}: ${gap.toFixed(2)} m`);
        }
      }
      expect({ count: differ.length, first: differ.slice(0, 5) }).toEqual({ count: 0, first: [] });
    },
  );
});
