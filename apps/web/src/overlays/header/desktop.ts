import { useCallback, useSyncExternalStore } from "react";

// M11.18: the header, the foot and the list drawer are laid out this way at desktop size only
// (design "Size, density and access"); smaller sizes keep the earlier arrangement.

const QUERY = "(min-width: 1190px) and (min-height: 705px)";

/** The media query's answer, followed. */
function useMatch(query: string): boolean {
  const list = () => window.matchMedia(query);
  const subscribe = useCallback(
    (changed: () => void) => {
      const watched = window.matchMedia(query);
      watched.addEventListener("change", changed);
      return () => watched.removeEventListener("change", changed);
    },
    [query],
  );
  return useSyncExternalStore(subscribe, () => list().matches);
}

export const useDesktop = (): boolean => useMatch(QUERY);

/** Which composition the window gets: the one city, a list under it, or two slots under it. */
export function useSize(): "desktop" | "reading" | "compact" {
  const desktop = useMatch(QUERY);
  const short = useMatch("(max-height: 539px)");
  return desktop ? "desktop" : short ? "compact" : "reading";
}
/** Whether the desktop header has room for every filter. */
export const useWide = (): boolean => useMatch("(min-width: 1440px)");
/** Whether the phone's header is too narrow to say "All projects" whole. */
export const useNarrow = (): boolean => useMatch("(max-width: 379px)");
