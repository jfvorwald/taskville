import { CITY_LAYOUT as L } from "../../../../src/city/layout/index.ts";
import {
  CONFIRM_MS,
  createNavigator,
  type NavIntent,
} from "../../../../src/city/movement/navigator.ts";

export interface Point {
  readonly x: number;
  readonly z: number;
}

/** Every walk from one area to another, stopped by a request at every second and a half. */
export function walks(): Point[][] {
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
