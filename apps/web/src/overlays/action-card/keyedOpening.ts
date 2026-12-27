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

let count = 0;
const cards = new Set<() => void>();

// Another choice, or the same one said again in a recording's IDs, is not what was asked for.
selectionStore.subscribe(() => {
  askedAt = undefined;
});
selectionStore.onAsk(() => {
  if (!byKey) return;
  askedAt = performance.now();
  count += 1;
  for (const changed of [...cards]) changed();
});

/** How often a key has asked, for a card that is up already to look again. */
export const keyedOpenings = {
  subscribe(changed: () => void) {
    cards.add(changed);
    return () => {
      cards.delete(changed);
    };
  },
  getSnapshot: () => count,
};

/** True once, for the card that shows what a key has just asked for. */
export function takeKeyedOpening(): boolean {
  const asked = askedAt;
  askedAt = undefined;
  return asked !== undefined && performance.now() - asked < COMES_WITHIN_MS;
}
