import { describe, expect, it } from "vitest";
import { CITY_LAYOUT as L } from "../../../src/city/layout/index.ts";
import { createNavigator, type NavIntent } from "../../../src/city/movement/navigator.ts";
import { countedInLine, DRAWN_PLACES, silhouettes } from "../../../src/city/movement/silhouette.ts";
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
  const lines = nav.lines().map((ids) =>
    ids.map((id) => {
      const at = nav.get(id);
      if (!at) throw new Error(`no walker ${id}`);
      const asks = intents.some((w) => w.id === id && w.hold === true);
      const { x, z, heading, onTheWay } = at;
      return { id, x, z, heading, onTheWay, keep: asks };
    }),
  );
  return { nav, line: lines.find((line) => line.length > 0) ?? [] };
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

  it("always draws whoever asks, however far back", () => {
    const { line } = lineUp(area, 20, [19, 18]);
    const counted = countedInLine(covers, line);
    expect(counted).not.toContain("w19");
    expect(counted).not.toContain("w18");
    expect(counted.length).toBeGreaterThan(0);
  });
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
