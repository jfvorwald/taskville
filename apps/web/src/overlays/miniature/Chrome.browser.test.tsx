import { expect, it } from "vitest";
import { chrome } from "./reserved.ts";

// M11.30 (#621): what a card in the city must keep off.

it("keeps off History's time, which hangs under the header's own box", () => {
  const root = document.createElement("div");
  root.style.cssText = "position: fixed; inset: 0;";
  root.innerHTML = `
    <div data-testid="overlay-root">
      <div data-slot="header">
        <div style="position: absolute; top: 16px; left: 0; width: 600px; height: 44px; background: #123">
          <div data-history-bar>
            <span style="position: absolute; top: 90px; left: 40px; width: 300px; height: 26px">HISTORY</span>
          </div>
        </div>
      </div>
      <div data-layer style="position: absolute; inset: 0"></div>
    </div>`;
  document.body.append(root);
  try {
    const layer = root.querySelector("[data-layer]") as HTMLElement;
    const time = (root.querySelector("span") as HTMLElement).getBoundingClientRect();
    expect(chrome(layer)).toContainEqual({
      left: time.left,
      top: time.top,
      right: time.right,
      bottom: time.bottom,
    });
  } finally {
    root.remove();
  }
});
