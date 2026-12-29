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
 * The gradient as drawn is judged by `written`, from the pixels.
 * What is written straight on the city (place signs, header) is then judged against the page
 * behind it, not against the drawing: `written` below judges it against the drawing.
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

/** `requests`: how many are open, so that one is missed that is not drawn, or should not be. */
export async function measure(page: Page, requests: number): Promise<Faults> {
  const seen = await labels(page);
  const asked = seen.filter((s) => s.request);
  const hidden = asked.filter((s) => s.hidden !== null).map((s) => `${s.name}: ${s.hidden}`);
  if (asked.length !== requests) hidden.push(`${asked.length} of ${requests} requests are drawn`);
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
  // Both: a light the client did not take would have the theme's other light measured twice.
  await page.waitForFunction(
    ([id, mode]) => {
      const worn = document.documentElement.dataset;
      return worn.theme === id && worn.mode === mode;
    },
    [theme, dayNight] as const,
    { timeout: 15_000 },
  );
  // The light and the cards' places follow over the next frames.
  await page.waitForTimeout(600);
}

/**
 * Text written straight on the city has no box for axe to read it against, so its ground is taken
 * from the screen's pixels: its glyphs are found by painting them black and then white, and what
 * is behind them by not painting them (a halo stays). Nine in ten of those pixels reach `ratio`.
 * The ink is as strong as the text's own opacity and every one it inherits leave it.
 */
export async function written(page: Page, selector: string) {
  const texts = await page.evaluate((selector) => {
    const read = [...document.querySelectorAll<HTMLElement>(selector)].filter(
      (e) =>
        e.checkVisibility({ opacityProperty: true, visibilityProperty: true }) &&
        // Words for a screen reader alone are in a box of a pixel.
        e.getBoundingClientRect().width > 2 &&
        [...e.childNodes].some((n) => n.nodeType === Node.TEXT_NODE && n.textContent?.trim()),
    );
    return read.map((element) => {
      element.dataset.written = "";
      const { fontSize, fontWeight, webkitTextFillColor: color } = getComputedStyle(element);
      const size = Number.parseFloat(fontSize);
      const least = size >= 24 || (size >= 18.66 && Number(fontWeight) >= 700) ? 3 : 4.5;
      const name = element.textContent?.trim().slice(0, 60) ?? "";
      let opacity = 1;
      for (let at: Element | null = element; at; at = at.parentElement) {
        opacity *= Number(getComputedStyle(at).opacity);
      }
      const box = element.getBoundingClientRect().toJSON() as DOMRect;
      return { name, color, least, opacity, box };
    });
  }, selector);
  const sheet = await page.evaluateHandle(() => {
    const made = new CSSStyleSheet();
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, made];
    return made;
  });
  const shots: string[] = [];
  for (const fill of ["#000", "#fff", "transparent"]) {
    const rule = `[data-written] { -webkit-text-fill-color: ${fill} !important; transition: none !important; }`;
    await sheet.evaluate((made, rule) => made.replaceSync(rule), rule);
    shots.push((await page.screenshot()).toString("base64"));
  }
  await sheet.evaluate((made) => made.replaceSync(""));
  return page.evaluate(
    async ({ texts, shots }) => {
      const context = new OffscreenCanvas(innerWidth, innerHeight).getContext("2d", {
        willReadFrequently: true,
      }) as OffscreenCanvasRenderingContext2D;
      const pixels: Uint8ClampedArray[] = [];
      for (const png of shots) {
        const bytes = Uint8Array.from(atob(png), (c) => c.charCodeAt(0));
        context.drawImage(await createImageBitmap(new Blob([bytes], { type: "image/png" })), 0, 0);
        pixels.push(context.getImageData(0, 0, innerWidth, innerHeight).data);
      }
      const [black, white, bare] = pixels as [
        Uint8ClampedArray,
        Uint8ClampedArray,
        Uint8ClampedArray,
      ];
      const light = (rgb: number[]) =>
        [0.2126, 0.7152, 0.0722].reduce((sum, part, i) => {
          const c = (rgb[i] as number) / 255;
          return sum + part * (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
        }, 0.05);
      return texts.map(({ name, color, least, opacity, box }) => {
        context.clearRect(0, 0, 1, 1);
        context.fillStyle = color;
        context.fillRect(0, 0, 1, 1);
        const [r = 0, g = 0, b = 0, a = 0] = context.getImageData(0, 0, 1, 1).data;
        const strong = (a / 255) * opacity;
        const found: number[] = [];
        for (let y = Math.max(0, Math.floor(box.top)); y < box.bottom; y++) {
          for (let x = Math.max(0, Math.floor(box.left)); x < box.right; x++) {
            const at = (y * innerWidth + x) * 4;
            // Half covered or more, however faint the whole is.
            if ((white[at + 1] ?? 0) - (black[at + 1] ?? 0) < 128 * opacity) continue;
            const ground = [bare[at] ?? 0, bare[at + 1] ?? 0, bare[at + 2] ?? 0];
            const ink = [r, g, b].map((c, i) => c * strong + (ground[i] ?? 0) * (1 - strong));
            const [one, two] = [light(ink), light(ground)];
            found.push(Math.max(one, two) / Math.min(one, two));
          }
        }
        found.sort((one, two) => one - two);
        // No pixel of it found: nothing could be said, which is not a pass.
        return { name, least, ratio: found[Math.floor(found.length / 10)] ?? 0 };
      });
    },
    { texts, shots },
  );
}
