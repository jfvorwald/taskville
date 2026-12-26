import { useSyncExternalStore } from "react";
import { getSettingsStore } from "./store.ts";

/** Whether privacy is on, rendering again when that changes: it takes effect at once. */
export function usePrivacy(): boolean {
  const settings = getSettingsStore();
  return useSyncExternalStore(settings.subscribe, () => settings.getSnapshot().privacyMode);
}
