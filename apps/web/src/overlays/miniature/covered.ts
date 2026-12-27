import { createContext, type RefObject, useContext, useLayoutEffect } from "react";

/** Whether an open sheet lies over all of the reading area, as it does under the desktop size. */
export const Covered = createContext(false);

const HEADING = '[data-slot="sidebar"] h2[tabindex="-1"]';

/**
 * M11.36: what a sheet lies over is out of reach until it closes: its caller marks `area` inert
 * while this is true. The keyboard, if it was in there, goes on to the sheet's heading.
 */
export function useCovered(area: RefObject<HTMLElement | null>): boolean {
  const covered = useContext(Covered);
  useLayoutEffect(() => {
    if (!covered || !area.current?.contains(document.activeElement)) return;
    document.querySelector<HTMLElement>(HEADING)?.focus({ preventScroll: true });
  }, [covered, area]);
  return covered;
}
