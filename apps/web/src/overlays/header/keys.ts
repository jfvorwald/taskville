import { getSettingsStore } from "../settings/store.ts";

// M11.18: when a key is a shortcut (design "Size, density and access"). The single keys are off
// in text fields and dialogs, while a modifier is held, on key repeat, and by one setting.

const NOT_TYPED = new Set(["range", "button", "checkbox", "radio", "submit", "reset"]);

/** Marks the header's count of requests, which can take the keyboard back (M11.36). */
export const REQUESTS_BUTTON = "data-requests-button";

/** Whether a key press here is somebody's typing, or a dialog's own. */
export function typing(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const field = 'textarea, select, [role="textbox"], dialog, [role="dialog"], [role="alertdialog"]';
  if (target.closest(field) !== null) return true;
  return target instanceof HTMLInputElement && !NOT_TYPED.has(target.type);
}

/** The key pressed, in lower case, where it is a single key that nobody else owns. */
export function singleKey(event: KeyboardEvent): string | null {
  const taken =
    event.defaultPrevented ||
    event.repeat ||
    event.ctrlKey ||
    event.metaKey ||
    event.altKey ||
    event.shiftKey ||
    typing(event.target);
  if (taken || !getSettingsStore().getSnapshot().singleKeys) return null;
  return event.key.toLowerCase();
}
