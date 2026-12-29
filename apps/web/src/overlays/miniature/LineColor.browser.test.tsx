import { afterEach, expect, it } from "vitest";
import { render } from "vitest-browser-react";
import { PROJECT_HUES, presentProjects } from "../../city/agents/identity.ts";
import { themeController } from "../../themes/core/index.ts";
import { CardLine } from "./faces.tsx";
import type { Card, CardRequest } from "./model.ts";
import "../../styles/tokens.css";

// M11.52: a card's line is read against its casing, which must not let the city through: what the
// line passes over differs from step to step. All data is synthetic.

const before = themeController.store.getState();
let detach: (() => void) | undefined;
afterEach(() => {
  detach?.();
  themeController.setTheme(before.themeId);
  themeController.setMode(before.mode);
});

type Rgb = readonly [number, number, number];
const paint = document.createElement("canvas").getContext("2d", { willReadFrequently: true });

/** `color` as it looks at this opacity over `ground`. */
function seen(color: string, opacity: number, ground: string): Rgb {
  if (paint === null) throw new Error("no 2d canvas");
  paint.globalAlpha = 1;
  paint.fillStyle = ground;
  paint.fillRect(0, 0, 1, 1);
  paint.globalAlpha = opacity;
  paint.fillStyle = color;
  paint.fillRect(0, 0, 1, 1);
  const [r = 0, g = 0, b = 0] = paint.getImageData(0, 0, 1, 1).data;
  return [r, g, b];
}

function ratio(a: Rgb, b: Rgb): number {
  const light = (rgb: Rgb) => {
    const [r, g, b_] = rgb.map((c) =>
      c / 255 <= 0.04045 ? c / 255 / 12.92 : ((c / 255 + 0.055) / 1.055) ** 2.4,
    ) as [number, number, number];
    return 0.2126 * r + 0.7152 * g + 0.0722 * b_;
  };
  const [x, y] = [light(a), light(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

it("reads 3 to 1 in every project's color and theme, by day and night, over any ground", async () => {
  const projects = PROJECT_HUES.map((_, i) => `line-${i}`);
  presentProjects(projects);
  const cards = projects.flatMap((projectId) =>
    [undefined, {} as CardRequest].map(
      (request, i) =>
        ({
          key: `${projectId}-${i}`,
          agentId: "a",
          projectId,
          ...(request && { request }),
        }) as Card,
    ),
  );
  detach = themeController.attach(document.documentElement);
  const { container } = await render(
    <svg>
      <title>Lines</title>
      {cards.map((card) => (
        <CardLine key={card.key} card={card} lit={false} />
      ))}
    </svg>,
  );
  const faint: string[] = [];
  let strokes = new Set<string>();
  for (const theme of themeController.themes) {
    for (const mode of ["day", "night"] as const) {
      themeController.setTheme(theme.id);
      themeController.setMode(mode);
      strokes = new Set();
      for (const group of container.querySelectorAll("g")) {
        const [casing, stroke] = [...group.querySelectorAll("line")].map((l) =>
          getComputedStyle(l),
        );
        if (casing === undefined || stroke === undefined) throw new Error("no line");
        strokes.add(stroke.stroke);
        for (const ground of ["black", "white"]) {
          const under = seen(casing.stroke, Number(casing.opacity), ground);
          const read = ratio(seen(stroke.stroke, Number(stroke.opacity), ground), under);
          if (read < 3) {
            faint.push(
              `${theme.id} ${mode} ${group.dataset.line} on ${ground}: ${read.toFixed(2)}`,
            );
          }
        }
      }
    }
  }
  // Every project's own color, and the request's.
  expect(strokes.size).toBe(PROJECT_HUES.length + 1);
  expect(faint).toEqual([]);
});
