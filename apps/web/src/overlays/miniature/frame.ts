import { type RefObject, useEffect, useRef } from "react";
import type { PointSource } from "../host/anchors.ts";
import type { LayoutCard, LayoutResult, Rect } from "./layout.ts";

// M11.18: what follows the city without React. A step of a walk moves anchors many times a
// second: the cards are laid out again and the lines written where they are, and only a card that
// has to move is rendered.

/** What was read from the page, kept until something says it may have changed. */
export interface Measured {
  chrome?: Rect[];
  screen?: Rect[];
  sizes?: Map<string, Pick<LayoutCard, "width" | "height">> | undefined;
}

/** Changes of the camera or the view: the buildings are only measured again for one of those. */
export function viewKey(anchors: PointSource): string {
  const points = [
    [0, 0, 0],
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ] as const;
  const view = anchors.getViewport();
  return JSON.stringify([view, ...points.map((point) => anchors.projectPoint(point))]);
}

/** Whether every card, the row and whoever is in it are where they were, lines aside. */
export function samePlaces(a: LayoutResult, b: LayoutResult): boolean {
  const places = ({ placed, overflow, row }: LayoutResult) =>
    JSON.stringify([
      placed.map((c) => [c.id, c.left, c.top, c.width, c.height, c.line !== undefined]),
      overflow,
      row,
    ]);
  return places(a) === places(b);
}

/** Puts each line drawn in `layer` where this layout has it. */
export function writeLines(layer: Element, { placed }: LayoutResult): void {
  const lines = new Map(placed.map((c) => [c.id, c.line]));
  for (const group of layer.querySelectorAll<SVGGElement>("g[data-line]")) {
    const to = lines.get(group.dataset.line as string);
    if (to === undefined) continue;
    for (const line of group.querySelectorAll("line")) {
      for (const [name, value] of Object.entries(to)) line.setAttribute(name, `${value}`);
    }
    const end = group.querySelector("circle");
    if (end === null) continue;
    end.setAttribute("cx", `${to.x1}`);
    end.setAttribute("cy", `${to.y1}`);
    group.dataset.x = `${to.x1}`;
    group.dataset.y = `${to.y1}`;
  }
}

/**
 * Calls `draw` once after anchors move, and after anything beside `layer` changes, which also
 * drops what was measured: a panel opening, a sign moving, the window.
 */
export function useFrames(
  anchors: { subscribe(listener: () => void): () => void },
  layer: RefObject<HTMLElement | null>,
  draw: RefObject<() => void>,
): RefObject<Measured> {
  const measured = useRef<Measured>({});
  useEffect(() => {
    const root = layer.current;
    if (root === null) return;
    let asked = false;
    const look = () => {
      if (asked) return;
      asked = true;
      // Everyone who moved in one frame has moved by then, and nothing is painted yet.
      queueMicrotask(() => {
        asked = false;
        draw.current();
      });
    };
    const changed = () => {
      measured.current = {};
      look();
    };
    const overlay = root.closest('[data-testid="overlay-root"]') ?? root;
    const scene = overlay.parentElement ?? overlay;
    const watched = new MutationObserver((records) => {
      if (records.some((record) => !root.contains(record.target))) changed();
    });
    watched.observe(scene, {
      subtree: true,
      childList: true,
      attributes: true,
      characterData: true,
    });
    const events = ["transitionend", "animationend"] as const;
    for (const event of events) scene.addEventListener(event, changed);
    window.addEventListener("resize", changed);
    const offAnchors = anchors.subscribe(look);
    return () => {
      offAnchors();
      watched.disconnect();
      for (const event of events) scene.removeEventListener(event, changed);
      window.removeEventListener("resize", changed);
    };
  }, [anchors, layer, draw]);
  return measured;
}
