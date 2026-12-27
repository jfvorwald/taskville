import type { Asker } from "./marks.ts";
import { markPlaces } from "./marks.ts";
import styles from "./miniature.module.css";
import type { Person } from "./reserved.ts";

// M11.39: the numbers as drawn. The frame puts each where its robot is, so one is rendered again
// only when its number changes. A card says the same already, so a screen reader hears none.

const UNPLACED = { visibility: "hidden" } as const;

export function Marks({ asking }: { asking: readonly Asker[] }) {
  return asking.map(({ agentId, number }) => (
    <span
      key={agentId}
      className={styles.askMark}
      style={UNPLACED}
      aria-hidden="true"
      data-testid="need-mark"
      data-mark={agentId}
    >
      {number}
    </span>
  ));
}

/** Puts each number drawn in `layer` by its robot, and says what each takes of the screen. */
export function writeMarks(
  layer: Element,
  asking: readonly Asker[],
  people: ReadonlyMap<string, Person>,
  view: { readonly width: number; readonly height: number },
): ReturnType<typeof markPlaces> {
  const drawn = [...layer.querySelectorAll<HTMLElement>("[data-mark]")];
  const size = {
    width: Math.max(0, ...drawn.map((mark) => mark.offsetWidth)),
    height: Math.max(0, ...drawn.map((mark) => mark.offsetHeight)),
  };
  const places = markPlaces(people, asking, size, view);
  for (const mark of drawn) {
    const at = places.get(mark.dataset.mark as string);
    mark.style.visibility = at === undefined ? "hidden" : "visible";
    if (at !== undefined) mark.style.transform = `translate(${at.left}px, ${at.top}px)`;
  }
  return places;
}
