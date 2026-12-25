import { describe, expect, it } from "vitest";
import {
  CrewFormation,
  clearOfParent,
  groundSpot,
} from "../../../../src/city/crew/subagents/spots.ts";
import { CITY_LAYOUT as L } from "../../../../src/city/layout/index.ts";
import { createNavigator, type NavIntent } from "../../../../src/city/movement/navigator.ts";

// M11.24: a session walking to a desk or into a line brings its helpers. Where they end up, they
// leave every other desk and place in line to whoever may take it.

const LINE = 12;
const PLACES = [
  ...L.slots,
  ...L.areas.flatMap(({ queue }) =>
    Array.from({ length: LINE }, (_, i) => {
      const arm = queue[i % queue.length] as (typeof queue)[number];
      return { x: arm.x + Math.floor(i / queue.length) * arm.step, z: arm.z };
    }),
  ),
];
// Still there: the rest of the way was shut to them, or a neighbor's desk is all the room there is.
const STILL_THERE = [
  "dispatch behind 1: 1",
  "dispatch behind 3: 1",
  "workshop behind 1: 1",
  "test_lab behind 0: 1",
  "test_lab behind 3: 2",
  "review behind 0: 2",
  "review behind 4: 1",
  "review behind 12: 2",
  "review behind 13: 1",
  "review behind 14: 1",
  "security behind 2: 1",
  "archives behind 3: 1",
];

const worker = (id: string, area: NavIntent["area"]): NavIntent => ({ id, area });

/** Walks a session with three helpers to `area` behind `ahead` others, until all stand. */
function walkIn(area: NavIntent["area"], ahead: number) {
  const nav = createNavigator();
  const others = Array.from({ length: ahead }, (_, i) => worker(`o${i}`, area));
  nav.sync(others, { place: true });
  nav.tick(0);
  nav.sync([...others, worker("me", null)]);
  nav.tick(50);
  nav.sync([...others, worker("me", area)]);
  const formation = new CrewFormation();
  let helpers: { x: number; z: number }[] = [];
  let parent = { x: 0, z: 0 };
  let farthestStep = 0;
  for (let t = 100, still = 0; still < 40; t += 50) {
    nav.tick(t);
    const me = nav.get("me");
    if (!me) throw new Error("no walker");
    still = me.x === parent.x && me.z === parent.z && me.state !== "walking" ? still + 1 : 0;
    parent = { x: me.x, z: me.z };
    const next = formation.at(parent, 1, 3, t, undefined, ["a", "b", "c"]).map((spot) => {
      const way = groundSpot(spot, 1, 1, spot.handAngle);
      const at = clearOfParent(way, 0, spot.radius, undefined, spot.hand);
      return { x: parent.x + at.x, z: parent.z + at.z };
    });
    if (still > 0) {
      next.forEach((p, i) => {
        const was = helpers[i] as { x: number; z: number };
        farthestStep = Math.max(farthestStep, Math.hypot(p.x - was.x, p.z - was.z));
      });
    }
    helpers = next;
  }
  const theirs = PLACES.filter((p) => Math.hypot(p.x - parent.x, p.z - parent.z) > 0.3);
  const inPlace = helpers.filter((h) =>
    theirs.some((p) => Math.hypot(h.x - p.x, h.z - p.z) < 0.5),
  ).length;
  return { inPlace, farthestStep };
}

describe("a family walking to a desk or into a line", () => {
  it("leaves the others' places free, and walks there", { timeout: 200_000 }, () => {
    const there: string[] = [];
    let farthest = 0;
    for (const { id } of L.areas) {
      for (let ahead = 0; ahead < 5 + LINE; ahead++) {
        const { inPlace, farthestStep } = walkIn(id, ahead);
        if (inPlace > 0) there.push(`${id} behind ${ahead}: ${inPlace}`);
        farthest = Math.max(farthest, farthestStep);
      }
    }
    expect(there).toEqual(STILL_THERE);
    // A helper that has further to go walks it: no frame moves one more than a long stride.
    expect(farthest).toBeLessThan(0.7);
  });
});
