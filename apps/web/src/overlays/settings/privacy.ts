import { useLayoutEffect, useSyncExternalStore } from "react";
import { getSettingsStore } from "./store.ts";

/** Whether privacy is on, rendering again when that changes: it takes effect at once. */
export function usePrivacy(): boolean {
  const settings = getSettingsStore();
  return useSyncExternalStore(settings.subscribe, () => settings.getSnapshot().privacyMode);
}

/** Takes out of the page what a screen reader was last told. */
export function forgetAnnounced(): void {
  for (const log of document.querySelectorAll('[data-live-announcer] [role="log"]')) {
    log.replaceChildren();
  }
}

/**
 * A list that has just had a row read aloud keeps those words in the page for some seconds
 * (react-aria's announcer). Privacy empties it the moment it goes on.
 */
export function useForgetAnnounced(): void {
  useLayoutEffect(() => {
    const settings = getSettingsStore();
    return settings.subscribe(() => {
      if (settings.getSnapshot().privacyMode) forgetAnnounced();
    });
  }, []);
}
