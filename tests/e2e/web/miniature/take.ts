// A picture is of its moment or it is not kept.

import type { Page } from "../playwright.ts";

export interface Due {
  /** Seconds from the opening before which it is not begun. */
  from: number;
  /** The latest second at which it may still be begun. */
  late: number;
  /** The second by which it has to be done: something else is on the screen after. */
  until: number;
}

/**
 * Takes the picture with `shoot` once the screen shows what it must (`missing` says what it does
 * not yet, or null) and gives it back. It throws, so that nothing is saved under the name, when
 * the moment is missed.
 */
export async function take(
  shoot: () => Promise<Buffer>,
  missing: () => Promise<string | null>,
  now: () => number,
  { from, late, until }: Due,
): Promise<Buffer> {
  const wait = () => new Promise((done) => setTimeout(done, 50));
  const missed = (why: string) => new Error(`${why} (at ${now().toFixed(1)} s, due ${from} s)`);
  while (now() < from) await wait();
  for (let lacks = await missing(); ; lacks = await missing()) {
    if (now() > late) throw missed(lacks === null ? "too late" : `never showed: ${lacks}`);
    if (lacks === null) break;
    await wait();
  }
  const picture = await shoot();
  const lacks = await missing();
  if (lacks !== null) throw missed(`changed: ${lacks}`);
  if (now() > until) throw missed("too late");
  return picture;
}

export interface Need {
  selector: string;
  /** How many of them are seen whole: inside the window and inside what clips them. */
  count?: number;
  /** One of them reads this. */
  text?: RegExp;
  /** None of them reads this. */
  none?: RegExp;
}

/** What of `needs` the page does not show, or null. */
export async function missing(page: Page, needs: readonly Need[]): Promise<string | null> {
  for (const { selector, count, text, none } of needs) {
    const seen = await page.locator(selector).evaluateAll((elements) =>
      elements
        .filter((e) => {
          if (!e.checkVisibility({ visibilityProperty: true })) return false;
          const { left, top, right, bottom } = e.getBoundingClientRect();
          let whole = left >= -1 && top >= -1 && right <= innerWidth + 1;
          whole &&= bottom <= innerHeight + 1;
          for (let box = e.parentElement; box && box !== document.body; box = box.parentElement) {
            const { overflowX, overflowY } = getComputedStyle(box);
            const around = box.getBoundingClientRect();
            if (overflowX !== "visible") {
              whole &&= left >= around.left - 1 && right <= around.right + 1;
            }
            if (overflowY !== "visible") {
              whole &&= top >= around.top - 1 && bottom <= around.bottom + 1;
            }
          }
          return whole;
        })
        // biome-ignore lint/performance/useDomNodeTextContent: the words a person can see, not the markup's
        .map((e) => (e as HTMLElement).innerText.replace(/\s+/g, " ")),
    );
    if (count !== undefined && seen.length !== count) {
      return `${seen.length} of ${count} ${selector}`;
    }
    if (text !== undefined && !seen.some((said) => text.test(said))) {
      return `${text} in ${selector}`;
    }
    if (none !== undefined && seen.some((said) => none.test(said))) {
      return `${none} still in ${selector}`;
    }
  }
  return null;
}
