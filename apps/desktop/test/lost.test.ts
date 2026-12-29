// How often a page whose process died is loaded again by itself (M13.16).
import { expect, it } from "vitest";
import { createLosses } from "../src/rules/lost.ts";

it("loads again three times within a minute, and then no more", () => {
  let now = 0;
  const again = createLosses(3, 60_000, () => now);
  const asked = [0, 10, 20, 30, 40].map((at) => {
    now = at;
    return again();
  });
  expect(asked).toEqual([true, true, true, false, false]);
});

it("counts anew once a minute has gone by, whatever was turned down in between", () => {
  let now = 0;
  const again = createLosses(3, 60_000, () => now);
  const asked = [0, 1, 2, 50_000, 60_002].map((at) => {
    now = at;
    return again();
  });
  expect(asked).toEqual([true, true, true, false, true]);
});
