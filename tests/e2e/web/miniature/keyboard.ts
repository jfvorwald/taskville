// What a person without a mouse has under them: the focused control's name, whether it can be
// told that it is focused, and whether it is on the screen.

import type { Page } from "../playwright.ts";

export interface Stop {
  /** The control's role and name, as the accessibility tree gives them. */
  name: string;
  /** The nearest test id, to tell the parts of the page apart. */
  part: string;
  /** Its outline, shadow or border differs from how it looks without focus. */
  ringed: boolean;
  onScreen: boolean;
}

export async function focused(page: Page): Promise<Stop | undefined> {
  const seen = await page.evaluate(async () => {
    const element = document.activeElement as HTMLElement | null;
    if (element === null || element === document.body) return undefined;
    const look = () => {
      const s = getComputedStyle(element);
      const ring =
        s.outlineStyle === "none" ? "" : `${s.outlineStyle} ${s.outlineWidth} ${s.outlineColor}`;
      return `${ring}|${s.boxShadow}|${s.borderColor}|${s.backgroundColor}`;
    };
    // Some rings are drawn by the app's next render, not by the style sheet alone.
    const drawn = () =>
      new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
    await drawn();
    const lit = look();
    element.blur();
    await drawn();
    const plain = look();
    element.focus({ preventScroll: true });
    await drawn();
    const { left, right, top, bottom, width, height } = element.getBoundingClientRect();
    return {
      part: element.closest<HTMLElement>("[data-testid]")?.dataset.testid ?? "",
      ringed: lit !== plain,
      onScreen:
        width > 0 &&
        height > 0 &&
        left >= 0 &&
        top >= 0 &&
        right <= innerWidth &&
        bottom <= innerHeight,
    };
  });
  if (seen === undefined) return undefined;
  const snapshot = await page.locator(":focus").ariaSnapshot();
  return { ...seen, name: (snapshot.split("\n")[0] ?? "").replace(/^- /, "").replace(/:$/, "") };
}

/** Tabs forward (or back) until the focused control answers to `wanted`, within `most` stops. */
export async function tabTo(
  page: Page,
  wanted: (stop: Stop) => boolean,
  { back = false, most = 30 } = {},
): Promise<Stop[]> {
  const passed: Stop[] = [];
  for (let presses = 0; presses < most; presses += 1) {
    await page.keyboard.press(back ? "Shift+Tab" : "Tab");
    const stop = await focused(page);
    if (stop === undefined) continue;
    passed.push(stop);
    if (wanted(stop)) return passed;
  }
  throw new Error(`not reached: ${passed.map((s) => s.name).join(" / ")}`);
}
