import { useSyncExternalStore } from "react";

// M11.18: History and the Settings button are drawn by their own owners, and stand in the header's
// place in the page, so that the keyboard takes them with the header. The header holds a place for
// each; its owner draws into it.

export type HeaderSlot = "history" | "settings";

const held = new Map<HeaderSlot, HTMLElement>();
const listeners = new Set<() => void>();

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

const hold = (name: HeaderSlot) => (node: HTMLElement | null) => {
  if (node === null) return;
  held.set(name, node);
  for (const listener of listeners) listener();
  return () => {
    if (held.get(name) === node) held.delete(name);
    for (const listener of listeners) listener();
  };
};

/** The ref the header puts on each place. */
export const HEADER_SLOTS = { history: hold("history"), settings: hold("settings") };

/** The place in the header, or null where no header is drawn. */
export function useHeaderSlot(name: HeaderSlot): HTMLElement | null {
  return useSyncExternalStore(subscribe, () => held.get(name) ?? null);
}
