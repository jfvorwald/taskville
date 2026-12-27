// What is on the screen, measured: whether every open request is there to be read, whether one
// label lies over another, and whether the text has AA contrast.

import AxeBuilder from "../../../../apps/web/node_modules/@axe-core/playwright/dist/index.mjs";
import { overlaps, type Rect } from "../../../../apps/web/src/overlays/miniature/layout.ts";
import type { Page } from "../playwright.ts";
import { SETTING } from "./page.ts";

export interface Faults {
  /** Requests not there to be read: missing, off the window, or with something over them. */
  hidden: string[];
  /** Requests with words cut off. */
  cut: string[];
  /** Two labels over each other. */
  overlapping: string[];
  /** Text below AA, as axe measures it. */
  contrast: string[];
  /** How many elements axe could not judge, mostly text over the drawn city. */
  unjudged: number;
}

interface Seen {
  name: string;
  request: boolean;
  box: Rect;
  hidden: string | null;
  cut: string | null;
}

/** Every label a person reads over the city: the cards, the place signs and the recent line. */
function labels(page: Page): Promise<Seen[]> {
  return page.evaluate(() => {
    const PLACES = ["Dispatch", "Workshop", "Test Lab", "Review", "Archives", "Security"];
    const cards = [
      ...document.querySelectorAll<HTMLElement>(
        '[data-testid="agent-label"], [data-request], [data-testid="recent-line"], [data-testid="line-count"]',
      ),
    ];
    const signs = [
      ...document.querySelectorAll<HTMLElement>('[data-testid="scene-root"] span'),
    ].filter((e) => PLACES.includes(e.textContent?.trim() ?? "") && !e.closest("button"));
    return [...new Set([...cards, ...signs])]
      .filter((e) => e.checkVisibility({ opacityProperty: true, visibilityProperty: true }))
      .map((element) => {
        const { left, top, right, bottom } = element.getBoundingClientRect();
        // biome-ignore lint/performance/useDomNodeTextContent: the words a person can see, not the markup's
        const name = element.innerText.replace(/\s+/g, " ").trim().slice(0, 60);
        const inside = left >= 0 && top >= 0 && right <= innerWidth && bottom <= innerHeight;
        // Its middle and near each corner: whatever answers there is what is seen there.
        const spots: [number, number][] = [
          [0.5, 0.5],
          [0.08, 0.15],
          [0.92, 0.15],
          [0.08, 0.85],
          [0.92, 0.85],
        ];
        const over = spots
          .map(([x, y]) =>
            document.elementFromPoint(left + (right - left) * x, top + (bottom - top) * y),
          )
          .find((hit) => hit !== null && !element.contains(hit));
        // What takes no pointer is never hit, so nothing can be said of what is over it.
        const through = getComputedStyle(element).pointerEvents === "none";
        const hidden = !inside
          ? "outside the window"
          : over && !through
            ? `under ${over.closest<HTMLElement>("[data-testid]")?.dataset.testid ?? over.tagName}`
            : null;
        const cut = [element, ...element.querySelectorAll<HTMLElement>("*")].find((part) => {
          const style = getComputedStyle(part);
          const clips = (value: string) => value === "hidden" || value === "clip";
          // Words for a screen reader alone are in a box of a pixel: nobody is meant to see them.
          if (part.clientWidth <= 1 || part.clientHeight <= 1) return false;
          return (
            (clips(style.overflowX) && part.scrollWidth > part.clientWidth + 1) ||
            (clips(style.overflowY) && part.scrollHeight > part.clientHeight + 1)
          );
        });
        return {
          name,
          request: element.hasAttribute("data-request"),
          box: { left, top, right, bottom },
          hidden,
          // biome-ignore lint/performance/useDomNodeTextContent: the words a person can see, not the markup's
          cut: cut ? (cut.innerText ?? "").slice(0, 60) : null,
        };
      });
  });
}

/**
 * axe can judge no card with the city drawn under it, with a see-through layer as large as the
 * window over it, nor a request's card with its sheen. While it looks, the drawing (canvas and
 * pointer lines, no text) is taken away; so is the box of each such layer, its words kept; and so
 * is the sheen, which leaves the plain amber: the darker end, so the worse one for its dark ink.
 * What is written straight on the city (place signs, header) is then judged against the page
 * behind it, not against the drawing.
 */
async function contrast(page: Page) {
  const restore = await page.evaluateHandle(() => {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(`
      canvas, svg[aria-hidden="true"] { display: none !important; }
      [data-request] { background-image: none !important; }`);
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
    const cards = [...document.querySelectorAll('[data-testid="agent-label"], [data-request]')];
    const layers = [...document.querySelectorAll<HTMLElement>("body div")].filter((layer) => {
      const style = getComputedStyle(layer);
      const { width, height } = layer.getBoundingClientRect();
      return (
        style.pointerEvents === "none" &&
        style.backgroundColor === "rgba(0, 0, 0, 0)" &&
        style.backgroundImage === "none" &&
        width >= innerWidth * 0.9 &&
        height >= innerHeight * 0.9 &&
        !cards.some((card) => layer.contains(card))
      );
    });
    const boxed = layers.map((layer) => [layer, layer.style.display] as const);
    for (const layer of layers) layer.style.display = "contents";
    return () => {
      for (const [layer, display] of boxed) layer.style.display = display;
      document.adoptedStyleSheets = document.adoptedStyleSheets.filter((other) => other !== sheet);
    };
  });
  try {
    // The city has no frames, so axe need not open a page of its own to add them up.
    return await new AxeBuilder({ page }).setLegacyMode().withRules(["color-contrast"]).analyze();
  } finally {
    await restore.evaluate((undo) => undo());
  }
}

/** `requests`: how many are open, so that one that is not drawn at all is missed. */
export async function measure(page: Page, requests: number): Promise<Faults> {
  const seen = await labels(page);
  const asked = seen.filter((s) => s.request);
  const hidden = asked.filter((s) => s.hidden !== null).map((s) => `${s.name}: ${s.hidden}`);
  if (asked.length < requests) hidden.push(`${asked.length} of ${requests} requests are drawn`);
  const overlapping = seen.flatMap((a, i) =>
    seen
      .slice(i + 1)
      .filter((b) => overlaps(a.box, b.box, 0))
      .map((b) => `${a.name} / ${b.name}`),
  );
  const axe = await contrast(page);
  interface Judged {
    help: string;
    nodes: { target: unknown; any: { message: string }[] }[];
  }
  const violations: Judged[] = axe.violations;
  const incomplete: Judged[] = axe.incomplete;
  return {
    hidden,
    cut: asked.filter((s) => s.cut !== null).map((s) => `${s.name}: ${s.cut}`),
    overlapping,
    contrast: violations.flatMap((v) =>
      v.nodes.map((n) => `${String(n.target)}: ${n.any[0]?.message ?? v.help}`),
    ),
    unjudged: incomplete.reduce((sum, v) => sum + v.nodes.length, 0),
  };
}

export const THEMES = ["cyberpunk", "aero", "solarpunk", "steampunk"] as const;
export const LOOKS = THEMES.flatMap((theme) =>
  (["day", "night"] as const).map((dayNight) => ({ theme, dayNight })),
);

/** Changes theme and light as another tab of the same browser would, and waits to see it. */
export async function wear(page: Page, theme: string, dayNight: string): Promise<void> {
  await page.evaluate(
    ([prefix, chosen]) => {
      for (const [key, value] of Object.entries(chosen as Record<string, string>)) {
        const name = `${prefix}${key}`;
        localStorage.setItem(name, JSON.stringify(value));
        window.dispatchEvent(
          new StorageEvent("storage", {
            key: name,
            newValue: JSON.stringify(value),
            storageArea: localStorage,
          }),
        );
      }
    },
    [SETTING, { theme, dayNight }] as const,
  );
  await page.waitForFunction((id) => document.documentElement.dataset.theme === id, theme);
  // The light and the cards' places follow over the next frames.
  await page.waitForTimeout(600);
}
