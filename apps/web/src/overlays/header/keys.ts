import { getSettingsStore } from "../settings/store.ts";

// M11.18: when a key is a shortcut (design "Size, density and access"). The single keys are off
// in text fields and dialogs, while a modifier is held, on key repeat, and by one setting. And
// from the moment somebody is in a request's note until they leave it themselves (M11.59): a
// request can end, and its card go, between two letters of a sentence.

const NOT_TYPED = new Set(["range", "button", "checkbox", "radio", "submit", "reset"]);

/** Marks the header's count of requests, which can take the keyboard back (M11.36). */
export const REQUESTS_BUTTON = "data-requests-button";

/** Marks the field of a request's note. */
export const NOTE_FIELD = "data-note";

let writing = false;
const LEAVING = ["pointerdown", "click", "keydown"] as const;

/** A click outside the note, Tab, or Escape from outside it: the viewer has gone elsewhere. */
function leave(event: Event): void {
  const { target } = event;
  const inNote = target instanceof Element && target.closest(`[${NOTE_FIELD}]`) !== null;
  if (event instanceof KeyboardEvent) {
    if (event.key !== "Tab" && (event.key !== "Escape" || inNote)) return;
  } else if (inNote) return;
  stopWriting();
}

export function startWriting(): void {
  if (writing) return;
  writing = true;
  for (const type of LEAVING) window.addEventListener(type, leave, true);
}

export function stopWriting(): void {
  writing = false;
  for (const type of LEAVING) window.removeEventListener(type, leave, true);
}

/** Whether what is typed now may be meant for a note, wherever the keyboard is. */
export const isWriting = (): boolean => writing;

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
  if (taken || writing || !getSettingsStore().getSnapshot().singleKeys) return null;
  return event.key.toLowerCase();
}
