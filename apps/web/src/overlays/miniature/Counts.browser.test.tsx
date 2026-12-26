import { afterEach, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";
import { AgentLabels, agentAnchorId } from "../../city/movement/AgentLabels.tsx";
import { movementLabels } from "../../city/movement/labels.ts";
import { movementLineCounts } from "../../city/movement/lineCounts.ts";
import { AgentList } from "../agent-list/AgentList.tsx";
import { drawer } from "../agent-list/drawer.ts";
import { createAnchorSource } from "../host/anchors.ts";
import type { OverlayProps } from "../host/types.ts";
import "../../styles/tokens.css";

// M11.18: the waiting lines' counts (M11.24) among the names, over flat synthetic anchors.

const WAIT = { timeout: 10_000 };
vi.setConfig({ testTimeout: 60_000 });

/** A flat view, 20 px to the meter, the world's origin in the middle. */
function flat(width: number, height: number) {
  const anchors = createAnchorSource();
  const [sx, sy] = [40 / width, 40 / height];
  anchors.setProjection([sx, 0, 0, 0, 0, sy, 0, 0, 0, -sy, 0.001, 0, 0, 0, 0, 1], {
    width,
    height,
  });
  return anchors;
}

const row = (id: string) => ({
  id,
  name: id,
  status: "Waiting to test",
  onTheWay: false,
  state: "waiting" as const,
  urgent: false,
});

let view: Awaited<ReturnType<typeof render>> | undefined;
const size = { width: window.innerWidth, height: window.innerHeight };
afterEach(async () => {
  await view?.unmount();
  view = undefined;
  movementLabels.set([]);
  movementLineCounts.set([]);
  drawer.set(false);
  await page.viewport(size.width, size.height);
});

async function stage(width: number, height: number, covered = false) {
  await page.viewport(width, height);
  const anchors = flat(width, height);
  // One drawn at a desk, two left to the count.
  anchors.setAnchor(agentAnchorId("desk"), [-6, 4.4, 0]);
  movementLabels.set([row("desk"), row("w1"), row("w2")]);
  movementLineCounts.set([{ area: "test_lab", count: 2, ids: ["w1", "w2"], x: 4, y: 0, z: 2 }]);
  const props = {
    anchors,
    mode: "live",
    selection: { selectedId: null, select: () => {} },
  } as unknown as OverlayProps;
  view = await render(
    <div data-testid="overlay-root" style={{ position: "relative", width, height }}>
      {covered && (
        <div data-slot="header">
          <div style={{ position: "absolute", inset: 0, background: "#000" }} />
        </div>
      )}
      <AgentLabels {...props} />
      <AgentList {...props} />
    </div>,
  );
  return { anchors, at: { x: width / 2 + 80, y: height / 2 + 40 } };
}

const count = () => document.querySelector<HTMLButtonElement>('[data-testid="line-count"]');
const named = () =>
  [...document.querySelectorAll<HTMLElement>('[data-testid="agent-label"]')].map(
    (card) => card.dataset.agentId,
  );
const listed = () => document.activeElement?.closest('[data-testid="agent-list"]') ?? null;

it("counts every line in one button below the desktop size, and it opens the list", async () => {
  await stage(1000, 700);
  movementLineCounts.set([
    { area: "test_lab", count: 2, ids: ["w1", "w2"], x: 4, y: 0, z: 2 },
    { area: "archives", count: 3, ids: ["w3", "w4", "w5"], x: 4, y: 0, z: 2 },
  ]);
  const counted = () => [...document.querySelectorAll('[data-testid="line-count"]')];
  await vi.waitFor(
    () => expect(counted().map((each) => each.textContent)).toEqual(["+5 waiting"]),
    WAIT,
  );
  const box = (count() as HTMLElement).getBoundingClientRect();
  expect(box.height).toBeGreaterThanOrEqual(44);
  expect(box.width).toBeGreaterThanOrEqual(44);
  count()?.focus();
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => expect(listed()).not.toBeNull(), WAIT);
  movementLineCounts.set([]);
  await vi.waitFor(() => expect(count()).toBeNull(), WAIT);
});

for (const [width, height] of [[1440, 900]] as const) {
  it(`draws "+N waiting" at its place and opens the list at ${width} px`, async () => {
    const { at } = await stage(width, height);
    await vi.waitFor(() => expect(count()?.textContent).toBe("+2 waiting"), WAIT);
    await vi.waitFor(() => expect(named()).toEqual(["desk"]), WAIT);
    // Counted people get nothing of their own: no card and no entry in the overflow row.
    expect(document.querySelector('[data-testid="miniature-overflow"]')).toBeNull();
    const box = (count() as HTMLElement).getBoundingClientRect();
    expect(box.height).toBeGreaterThanOrEqual(44);
    expect(box.width).toBeGreaterThanOrEqual(44);
    await vi.waitFor(() => {
      const now = (count() as HTMLElement).getBoundingClientRect();
      expect(Math.abs(now.left + now.width / 2 - at.x)).toBeLessThanOrEqual(2);
      expect(Math.abs(now.top + now.height / 2 - at.y)).toBeLessThanOrEqual(2);
    }, WAIT);
    count()?.focus();
    await userEvent.keyboard("{Enter}");
    await vi.waitFor(() => expect(listed()).not.toBeNull(), WAIT);
    movementLineCounts.set([]);
    await vi.waitFor(() => expect(count()).toBeNull(), WAIT);
  });
}

it("names whom a count holds in the row while its place is out of view", async () => {
  await stage(1440, 900);
  await vi.waitFor(() => expect(count()?.textContent).toBe("+2 waiting"), WAIT);
  const line = { area: "test_lab", count: 2, ids: ["w1", "w2"], y: 0, z: 2 } as const;
  const rowed = () =>
    [...document.querySelectorAll<HTMLElement>("[data-overflow-id]")].map(
      (each) => each.dataset.overflowId,
    );
  const seen = () => getComputedStyle(count() as HTMLElement).visibility === "visible";
  // The camera moved: the line stands to the right of the window.
  movementLineCounts.set([{ ...line, x: 400 }]);
  await vi.waitFor(() => expect(rowed()).toEqual(["w1", "w2"]), WAIT);
  expect(seen()).toBe(false);
  const list = () => document.querySelector('[data-testid="miniature-overflow-list"]');
  document.querySelector<HTMLElement>('[data-testid="miniature-overflow"]')?.click();
  await vi.waitFor(() => expect(list()).not.toBeNull(), WAIT);
  movementLineCounts.set([{ ...line, x: 4 }]);
  await vi.waitFor(() => expect(rowed()).toEqual([]), WAIT);
  expect(seen()).toBe(true);
  // Out of view again is another occasion: the list waits to be asked for.
  movementLineCounts.set([{ ...line, x: 400 }]);
  await vi.waitFor(() => expect(rowed()).toEqual(["w1", "w2"]), WAIT);
  expect(list()).toBeNull();
});

it("shows the count at its place even where there is no free room for it", async () => {
  const { at } = await stage(1440, 900, true);
  await vi.waitFor(() => {
    const box = (count() as HTMLElement).getBoundingClientRect();
    expect(Math.abs(box.left + box.width / 2 - at.x)).toBeLessThanOrEqual(2);
    expect(Math.abs(box.top + box.height / 2 - at.y)).toBeLessThanOrEqual(2);
  }, WAIT);
});
