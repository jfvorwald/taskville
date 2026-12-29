import type { RefCallback } from "react";
import type { Measured } from "./frame.ts";
import type { Asker } from "./marks.ts";
import { markPlaces } from "./marks.ts";
import styles from "./miniature.module.css";
import type { Person } from "./reserved.ts";

// M11.39: the numbers as drawn. The frame puts each where its robot is, so one is rendered again
// only when its number changes. A card says the same already, so a screen reader hears none.

const UNPLACED = { visibility: "hidden" } as const;

export function Marks({
  asking,
  watch,
}: {
  asking: readonly Asker[];
  /** Told of each number, so that one that changes its size is measured again. */
  watch: RefCallback<HTMLElement>;
}) {
  return asking.map(({ agentId, number, many }) => (
    <span
      key={agentId}
      ref={watch}
      className={styles.askMark}
      style={UNPLACED}
      aria-hidden="true"
      data-testid="need-mark"
      data-mark={agentId}
    >
      {number}
      {many !== undefined && <span className={styles.askMany}>{`×${many}`}</span>}
    </span>
  ));
}

/**
 * Puts each number drawn in `layer` by its robot, and says what each takes of the screen. Their
 * size is read once and kept in `held` while the numbers and nothing beside them change.
 */
export function writeMarks(
  layer: Element,
  asking: readonly Asker[],
  people: ReadonlyMap<string, Person>,
  view: { readonly width: number; readonly height: number },
  held: Measured,
): ReturnType<typeof markPlaces> {
  const drawn = [...layer.querySelectorAll<HTMLElement>("[data-mark]")];
  const of = JSON.stringify(drawn.map((mark) => [mark.dataset.mark, mark.textContent]));
  if (held.mark?.of !== of) {
    held.mark = {
      of,
      each: new Map(
        drawn.map((mark) => [
          mark.dataset.mark as string,
          { width: mark.offsetWidth, height: mark.offsetHeight },
        ]),
      ),
    };
  }
  const places = markPlaces(people, asking, held.mark.each, view);
  for (const mark of drawn) {
    const at = places.get(mark.dataset.mark as string);
    mark.style.visibility = at === undefined ? "hidden" : "visible";
    if (at !== undefined) mark.style.transform = `translate(${at.left}px, ${at.top}px)`;
  }
  return places;
}
