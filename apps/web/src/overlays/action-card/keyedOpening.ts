import { selectionStore } from "../../city/interaction/selection.ts";

// Whether a key asked for the request that is about to show, so that its card can take the keyboard
// (M11.36). Watched from here, for the card is not there yet when the key is pressed. Only the
// viewer's own asking counts: a request that arrives changes no selection.

/** A card that comes later than this, out of a recording or another project, is left alone. */
const COMES_WITHIN_MS = 5_000;

let byKey = false;
let askedAt: number | undefined;

const last = (key: boolean) => () => {
  byKey = key;
};
window.addEventListener("keydown", last(true), true);
window.addEventListener("pointerdown", last(false), true);
// A button worked by a key, a switch or a screen reader is clicked with no count.
window.addEventListener(
  "click",
  (event) => {
    byKey = event.detail === 0;
  },
  true,
);

selectionStore.subscribe(() => {
  // Going into a recording, or out of it, says the same choice in other IDs.
  if (selectionStore.isRestated()) return;
  const asks = byKey && selectionStore.getRequest() !== undefined;
  askedAt = asks ? performance.now() : undefined;
});

/** True once, for the card that comes up for what a key has just asked for. */
export function takeKeyedOpening(): boolean {
  const asked = askedAt;
  askedAt = undefined;
  return asked !== undefined && performance.now() - asked < COMES_WITHIN_MS;
}
