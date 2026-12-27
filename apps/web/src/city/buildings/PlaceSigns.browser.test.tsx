import { Canvas } from "@react-three/fiber";
import { afterEach, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";
import { worldAnchors } from "../../overlays/host/index.ts";
import { CITY_LAYOUT } from "../layout/index.ts";
import { agentAnchorId } from "../movement/anchorId.ts";
import { movementLabels } from "../movement/labels.ts";
import { CityCamera } from "./CityCamera.tsx";
import { PlaceSigns } from "./PlaceSigns.tsx";

// M11.18: the signs are placed by who waits at Security, which is looked at as anchors move.

const ids = Array.from({ length: 12 }, (_, i) => `a${i}`);

afterEach(() => {
  vi.restoreAllMocks();
  for (const id of ids) worldAnchors.removeAnchor(agentAnchorId(id));
});

it("looks at the line once for a frame's moved anchors, not once for each", async () => {
  await render(
    <div style={{ width: 800, height: 600 }}>
      <Canvas orthographic>
        <PlaceSigns layout={CITY_LAYOUT} />
      </Canvas>
    </div>,
  );
  await vi.waitFor(() => expect(document.querySelector("[data-place-sign]")).not.toBeNull());
  // The mount's own frames are over before anything is counted.
  await new Promise((done) => setTimeout(done, 300));
  const looked = vi.spyOn(movementLabels, "getSnapshot");
  for (const [i, id] of ids.entries()) worldAnchors.setAnchor(agentAnchorId(id), [i, 4, 1]);
  await new Promise((done) => setTimeout(done, 0));
  expect(looked).toHaveBeenCalledOnce();
});

it("writes a place's name on the city without a box, after a small dot", async () => {
  const root = document.documentElement.style;
  root.setProperty("--tv-surface", "#17263b");
  root.setProperty("--tv-text", "#d8e6ff");
  try {
    await render(
      <div style={{ width: 800, height: 600 }}>
        <Canvas orthographic>
          <PlaceSigns layout={CITY_LAYOUT} />
        </Canvas>
      </div>,
    );
    await vi.waitFor(() => expect(document.querySelector("[data-place-sign]")).not.toBeNull());
    const sign = document.querySelector<HTMLElement>("[data-place-sign]") as HTMLElement;
    const style = getComputedStyle(sign);
    expect(style.backgroundColor).toBe("rgba(0, 0, 0, 0)");
    expect(style.borderTopStyle).toBe("none");
    // The words keep a halo of the surface color, so that they read over any part of the city.
    expect(style.textShadow).toContain("rgb(23, 38, 59)");
    const dot = getComputedStyle(sign, "::before");
    expect(dot.content).toBe('""');
    expect(dot.borderRadius).toBe("50%");
    expect(Number.parseFloat(dot.width)).toBeGreaterThanOrEqual(4);
    // Inside the sign's own padding: a sign at the city's left edge keeps its dot, and the words
    // stay where they were.
    const at = Number.parseFloat(dot.left);
    expect(at).toBeGreaterThanOrEqual(0);
    // With air between the dot and the name (M11.30).
    expect(
      Number.parseFloat(style.paddingLeft) - at - Number.parseFloat(dot.width),
    ).toBeGreaterThanOrEqual(6);
  } finally {
    root.removeProperty("--tv-surface");
    root.removeProperty("--tv-text");
  }
});

// M11.40: it went to the side of its roof for a clash of half a pixel, onto a request's place.
it("keeps a name above its roof when its letters are a little wider", async () => {
  await render(
    <div style={{ width: 1440, height: 900 }}>
      <Canvas orthographic>
        <CityCamera layout={CITY_LAYOUT} />
        <PlaceSigns layout={CITY_LAYOUT} />
      </Canvas>
    </div>,
  );
  const sign = () => document.querySelector('[data-place-sign="archives"]') as HTMLElement;
  await vi.waitFor(() => expect(sign()?.style.left).toBeTruthy());
  const at = async (width: number) => {
    sign().style.boxSizing = "border-box";
    sign().style.width = `${width}px`;
    // The observer tells the new size, and the next frame places the signs.
    await new Promise((done) => setTimeout(done, 200));
    expect(sign().hidden).toBe(false);
    return sign().getBoundingClientRect();
  };
  const before = await at(80);
  for (const width of [84, 88, 92, 96]) {
    const box = await at(width);
    expect(box.width).toBeCloseTo(width, 0);
    expect(box.bottom, `${width}`).toBeCloseTo(before.bottom, 0);
    expect(Math.abs(box.left - before.left), `${width}`).toBeLessThanOrEqual(24);
  }
});
