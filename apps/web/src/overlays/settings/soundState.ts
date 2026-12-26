import { useSyncExternalStore } from "react";
import type { Soundscape } from "../../audio/index.ts";

// Whether sound has been started, told to every control that shows it. The soundscape says so
// itself only when asked, so whoever turns it on or off says that it changed.

const listeners = new Set<() => void>();

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

export function soundChanged(): void {
  for (const listener of [...listeners]) listener();
}

export function useSoundEnabled(soundscape: Soundscape): boolean {
  return useSyncExternalStore(subscribe, () => soundscape.enabled);
}
