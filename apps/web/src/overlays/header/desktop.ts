import { useSyncExternalStore } from "react";

// M11.18: the header, the foot and the list drawer are laid out this way at desktop size only
// (design "Size, density and access"); smaller sizes keep the earlier arrangement.

const QUERY = "(min-width: 1190px) and (min-height: 705px)";

const subscribe = (changed: () => void): (() => void) => {
  const query = window.matchMedia(QUERY);
  query.addEventListener("change", changed);
  return () => query.removeEventListener("change", changed);
};

const matches = (): boolean => window.matchMedia(QUERY).matches;

export const useDesktop = (): boolean => useSyncExternalStore(subscribe, matches);
