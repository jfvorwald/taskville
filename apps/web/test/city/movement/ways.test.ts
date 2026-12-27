import { expect, it } from "vitest";
import { arrowhead } from "../../../src/city/movement/RouteLines.tsx";
import { WAY_REACH } from "../../../src/city/movement/ways.ts";

// M11.42: the cards keep clear of a path as far as its widest mark reaches, whichever way it points.
it("reaches as far from the end of a path as the arrowhead there", () => {
  const head = arrowhead();
  const at = head.getAttribute("position");
  let far = 0;
  for (let i = 0; i < at.count; i++) far = Math.max(far, Math.hypot(at.getX(i), at.getZ(i)));
  head.dispose();
  expect(WAY_REACH).toBeGreaterThanOrEqual(far);
  expect(WAY_REACH).toBeLessThan(far + 0.05);
});
