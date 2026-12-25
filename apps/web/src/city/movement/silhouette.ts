import { CITY_CAMERA, type CityLayout, fitZoom, projectToScreen } from "../layout/index.ts";

// Room on screen, in the default desktop view: a session is 36 by 70 px and a raised hand takes
// 16 px above its right shoulder (living miniature design). Ground distance alone does not keep
// two robots apart there.

const DESKTOP = { width: 1440, height: 900 };
const HALF_WIDTH = 18;
const HEIGHT = 70;
const HAND = 16;

interface Point {
  readonly x: number;
  readonly z: number;
}

type Box = readonly [left: number, top: number, right: number, bottom: number];

const BODY: Box = [-HALF_WIDTH, -HEIGHT, HALF_WIDTH, 0];
const RAISED: Box = [HALF_WIDTH, -HEIGHT - HAND / 2, HALF_WIDTH + HAND, -HEIGHT + HAND / 2];

/**
 * Says whether a robot with its hand raised at `at` and one standing at `other` (with its own
 * hand up when `asks`) lie over one another.
 */
export function silhouettes(layout: CityLayout) {
  const zoom = fitZoom(DESKTOP, CITY_CAMERA, layout);
  const screen = (x: number, z: number) =>
    projectToScreen({ x, y: 0, z }, zoom, DESKTOP, CITY_CAMERA);
  const origin = screen(0, 0);
  const east = screen(1, 0);
  const south = screen(0, 1);

  const lies = (a: Box, b: Box, dx: number, dy: number) =>
    a[0] < b[2] + dx && b[0] + dx < a[2] && a[1] < b[3] + dy && b[1] + dy < a[3];

  return (at: Point, other: Point, asks: boolean): boolean => {
    const x = other.x - at.x;
    const z = other.z - at.z;
    const dx = x * (east.x - origin.x) + z * (south.x - origin.x);
    const dy = x * (east.y - origin.y) + z * (south.y - origin.y);
    return (
      lies(BODY, BODY, dx, dy) ||
      lies(RAISED, BODY, dx, dy) ||
      (asks && (lies(BODY, RAISED, dx, dy) || lies(RAISED, RAISED, dx, dy)))
    );
  };
}
