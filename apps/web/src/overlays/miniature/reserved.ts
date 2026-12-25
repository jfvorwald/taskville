import { buildingParts } from "../../city/buildings/parts.ts";
import { CITY_CAMERA, CITY_LAYOUT, fitZoom } from "../../city/layout/index.ts";
import { agentAnchorId } from "../../city/movement/anchorId.ts";
import type { PointSource } from "../host/anchors.ts";
import type { Rect } from "./layout.ts";

// M11.18: what on screen a card must keep clear of, in the layer's own pixels.

/** Pixels a meter of height takes in the default desktop view, where the sizes were measured. */
const DESKTOP_METER =
  fitZoom({ width: 1440, height: 900 }, CITY_CAMERA, CITY_LAYOUT) *
  Math.cos((CITY_CAMERA.elevation * Math.PI) / 180);

/** The drawn sizes around the feet in that view (M11.16, `test/city/layout/drawnRobot.ts`). */
const SESSION: Rect = { left: -27, top: -84, right: 27, bottom: 10 };
const HELPER: Rect = { left: -17, top: -58, right: 17, bottom: 7 };
const PALM: Rect = { left: 14, top: -82, right: 44, bottom: -44 };
/** A helper's label point hangs lower than this, a session's higher (`LABEL_HEIGHT`). */
const HELPER_BELOW = 3.5;

export interface Person {
  readonly body: Rect;
  /** The raised hand of someone who asks. */
  readonly palm?: Rect;
}

const around = (box: Rect, x: number, y: number, scale: number): Rect => ({
  left: Math.floor(x + box.left * scale),
  top: Math.floor(y + box.top * scale),
  right: Math.ceil(x + box.right * scale),
  bottom: Math.ceil(y + box.bottom * scale),
});

/** Whether any of `box` is inside the view. */
function shows(box: Rect, view: { width: number; height: number } | null): boolean {
  if (view === null) return false;
  return box.right > 0 && box.bottom > 0 && box.left < view.width && box.top < view.height;
}

/**
 * Where the person of that ID stands on screen; nothing for one who is not on it. One who asks
 * still has a card when their feet are out of view, so what shows of them is still theirs.
 */
export function person(anchors: PointSource, id: string, asking: boolean): Person | undefined {
  const head = anchors.getAnchor(agentAnchorId(id));
  if (head === undefined) return undefined;
  const [x, , z] = head;
  const feet = anchors.projectPoint([x, 0, z]);
  const meter = anchors.projectPoint([x, 1, z]);
  if (feet === null || meter === null || (!asking && !feet.visible)) return undefined;
  const scale = (feet.y - meter.y) / DESKTOP_METER;
  const body = around(head[1] < HELPER_BELOW ? HELPER : SESSION, feet.x, feet.y, scale);
  if (!feet.visible && !shows(body, anchors.getViewport())) return undefined;
  return asking ? { body, palm: around(PALM, feet.x, feet.y, scale) } : { body };
}

/** Each place's roof and what stands on it, which is how a building is told apart. */
export function landmarks(anchors: PointSource): Rect[] {
  return CITY_LAYOUT.areas.flatMap((area) => {
    const points = buildingParts(area)
      .filter((part) => part.role === "roof" || part.role === "feature")
      .flatMap(({ position, size }) =>
        [-1, 1].flatMap((i) =>
          [-1, 1].flatMap((j) =>
            [-1, 1].map((k) =>
              anchors.projectPoint([
                position.x + (i * size.x) / 2,
                position.y + (j * size.y) / 2,
                position.z + (k * size.z) / 2,
              ]),
            ),
          ),
        ),
      )
      .filter((p) => p !== null && !Number.isNaN(p.x));
    if (points.length === 0) return [];
    const xs = points.map((p) => p?.x ?? 0);
    const ys = points.map((p) => p?.y ?? 0);
    return [
      {
        left: Math.floor(Math.min(...xs)),
        top: Math.floor(Math.min(...ys)),
        right: Math.ceil(Math.max(...xs)),
        bottom: Math.ceil(Math.max(...ys)),
      },
    ];
  });
}

const PLACE_NAMES: ReadonlySet<string> = new Set(CITY_LAYOUT.areas.map((area) => area.name));

const clear = (color: string) => color === "rgba(0, 0, 0, 0)" || color === "transparent";

/** The parts of an overlay that show: a see-through wrapper stands for its children. */
function painted(element: Element): DOMRect[] {
  const children = [...element.children];
  if (children.length > 0 && clear(getComputedStyle(element).backgroundColor)) {
    return children.flatMap(painted);
  }
  return [element.getBoundingClientRect()];
}

/** The selected person's file screen, which hangs beside `layer`: cards leave it its place. */
export function fileScreen(layer: HTMLElement): Rect[] {
  const screen = layer.parentElement?.querySelector('[data-testid="file-screen"]');
  if (screen === null || screen === undefined) return [];
  const origin = layer.getBoundingClientRect();
  const r = screen.getBoundingClientRect();
  return [
    {
      left: r.left - origin.left,
      top: r.top - origin.top,
      right: r.right - origin.left,
      bottom: r.bottom - origin.top,
    },
  ];
}

/**
 * The header, the foot, an open sidebar, the history bar and the six place signs, relative to
 * `layer`. They are read from the page: the signs are the city's and the rest other overlays'.
 */
export function chrome(layer: HTMLElement): Rect[] {
  const overlay = layer.closest('[data-testid="overlay-root"]') ?? layer;
  const scene = overlay.parentElement ?? overlay;
  const origin = layer.getBoundingClientRect();
  const found = [
    ...overlay.querySelectorAll(
      '[data-slot="header"] > *, [data-slot="timeline"] > *, [data-slot="sidebar"] > *, [data-settings-floating], :scope > p',
    ),
  ];
  // The history bar and the like sit beside the overlay layer, not in it.
  for (const beside of scene.children) {
    if (beside !== overlay && beside.querySelector("canvas") === null) found.push(beside);
  }
  const signs = [...scene.querySelectorAll("span")].filter(
    (span) => PLACE_NAMES.has(span.textContent ?? "") && !overlay.contains(span) && !span.hidden,
  );
  return [...found.flatMap(painted), ...signs.map((sign) => sign.getBoundingClientRect())]
    .filter((r) => r.width > 0 && r.height > 0)
    .map((r) => ({
      left: r.left - origin.left,
      top: r.top - origin.top,
      right: r.right - origin.left,
      bottom: r.bottom - origin.top,
    }));
}
