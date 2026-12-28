import { afterEach, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";
import { AgentLabels, agentAnchorId } from "../../city/movement/AgentLabels.tsx";
import { movementLabels } from "../../city/movement/labels.ts";
import { createAnchorSource } from "../host/anchors.ts";
import type { OverlayProps } from "../host/types.ts";
import * as layout from "./layout.ts";
import { person } from "./reserved.ts";
import "../../styles/tokens.css";

// M11.44: a card that reads as somebody else's because of those who stand moves after a moment,
// and then rests. Flat synthetic anchors, as in the walk tests.

vi.mock("./layout.ts", { spy: true });

const WIDTH = 1440;
const HEIGHT = 900;
const WAIT = { timeout: 10_000 };
vi.setConfig({ testTimeout: 60_000 });

let view: Awaited<ReturnType<typeof render>> | undefined;
const size = { width: window.innerWidth, height: window.innerHeight };
afterEach(async () => {
  await view?.unmount();
  view = undefined;
  movementLabels.set([]);
  vi.mocked(layout.misread).mockReset();
  await page.viewport(size.width, size.height);
});

const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));
const gap = (a: layout.Rect, b: layout.Rect) =>
  Math.hypot(
    Math.max(a.left - b.right, b.left - a.right, 0),
    Math.max(a.top - b.bottom, b.top - a.bottom, 0),
  );

/** The cards alone over a flat view: 20 px to the meter over the ground, 30 to a meter of height. */
async function city(places: Readonly<Record<string, readonly [number, number, number?]>>) {
  await page.viewport(WIDTH, HEIGHT);
  const anchors = createAnchorSource();
  anchors.setProjection(
    [40 / WIDTH, 0, 0, 0, 0, 60 / HEIGHT, 0, 0, 0, -40 / HEIGHT, 0.001, 0, 0, 0, 0, 1],
    { width: WIDTH, height: HEIGHT },
  );
  // A label point 4.4 up is a session's; one under 3.5 is drawn with a helper's smaller box.
  /** The whole city pushed `by` px to the side, everybody with it. */
  const push = (by: number) =>
    anchors.setProjection(
      [
        40 / WIDTH,
        0,
        0,
        0,
        0,
        60 / HEIGHT,
        0,
        0,
        0,
        -40 / HEIGHT,
        0.001,
        0,
        (2 * by) / WIDTH,
        0,
        0,
        1,
      ],
      { width: WIDTH, height: HEIGHT },
    );
  const stand = (id: string, x: number, y: number, up = 4.4) =>
    anchors.setAnchor(agentAnchorId(id), [(x - WIDTH / 2) / 20, up, (y - HEIGHT / 2) / 20]);
  for (const [id, [x, y, up]] of Object.entries(places)) stand(id, x, y, up);
  movementLabels.set(
    Object.keys(places).map((id) => ({
      id,
      name: id,
      status: "Editing",
      onTheWay: false,
      state: "idle",
      urgent: false,
    })),
  );
  const props = { anchors, mode: "live", selection: { selectedId: null, select: () => {} } };
  view = await render(
    <div data-testid="overlay-root" style={{ position: "relative", width: WIDTH, height: HEIGHT }}>
      <AgentLabels {...(props as unknown as OverlayProps)} />
    </div>,
  );
  const root = () => document.querySelector('[data-testid="overlay-root"]') as HTMLElement;
  /** A card's box as the layout means it: from the drawing's corner. */
  const at = (id: string) => {
    const from = root().getBoundingClientRect();
    const box = (
      document.querySelector(`[data-agent-id="${id}"]`) as HTMLElement
    ).getBoundingClientRect();
    return {
      left: Math.round(box.left - from.left),
      top: Math.round(box.top - from.top),
      right: Math.round(box.right - from.left),
      bottom: Math.round(box.bottom - from.top),
    };
  };
  const body = (id: string) => person(anchors, id, false)?.body as layout.Rect;
  await vi.waitFor(
    () =>
      expect(document.querySelectorAll('[data-testid="agent-label"]')).toHaveLength(
        Object.keys(places).length,
      ),
    WAIT,
  );
  // Everybody has stood long enough to have arrived.
  await pause(1500);
  return { stand, at, body, root, push };
}

it("brings a walker's card along from beside one who stays, long before 440 px", async () => {
  const { stand, at, body } = await city({ a1: [700, 500], b1: [1150, 750] });
  const before = at("a1");
  // Beside the card, and further from it than its own robot.
  const half = (body("b1").right - body("b1").left) / 2;
  stand("b1", before.right + 24 + half, before.bottom + 20);
  await pause(3500);
  expect(at("a1")).toEqual(before);
  const from = performance.now();
  let movedAfter: number | undefined;
  for (let step = 1; step <= 50 && movedAfter === undefined; step += 1) {
    stand("a1", 700 - step * 8, 500);
    await pause(100);
    if (at("a1").left !== before.left) movedAfter = performance.now() - from;
  }
  // Still walking, and no sooner than a moment after it began to read as b1's.
  expect(movedAfter).toBeGreaterThanOrEqual(2000);
  expect(gap(at("a1"), body("a1"))).toBeLessThanOrEqual(gap(at("a1"), body("b1")));
});

it("moves nobody's card for one who stands by it only for a moment", async () => {
  const { stand, at, body } = await city({ a1: [700, 500], c1: [1150, 750] });
  const before = at("a1");
  const half = (body("c1").right - body("c1").left) / 2;
  // Nearer to the card than its own robot, and not on it.
  const beside = [before.right + 6 + half, before.bottom + 20] as const;
  stand("c1", ...beside);
  expect(gap(before, body("c1"))).toBeLessThan(gap(before, body("a1")));
  await pause(1500);
  expect(at("a1")).toEqual(before);
  stand("c1", 1150, 750);
  await pause(2500);
  expect(at("a1")).toEqual(before);
  // Who stays there does move it.
  stand("c1", ...beside);
  await vi.waitFor(() => expect(at("a1")).not.toEqual(before), { timeout: 6_000 });
});

it("still knows who walks while the city is pushed, and takes nobody else for one", async () => {
  const { stand, body, push } = await city({ a1: [700, 500], b1: [1150, 750] });
  stand("a1", 688, 500);
  await pause(150);
  stand("a1", 676, 500);
  await pause(150);
  const placing = vi.mocked(layout.layoutCards);
  placing.mockClear();
  push(20);
  await vi.waitFor(() => expect(placing).toHaveBeenCalled(), { timeout: 1_000, interval: 10 });
  expect(placing.mock.calls[0]?.[0].walking).toEqual([body("a1")]);
});

it("takes whoever has stopped for a walker no longer, though the city is still pushed", async () => {
  const { stand, push } = await city({ a1: [700, 500] });
  stand("a1", 688, 500);
  await pause(150);
  stand("a1", 676, 500);
  await pause(150);
  const placing = vi.mocked(layout.layoutCards);
  // Their last step was before the city began to move, and it goes on moving.
  for (let step = 1; step <= 12; step += 1) {
    push(step * 6);
    await pause(100);
  }
  expect(placing.mock.calls.at(-1)?.[0].walking).toEqual([]);
});

it("does not take a figure drawn again at another size for a step", async () => {
  // A helper's box first, as while the city loads, then a session's: it grows where it stands.
  const { stand, at, body } = await city({ a1: [700, 500, 3] });
  const small = body("a1");
  stand("a1", 700, 500);
  await pause(400);
  expect(body("a1").right - body("a1").left).toBeGreaterThan(small.right - small.left);
  // Its card is chosen anew beside it, not kept off it as off somebody passing.
  expect(gap(at("a1"), body("a1"))).toBeLessThanOrEqual(16);
});

/** When each placing was asked in which a card was marked `so`, for as long as it is watched. */
function noted(so: (card: layout.LayoutCard) => boolean) {
  const placing = vi.mocked(layout.layoutCards);
  placing.mockClear();
  const times: number[] = [];
  let seen = 0;
  const timer = setInterval(() => {
    for (const [request] of placing.mock.calls.slice(seen)) {
      seen += 1;
      if (request.cards.some(so)) times.push(performance.now());
    }
  }, 20);
  return { times, stop: () => clearInterval(timer) };
}

/** Every card reads wrong, and each placing is noted in which one was offered a move. */
function offers() {
  vi.mocked(layout.misread).mockImplementation(
    (request) => new Set(request.cards.map((card) => card.id)),
  );
  return noted((card) => card.arrival === true);
}

/** Something comes to lie on a card, so that it has to move. */
function cover(root: HTMLElement, { left, top, right, bottom }: layout.Rect) {
  const chrome = document.createElement("div");
  chrome.dataset.slot = "header";
  const block = document.createElement("div");
  Object.assign(block.style, {
    position: "absolute",
    left: `${left}px`,
    top: `${top}px`,
    width: `${right - left}px`,
    height: `${bottom - top}px`,
    background: "#111",
  });
  chrome.append(block);
  root.append(chrome);
}

it("gives an arrival its move even where its card has only just moved", async () => {
  const { stand, at, root } = await city({ a1: [700, 500] });
  const { times, stop } = noted((card) => card.settle === true);
  const before = at("a1");
  cover(root(), before);
  await vi.waitFor(() => expect(at("a1")).not.toEqual(before), { timeout: 2_000, interval: 10 });
  const moved = performance.now();
  // Its robot steps and stands again at once: the arrival is due 700 ms later, rest or no rest.
  stand("a1", 712, 500);
  await pause(2000);
  stop();
  const after = times.filter((time) => time > moved + 50);
  expect(after.length).toBeGreaterThan(0);
  expect((after[0] as number) - moved).toBeLessThan(2000);
});

it("offers a card that reads wrong a move only after a moment, and then waits another", async () => {
  await city({ a1: [700, 500] });
  const from = performance.now();
  const { times, stop } = offers();
  await pause(5000);
  stop();
  expect(times.length).toBeGreaterThanOrEqual(2);
  expect((times[0] as number) - from).toBeGreaterThanOrEqual(1950);
  expect((times[1] as number) - (times[0] as number)).toBeGreaterThanOrEqual(1950);
});

it("lets a card rest after it has moved", async () => {
  const { at, root } = await city({ a1: [700, 500] });
  const { times, stop } = offers();
  await pause(2600);
  const before = at("a1");
  cover(root(), before);
  await vi.waitFor(() => expect(at("a1")).not.toEqual(before), { timeout: 2_000, interval: 10 });
  const moved = performance.now();
  await pause(4500);
  stop();
  const after = times.filter((time) => time > moved + 50);
  expect(after.length).toBeGreaterThan(0);
  expect((after[0] as number) - moved).toBeGreaterThanOrEqual(2900);
});

it("rests a card after the camera has jumped it, as after any move", async () => {
  const { at, push } = await city({ a1: [700, 500] });
  const { times, stop } = offers();
  await pause(2600);
  const before = at("a1");
  push(200);
  await vi.waitFor(() => expect(at("a1")).not.toEqual(before), { timeout: 2_000, interval: 10 });
  const moved = performance.now();
  await pause(4500);
  stop();
  const after = times.filter((time) => time > moved + 50);
  expect(after.length).toBeGreaterThan(0);
  expect((after[0] as number) - moved).toBeGreaterThanOrEqual(2900);
});
