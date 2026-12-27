// Which building a figure stands at, by the city's layout: in the default view, the one whose front,
// on the ground, is nearest to it on the screen. The signs cannot say: they hang over the roofs.

import {
  CITY_CAMERA,
  CITY_LAYOUT,
  fitZoom,
  projectToScreen,
} from "../../../../apps/web/src/city/layout/index.ts";

const VIEW = { width: 1440, height: 900 };

export function buildingAt(at: { x: number; y: number }): string {
  const zoom = fitZoom(VIEW, CITY_CAMERA, CITY_LAYOUT);
  const fronts = CITY_LAYOUT.areas.map(({ name, footprint: f }) => {
    const front = { x: f.cx, y: 0, z: f.cz + f.halfZ };
    const seen = projectToScreen(front, zoom, VIEW, CITY_CAMERA);
    return { name, far: Math.hypot(seen.x - at.x, seen.y - at.y) };
  });
  return fronts.sort((a, b) => a.far - b.far)[0]?.name ?? "";
}
