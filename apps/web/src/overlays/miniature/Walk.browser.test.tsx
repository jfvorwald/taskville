import { Profiler } from "react";
import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";
import { AgentLabels, agentAnchorId } from "../../city/movement/AgentLabels.tsx";
import { movementLabels } from "../../city/movement/labels.ts";
import { createAnchorSource } from "../host/anchors.ts";
import type { OverlayProps } from "../host/types.ts";
import * as layout from "./layout.ts";
import "../../styles/tokens.css";

// M11.18: a step of a walk moves a line outside React. Nothing renders unless a card has to move
// or its words change, and the cards are placed at most eight times a second. Flat synthetic
// anchors, 20 px to the meter.

vi.mock("./layout.ts", { spy: true });

const WAIT = { timeout: 10_000 };
vi.setConfig({ testTimeout: 60_000 });

let view: Awaited<ReturnType<typeof render>> | undefined;
const size = { width: window.innerWidth, height: window.innerHeight };
afterEach(async () => {
  await view?.unmount();
  view = undefined;
  movementLabels.set([]);
  await page.viewport(size.width, size.height);
});

const line = () => document.querySelector<SVGGElement>('[data-testid="miniature-line"]');
const lineEnd = () => Number(line()?.querySelector("circle")?.getAttribute("cx"));
const card = () => document.querySelector<HTMLElement>('[data-testid="agent-label"]');
const frame = () => new Promise((done) => requestAnimationFrame(() => done(undefined)));
const rest = (ms: number) => new Promise((done) => setTimeout(done, ms));

it("renders nothing for a step, and the line follows", async () => {
  await page.viewport(1440, 900);
  const anchors = createAnchorSource();
  anchors.setProjection(
    [40 / 1440, 0, 0, 0, 0, 40 / 900, 0, 0, 0, -40 / 900, 0.001, 0, 0, 0, 0, 1],
    { width: 1440, height: 900 },
  );
  anchors.setAnchor(agentAnchorId("walker"), [0, 4.4, 0]);
  movementLabels.set([
    {
      id: "walker",
      name: "walker",
      status: "Working",
      onTheWay: true,
      state: "working",
      urgent: false,
    },
  ]);
  const props = {
    anchors,
    mode: "live",
    selection: { selectedId: null, select: () => {} },
  } as unknown as OverlayProps;
  let renders = 0;
  view = await render(
    <div data-testid="overlay-root" style={{ position: "relative", width: 1440, height: 900 }}>
      {/* Something in the way, so that the card stands off and needs its line. */}
      <div data-slot="header">
        <div
          style={{
            position: "absolute",
            left: 540,
            top: 250,
            width: 360,
            height: 300,
            background: "#000",
          }}
        />
      </div>
      <Profiler
        id="labels"
        onRender={() => {
          renders += 1;
        }}
      >
        <AgentLabels {...props} />
      </Profiler>
    </div>,
  );
  await vi.waitFor(() => expect(line()).not.toBeNull(), WAIT);
  await rest(1200);
  const at = card()?.style.transform;
  const from = lineEnd();
  renders = 0;
  for (let step = 1; step <= 30; step += 1) {
    anchors.setAnchor(agentAnchorId("walker"), [step * 0.05, 4.4, 0]);
    await frame();
  }
  await frame();
  expect(lineEnd() - from).toBeGreaterThanOrEqual(29);
  expect(card()?.style.transform).toBe(at);
  expect(renders).toBe(0);
});

// #704: the wait between looks was counted from the start of one. Where a look took longer than the
// wait, each that moved a card was followed by the next at once, until React gave up on the page.
it("waits between looks also where one look takes longer than the wait", async () => {
  const { layoutCards } = await vi.importActual<typeof layout>("./layout.ts");
  let looks = 0;
  vi.mocked(layout.layoutCards).mockImplementation((request) => {
    const until = performance.now() + 150;
    while (performance.now() < until);
    looks += 1;
    const found = layoutCards(request);
    // No two looks agree, so that each of them renders again: the card creeps on from where the
    // last one had it.
    return { ...found, placed: found.placed.map((c) => ({ ...c, left: c.left + 1 })) };
  });
  onTestFinished(() => {
    vi.mocked(layout.layoutCards).mockReset();
  });
  await page.viewport(1440, 900);
  const anchors = createAnchorSource();
  anchors.setProjection(
    [40 / 1440, 0, 0, 0, 0, 40 / 900, 0, 0, 0, -40 / 900, 0.001, 0, 0, 0, 0, 1],
    { width: 1440, height: 900 },
  );
  anchors.setAnchor(agentAnchorId("walker"), [0, 4.4, 0]);
  movementLabels.set([
    {
      id: "walker",
      name: "walker",
      status: "Working",
      onTheWay: false,
      state: "working",
      urgent: false,
    },
  ]);
  const props = {
    anchors,
    mode: "live",
    selection: { selectedId: null, select: () => {} },
  } as unknown as OverlayProps;
  view = await render(
    <div data-testid="overlay-root" style={{ position: "relative", width: 1440, height: 900 }}>
      <AgentLabels {...props} />
    </div>,
  );
  await rest(2000);
  expect(card()?.style.visibility).toBe("visible");
  expect(looks).toBeGreaterThan(2);
  expect(looks).toBeLessThan(20);
});

it("places the cards afresh when the camera jumps aside", async () => {
  await page.viewport(1440, 900);
  const view_ = (aside: number) =>
    [40 / 1440, 0, 0, 0, 0, 40 / 900, 0, 0, 0, -40 / 900, 0.001, 0, aside / 720, 0, 0, 1] as const;
  const anchors = createAnchorSource();
  anchors.setProjection([...view_(0)], { width: 1440, height: 900 });
  anchors.setAnchor(agentAnchorId("walker"), [-6, 4.4, 0]);
  movementLabels.set([
    {
      id: "walker",
      name: "walker",
      status: "Working",
      onTheWay: false,
      state: "working",
      urgent: false,
    },
  ]);
  const props = {
    anchors,
    mode: "live",
    selection: { selectedId: null, select: () => {} },
  } as unknown as OverlayProps;
  view = await render(
    <div data-testid="overlay-root" style={{ position: "relative", width: 1440, height: 900 }}>
      <div data-slot="header">
        <div style={{ position: "absolute", left: 480, top: 200, width: 480, height: 500 }} />
      </div>
      <AgentLabels {...props} />
    </div>,
  );
  await vi.waitFor(() => expect(line()).not.toBeNull(), WAIT);
  await rest(1200);
  const length = () => {
    const end = line()?.querySelector("circle");
    const drawn = line()?.querySelector("line");
    if (end === null || end === undefined || drawn === null || drawn === undefined) return 0;
    return Math.hypot(
      Number(drawn.getAttribute("x2")) - Number(drawn.getAttribute("x1")),
      Number(drawn.getAttribute("y2")) - Number(drawn.getAttribute("y1")),
    );
  };
  const before = length();
  // The person stands left of what is in the way, then the city moves 300 px to the right:
  // the near side is now the other one.
  anchors.setProjection([...view_(300)], { width: 1440, height: 900 });
  await rest(300);
  expect(length()).toBeLessThan(before + 100);
});

/** One walker and something in the way, so that the card stands off and needs its line. */
async function walking() {
  await page.viewport(1440, 900);
  const anchors = createAnchorSource();
  anchors.setProjection(
    [40 / 1440, 0, 0, 0, 0, 40 / 900, 0, 0, 0, -40 / 900, 0.001, 0, 0, 0, 0, 1],
    { width: 1440, height: 900 },
  );
  anchors.setAnchor(agentAnchorId("walker"), [0, 4.4, 0]);
  movementLabels.set([
    {
      id: "walker",
      name: "walker",
      status: "Working",
      onTheWay: true,
      state: "working",
      urgent: false,
    },
  ]);
  const props = {
    anchors,
    mode: "live",
    selection: { selectedId: null, select: () => {} },
  } as unknown as OverlayProps;
  view = await render(
    <div data-testid="overlay-root" style={{ position: "relative", width: 1440, height: 900 }}>
      <div data-slot="header">
        <div
          style={{
            position: "absolute",
            left: 540,
            top: 250,
            width: 360,
            height: 300,
            background: "#000",
          }}
        />
      </div>
      <AgentLabels {...props} />
    </div>,
  );
  await vi.waitFor(() => expect(line()).not.toBeNull(), WAIT);
  await rest(1200);
  return anchors;
}

it("places cards at most eight times a second while somebody walks", async () => {
  const anchors = await walking();
  const placing = vi.mocked(layout.layoutCards);
  placing.mockClear();
  const from = performance.now();
  let moved = 0;
  for (let step = 1; step <= 60; step += 1) {
    const before = lineEnd();
    anchors.setAnchor(agentAnchorId("walker"), [step * 0.05, 4.4, 0]);
    await frame();
    if (lineEnd() !== before) moved += 1;
  }
  const took = performance.now() - from;
  expect(placing.mock.calls.length).toBeLessThanOrEqual(Math.floor(took / 125) + 1);
  // The line follows every step all the same.
  expect(moved).toBeGreaterThanOrEqual(58);
});

/** A stand-in for the file screen, which hangs beside the cards and moves as its agent walks. */
function screenAt(left: number) {
  const screen = document.createElement("div");
  screen.dataset.testid = "file-screen";
  Object.assign(screen.style, {
    position: "absolute",
    left: `${left}px`,
    top: "600px",
    width: "120px",
    height: "40px",
  });
  document.querySelector('[data-testid="overlay-root"]')?.append(screen);
  return screen;
}

it("places cards at most eight times a second while a file screen walks along", async () => {
  const anchors = await walking();
  const placing = vi.mocked(layout.layoutCards);
  const screen = screenAt(200);
  await rest(400);
  placing.mockClear();
  const from = performance.now();
  for (let step = 1; step <= 60; step += 1) {
    anchors.setAnchor(agentAnchorId("walker"), [step * 0.05, 4.4, 0]);
    screen.style.left = `${200 + step}px`;
    await frame();
  }
  const took = performance.now() - from;
  expect(placing.mock.calls.length).toBeLessThanOrEqual(Math.floor(took / 125) + 1);
  // Where it stopped is where the cards were last told it is.
  await vi.waitFor(
    () => {
      const [last] = placing.mock.calls.at(-1) as [layout.LayoutRequest];
      expect(last.reserved.some((rect) => rect.left === 260)).toBe(true);
    },
    { timeout: 2_000 },
  );
  screen.remove();
});

it("lays out at once when a file screen appears, changes size or is dismissed", async () => {
  await walking();
  const placing = vi.mocked(layout.layoutCards);
  const atOnce = async (change: () => void) => {
    placing.mockClear();
    change();
    await frame();
    expect(placing).toHaveBeenCalled();
  };
  let screen: HTMLElement | undefined;
  await atOnce(() => {
    screen = screenAt(200);
  });
  await atOnce(() => {
    (screen as HTMLElement).style.width = "220px";
  });
  await atOnce(() => screen?.remove());
});

it("takes a card from under somebody within one interval, after their last step", async () => {
  const anchors = await walking();
  const root = document.querySelector('[data-testid="overlay-root"]') as HTMLElement;
  const box = () => (card() as HTMLElement).getBoundingClientRect();
  const origin = root.getBoundingClientRect();
  const stood = box();
  // Their feet at the foot of the card: a step just after one that was placed.
  const x = (stood.left + stood.width / 2 - origin.left - 720) / 20;
  const z = (stood.bottom - origin.top - 450) / 20;
  anchors.setAnchor(agentAnchorId("walker"), [0.05, 4.4, 0]);
  await frame();
  anchors.setAnchor(agentAnchorId("walker"), [x, 4.4, z]);
  const feet = { x: origin.left + 720 + 20 * x, y: origin.top + 450 + 20 * z - 20 };
  const covered = () => {
    const now = box();
    return feet.x > now.left && feet.x < now.right && feet.y > now.top && feet.y < now.bottom;
  };
  expect(covered()).toBe(true);
  await vi.waitFor(() => expect(covered()).toBe(false), { timeout: 250, interval: 10 });
});

it("lays out at once when a panel opens", async () => {
  const anchors = await walking();
  anchors.setAnchor(agentAnchorId("walker"), [0.05, 4.4, 0]);
  await frame();
  const header = document.querySelector('[data-slot="header"]') as HTMLElement;
  const at = (card() as HTMLElement).getBoundingClientRect();
  const panel = document.createElement("div");
  Object.assign(panel.style, {
    position: "fixed",
    left: `${at.left - 20}px`,
    top: `${at.top - 20}px`,
    width: `${at.width + 40}px`,
    height: `${at.height + 40}px`,
    background: "#111",
  });
  header.append(panel);
  await frame();
  const now = (card() as HTMLElement).getBoundingClientRect();
  expect(now.left === at.left && now.top === at.top).toBe(false);
});
