import { Profiler } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";
import { AgentLabels, agentAnchorId } from "../../city/movement/AgentLabels.tsx";
import { movementLabels } from "../../city/movement/labels.ts";
import { createAnchorSource } from "../host/anchors.ts";
import type { OverlayProps } from "../host/types.ts";
import "../../styles/tokens.css";

// M11.18: a step of a walk moves a line outside React. Nothing renders unless a card has to move
// or its words change. Flat synthetic anchors, 20 px to the meter.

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
