import { type RefObject, useCallback, useEffect, useRef } from "react";
import type { PointSource } from "../host/anchors.ts";
import type { LayoutCard, LayoutResult, Rect } from "./layout.ts";

// M11.18: what follows the city without React. A step of a walk moves anchors many times a
// second: the cards are laid out again and the lines written where they are, and only a card that
// has to move is rendered.

/**
 * What was read from the page, kept until something says it may have changed: all of it goes on a
 * change beside the drawing (`useFrames`), and a size when its element changes it (`useResized`).
 */
export interface Measured {
  chrome?: Rect[];
  screen?: Rect[];
  sizes?: Map<string, Pick<LayoutCard, "width" | "height">> | undefined;
  /** Each number's size, by whose it is, and the numbers they were read of. */
  mark?:
    | {
        readonly of: string;
        readonly each: ReadonlyMap<string, { readonly width: number; readonly height: number }>;
      }
    | undefined;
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

/** Writes only what differs: a line set to where it is already is painted again all the same. */
function write(element: Element, name: string, value: string): void {
  if (element.getAttribute(name) !== value) element.setAttribute(name, value);
}

/** Puts each line drawn in `layer` where this layout has it. */
export function writeLines(layer: Element, { placed }: LayoutResult): void {
  const lines = new Map(placed.map((c) => [c.id, c.line]));
  for (const group of layer.querySelectorAll<SVGGElement>("g[data-line]")) {
    const to = lines.get(group.dataset.line as string);
    if (to === undefined) continue;
    for (const line of group.querySelectorAll("line")) {
      for (const [name, value] of Object.entries(to)) write(line, name, `${value}`);
    }
    const end = group.querySelector("circle");
    if (end === null) continue;
    write(end, "cx", `${to.x1}`);
    write(end, "cy", `${to.y1}`);
    write(group, "data-x", `${to.x1}`);
    write(group, "data-y", `${to.y1}`);
  }
}

/** Tells when an element's size changes on its own, as when a font arrives. */
export function useResized(changed: () => void) {
  const observer = useRef<ResizeObserver | null>(null);
  const watch = useCallback(
    (element: HTMLElement | null) => {
      if (element === null) return;
      observer.current ??= new ResizeObserver(changed);
      observer.current.observe(element, { box: "border-box" });
      return () => observer.current?.unobserve(element);
    },
    [changed],
  );
  useEffect(() => () => observer.current?.disconnect(), []);
  return watch;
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
    // Neither the drawing itself nor what hangs in a layer of bubbles or labels, which lies over
    // the page and takes no room in it, moves anything the cards keep off. The file screen hangs
    // there too, and they do keep off that.
    const screen = '[data-testid="file-screen"]';
    const holds = (node: Node) =>
      node instanceof Element && (node.matches(screen) || node.querySelector(screen) !== null);
    const own = ({ target, addedNodes, removedNodes }: MutationRecord) => {
      if (root.contains(target)) return true;
      const element = target instanceof Element ? target : target.parentElement;
      if (element === null || element.closest("[data-anchor-layer]") === null) return false;
      return !(
        element.closest(screen) !== null ||
        // Only what is put in or taken out of the layer counts, not all it holds.
        [...addedNodes, ...removedNodes].some(holds) ||
        (!element.matches("[data-anchor-layer]") && holds(element))
      );
    };
    const watched = new MutationObserver((records) => {
      if (!records.every(own)) changed();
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
