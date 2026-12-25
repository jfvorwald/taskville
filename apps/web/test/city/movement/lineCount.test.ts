import { describe, expect, it } from "vitest";
import { CITY_LAYOUT as L } from "../../../src/city/layout/index.ts";
import { createNavigator, type NavIntent } from "../../../src/city/movement/navigator.ts";
import {
  countedInLine,
  DRAWN_PLACES,
  lineEnd,
  silhouettes,
} from "../../../src/city/movement/silhouette.ts";
import { pixelsOf, screenOf, shared } from "../layout/drawnRobot.ts";

// M11.24: a long line draws its head and a few well apart, and counts the ordinary rest.

/** `n` workers at `area`; those at `asking` have a request open. */
function lineUp(area: NavIntent["area"], n: number, asking: readonly number[] = []) {
  const nav = createNavigator();
  const intents = Array.from(
    { length: n },
    (_, i): NavIntent => ({ id: `w${i}`, area, hold: asking.includes(i) }),
  );
  nav.sync(intents, { place: true });
  nav.tick(0);
  const lines = nav.lines().map(([, ids]) =>
    ids.map((id) => {
      const at = nav.get(id);
      if (!at) throw new Error(`no walker ${id}`);
      const asks = intents.some((w) => w.id === id && w.hold === true);
      const { x, z, heading, onTheWay } = at;
      return { id, x, z, heading, onTheWay, keep: asks };
    }),
  );
  const line = lines.find((l) => l.length > 0) ?? [];
  const desks = nav.list().filter((a) => a.slotId !== null);
  return { nav, line, desks };
}

const covers = silhouettes(L);
// Under a tenth of a session's pixels.
const BRUSH = 250;

describe.each(["workshop", "test_lab"] as const)("a long line at %s", (area) => {
  it.each([13, 20])("of %i people draws a few apart and counts the rest", (n) => {
    const { line } = lineUp(area, n);
    const counted = countedInLine(covers, line);
    const drawn = line.filter(({ id }) => !counted.includes(id));
    expect(drawn[0]).toBe(line[0]);
    expect(drawn.length).toBeGreaterThan(1);
    expect(drawn.every((w) => line.indexOf(w) < DRAWN_PLACES)).toBe(true);
    expect(drawn.flatMap((a, i) => drawn.slice(i + 1).filter((b) => covers(a, b, false)))).toEqual(
      [],
    );
    expect(drawn.length + counted.length).toBe(line.length);
    // As drawn, too: boots and helmets may touch, no more.
    const touching = drawn.flatMap((a, i) =>
      drawn.slice(i + 1).map((b) => {
        const [from, to] = [screenOf(a.x, a.z), screenOf(b.x, b.z)];
        const theirs = pixelsOf(b.heading, [{}]);
        return shared(pixelsOf(a.heading, [{}]), theirs, to.x - from.x, to.y - from.y);
      }),
    );
    expect(Math.max(...touching)).toBeLessThan(BRUSH);
  });

  it("draws nobody of the line inside somebody at a desk", () => {
    const { line, desks } = lineUp(area, 20);
    const counted = countedInLine(covers, line, desks);
    const drawn = line.filter(({ id }) => !counted.includes(id));
    // Every place in the Workshop's line is behind one of its desks on screen: only the count.
    expect(drawn).toHaveLength(area === "workshop" ? 0 : 1);
    const inside = drawn.flatMap(({ id, x, z }) =>
      desks
        .filter((desk) => covers({ x, z }, desk, false))
        .map((desk) => `${id} in ${desk.slotId}`),
    );
    expect(inside).toEqual([]);
  });

  it("always draws whoever asks, however far back", () => {
    const { line } = lineUp(area, 20, [19, 18]);
    const counted = countedInLine(covers, line);
    expect(counted).not.toContain("w19");
    expect(counted).not.toContain("w18");
    expect(counted.length).toBeGreaterThan(0);
  });
});

it.each(L.areas.map(({ id }) => id))(
  "ends the drawn places of %s where its twelfth waits",
  (id) => {
    const { line } = lineUp(id, 25);
    const { x, z } = lineEnd(L, id);
    expect(Math.hypot(x - (line[11]?.x ?? 0), z - (line[11]?.z ?? 0))).toBeLessThan(1e-6);
  },
);

it.each(L.areas.map(({ id }) => id))("draws nobody ordinary of %s at the ground's edge", (id) => {
  const { line } = lineUp(id, 25);
  const counted = countedInLine(covers, line);
  const hanging = line.filter(
    (w) =>
      !counted.includes(w.id) &&
      Math.min(L.bounds.maxX - Math.abs(w.x), L.bounds.maxZ - Math.abs(w.z)) < 0.8,
  );
  expect(hanging.map((w) => line.indexOf(w) + 1)).toEqual([]);
});

it("counts nobody who is still walking to their place", () => {
  const { line } = lineUp("workshop", 9);
  expect(
    countedInLine(
      covers,
      line.map((w) => ({ ...w, onTheWay: true })),
    ),
  ).toEqual([]);
});
