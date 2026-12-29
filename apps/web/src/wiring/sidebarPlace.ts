import { type RefObject, useEffect, useLayoutEffect, useRef } from "react";

// The room the header and the History bar take, which the sidebar leaves them. Working it out
// forces style and layout, so it is done when one of the things measured has changed, and not for
// every render of the overlays (M11.49).

/** History is drawn into the header by its owner; the header leaves it the room it takes. */
const historyBar = (root: HTMLElement): HTMLElement | null =>
  root.parentElement?.querySelector('button[aria-label="History"]')?.parentElement ?? null;

/** Reserve space for the complete header and, when shown, the floating Settings row. */
function placeSidebar(root: HTMLElement) {
  const header = root.querySelector<HTMLElement>('[data-slot="header"]');
  if (!header) return;
  const history = historyBar(root);
  // A History bar that wraps keeps only its button in the header's row; the rest stands under it.
  const wrapped = history !== null && getComputedStyle(history).flexWrap === "wrap";
  if (history) {
    const inRow = wrapped ? history.querySelector<HTMLElement>(":scope > button") : history;
    root.style.setProperty("--tv-history-width", `${inRow?.offsetWidth ?? 0}px`);
  }
  // Under the desktop size a recording's row stands under what the header holds under its first
  // row.
  const held = header.querySelector<HTMLElement>("[data-header-under]");
  root.style.setProperty("--tv-under", `${held?.offsetHeight ?? 0}px`);
  const floating = root.querySelector<HTMLElement>("[data-settings-floating]");
  const { bottom } = header.getBoundingClientRect();
  const toggleTop = bottom - root.getBoundingClientRect().top + 8;
  // Set first: the button stands there, and where it then stands is read below.
  root.style.setProperty("--tv-floating-settings-top", `${toggleTop}px`);
  // At desktop size the floating button stands in the header's own row and takes no room below.
  const below = floating !== null && floating.getBoundingClientRect().top >= bottom;
  const under = wrapped
    ? history.getBoundingClientRect().bottom - root.getBoundingClientRect().top + 8
    : 0;
  const sidebarTop = Math.max(64, under, toggleTop + (below ? floating.offsetHeight + 8 : 0));
  root.style.setProperty("--tv-sidebar-top", `${sidebarTop}px`);
}

interface Watching {
  /** What is measured, so that one that comes or goes is seen. */
  of: readonly (Element | null)[];
  stale: boolean;
  readonly written: MutationObserver;
  readonly sizes: ResizeObserver;
}

/**
 * Keeps the sidebar's place in `layer`'s own style. It is worked out before paint after a render
 * that wrote into the header, the History bar or the Settings button, or that brought or took one
 * of them, or changed `sidebar`; and when one of them changes its size on its own.
 */
export function useSidebarPlace(layer: RefObject<HTMLElement | null>, sidebar: string): void {
  const watching = useRef<Watching | null>(null);
  const shown = useRef("");
  useLayoutEffect(() => {
    const root = layer.current;
    const header = root?.querySelector<HTMLElement>('[data-slot="header"]');
    if (!root || !header) return;
    const history = historyBar(root);
    const floating = root.querySelector("[data-settings-floating]");
    const held = header.querySelector("[data-header-under]");
    const of = [root, header, history, floating, held];
    let seen = watching.current;
    if (seen === null || of.some((element, i) => element !== seen?.of[i])) {
      seen?.written.disconnect();
      seen?.sizes.disconnect();
      const written = new MutationObserver(() => {
        if (watching.current !== null) watching.current.stale = true;
      });
      for (const element of [header, history, floating]) {
        if (element === null) continue;
        written.observe(element, {
          subtree: true,
          childList: true,
          attributes: true,
          characterData: true,
        });
      }
      // Told after layout and before paint, so what it writes is painted with the change.
      const sizes = new ResizeObserver(() => placeSidebar(root));
      for (const element of of) if (element !== null) sizes.observe(element);
      seen = { of, stale: true, written, sizes };
      watching.current = seen;
    }
    const written = seen.written.takeRecords().length > 0;
    if (!written && !seen.stale && shown.current === sidebar) return;
    seen.stale = false;
    shown.current = sidebar;
    placeSidebar(root);
  });
  useEffect(
    () => () => {
      watching.current?.written.disconnect();
      watching.current?.sizes.disconnect();
      watching.current = null;
    },
    [],
  );
}
