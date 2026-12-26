import { afterEach, expect, it } from "vitest";
import styles from "./miniature.module.css";

// M11.30: ordinary work has a quiet edge; a request is the strongest thing on the screen.

afterEach(() => document.body.replaceChildren());

function card(...classes: (string | undefined)[]) {
  const element = document.body.appendChild(document.createElement("button"));
  element.className = classes.join(" ");
  for (const [name, value] of [
    ["--tv-surface", "#17263b"],
    ["--tv-text-muted", "#b8c2db"],
    ["--tv-need-bg", "#ffb657"],
    ["--tv-need-edge", "#ffd594"],
    ["--tv-need-ink", "#0c192f"],
  ] as const)
    element.style.setProperty(name, value);
  return getComputedStyle(element);
}

/** The alpha of a computed color: `rgb()`, `rgba()` or `color(srgb r g b / a)`. */
function alpha(color: string): number {
  const slash = /\/\s*([\d.]+)\)$/.exec(color);
  if (slash) return Number(slash[1]);
  const rgba = /^rgba\((?:[^,]+,){3}\s*([\d.]+)\)$/.exec(color);
  return rgba ? Number(rgba[1]) : 1;
}

it("draws an ordinary card with a faint edge on an opaque surface", () => {
  const style = card(styles.card);
  expect(alpha(style.borderTopColor)).toBeLessThanOrEqual(0.45);
  expect(alpha(style.backgroundColor)).toBe(1);
});

it("draws a request with a solid edge, its own amber and a warm light around it", () => {
  const style = card(styles.card, styles.need);
  expect(alpha(style.borderTopColor)).toBe(1);
  expect(style.borderTopWidth).toBe("2px");
  // Words are judged against the plain amber, whatever sheen lies on it.
  expect(style.backgroundColor).toBe("rgb(255, 182, 87)");
  expect(style.boxShadow).toMatch(/0px 0px 2\dpx/);
});
