// M11.36: under the desktop size the review card is a sheet over the whole reading area. What a
// person sees of it there, and a way to make what opened it go.

import { loadMoment } from "../../../../fixtures/moments/index.ts";
import type { Page } from "../playwright.ts";
import { ingest, ingested } from "./replay.ts";
import type { City } from "./states.ts";

/** A window of a middling width, a phone and a compact one: each under the desktop size. */
export const WINDOWS = [
  { width: 1024, height: 768 },
  { width: 390, height: 844 },
  { width: 480, height: 360 },
];

export interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** The boxes of the cards that are drawn. */
export const cardBoxes = (page: Page): Promise<Box[]> =>
  page.getByTestId("agent-label").evaluateAll((cards) =>
    cards
      .filter((c) => c.getClientRects().length > 0)
      .map((c) => {
        const { left, top, right, bottom } = c.getBoundingClientRect();
        return { left, top, right, bottom };
      }),
  );

/** Where the open sheet lies, and each point in it where something else is on top. */
export const sheet = (page: Page): Promise<Box & { through: string[] }> =>
  page.evaluate(() => {
    const slot = document.querySelector('[data-slot="sidebar"]') as HTMLElement;
    const { left, top, right, bottom } = slot.getBoundingClientRect();
    const through: string[] = [];
    for (let i = 0; i <= 8; i++) {
      for (let j = 0; j <= 8; j++) {
        const x = left + 4 + (i * (right - left - 8)) / 8;
        const y = top + 4 + (j * (bottom - top - 8)) / 8;
        const at = document.elementFromPoint(x, y);
        if (at === null || !slot.contains(at)) {
          const what = at?.closest("[data-testid]")?.getAttribute("data-testid") ?? at?.tagName;
          through.push(`${Math.round(x)},${Math.round(y)}: ${what}`);
        }
      }
    }
    return { left, top, right, bottom, through };
  });

/** Whether the focused control is the topmost thing at its own middle. */
export const uncovered = (page: Page): Promise<boolean> =>
  page.evaluate(() => {
    const focused = document.activeElement as HTMLElement;
    const { x, y, width, height } = focused.getBoundingClientRect();
    const at = document.elementFromPoint(x + width / 2, y + height / 2);
    return at !== null && focused.contains(at);
  });

/** Ends a session of the Everyday moment: its card, and what it asked, go. */
export async function end({ engine, epoch }: City, session: string): Promise<void> {
  const own = ingested(loadMoment("everyday")).find((e) => e.input.sessionId === session);
  if (own === undefined) throw new Error(`no events of ${session}`);
  const input = {
    ...own.input,
    type: "session.ended" as const,
    sourceEventId: `${own.input.sourceEventId}:ended`,
    payload: {},
  };
  await ingest(engine, [{ ...own, atMs: 30_000, input } as typeof own], epoch);
}
