import { afterEach, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";
import { BRIDGE_SOURCE_ID } from "../../../../../packages/domain/src/reducer/attention/index.ts";
import { replay } from "../../../../../packages/domain/src/reducer/index.ts";
import { eventLog } from "../../../test/data/fake-city-engine.ts";
import { AgentLabels, agentAnchorId } from "../../city/movement/AgentLabels.tsx";
import { type MovementLabel, movementLabels } from "../../city/movement/labels.ts";
import { createAnchorSource } from "../host/anchors.ts";
import type { OverlayProps } from "../host/types.ts";
import "../../styles/tokens.css";

// M11.49: the cards do no work that changes nothing on the screen. These count the work, never the
// time: what is written into the page, what is measured in it and what is drawn again. Flat
// synthetic anchors, 20 px to the meter.

const renders = await vi.hoisted(async () =>
  (await import("../../../test/renders.ts")).installRenderCounter(),
);

const WAIT = { timeout: 10_000 };
vi.setConfig({ testTimeout: 60_000 });

let view: Awaited<ReturnType<typeof render>> | undefined;
const size = { width: window.innerWidth, height: window.innerHeight };
afterEach(async () => {
  vi.restoreAllMocks();
  await view?.unmount();
  view = undefined;
  movementLabels.set([]);
  await page.viewport(size.width, size.height);
});

const rest = (ms: number) => new Promise((done) => setTimeout(done, ms));
const frame = () => new Promise((done) => requestAnimationFrame(() => done(undefined)));

const emit = eventLog("p");
const registered = (id: string) =>
  emit(
    "agent.registered",
    { sourceAgentId: id, displayName: id, role: "dev", kind: "session" },
    { agentId: id },
  );
const state = replay("p", [
  registered("asker"),
  registered("walker"),
  registered("stander"),
  emit(
    "request.opened",
    { requestId: "r1", kind: "permission", toolName: "Bash" },
    { agentId: "asker", sourceId: BRIDGE_SOURCE_ID },
  ),
]);
// Known until a set time, so that no minute of the wait passes while the work is counted.
const project = [{ projectId: "p", state, attention: [], knownAt: Date.now() }];
const projects = () => project;

const row = (id: string, status = "Working"): MovementLabel => ({
  id,
  name: id,
  status,
  onTheWay: false,
  state: "working",
  urgent: id === "asker",
});

const WHERE = { asker: -20, walker: -4, stander: 10 } as const;

/** Three people and something in the way of each, so that their cards stand off with lines. */
async function city() {
  await page.viewport(1440, 900);
  const anchors = createAnchorSource();
  anchors.setProjection(
    [40 / 1440, 0, 0, 0, 0, 40 / 900, 0, 0, 0, -40 / 900, 0.001, 0, 0, 0, 0, 1],
    { width: 1440, height: 900 },
  );
  for (const [id, x] of Object.entries(WHERE)) anchors.setAnchor(agentAnchorId(id), [x, 4.4, 0]);
  movementLabels.set(Object.keys(WHERE).map((id) => row(id)));
  const props = {
    anchors,
    projects,
    mode: "live",
    selection: { selectedId: null, select: () => {} },
  } as unknown as OverlayProps;
  view = await render(
    <div data-testid="overlay-root" style={{ position: "relative", width: 1440, height: 900 }}>
      <div data-slot="header">
        <div
          data-testid="in-the-way"
          style={{ position: "absolute", left: 0, top: 260, width: 1440, height: 260 }}
        />
      </div>
      <div data-anchor-layer="">
        <div data-testid="bubble" style={{ position: "absolute", left: 20, top: 20 }} />
      </div>
      <AgentLabels {...props} />
    </div>,
  );
  await vi.waitFor(() => {
    expect(document.querySelectorAll('[data-testid="miniature-line"]')).toHaveLength(3);
    expect(document.querySelector('[data-testid="need-mark"]')).not.toBeNull();
  }, WAIT);
  // Everybody has stood long enough to have arrived, and whatever that moves has moved.
  await rest(3500);
  const walk = (x: number) => anchors.setAnchor(agentAnchorId("walker"), [x, 4.4, 0]);
  return { anchors, walk };
}

/** Everything written into the page from here on. */
function writes() {
  const seen: MutationRecord[] = [];
  const observer = new MutationObserver((records) => seen.push(...records));
  observer.observe(document.body, {
    subtree: true,
    childList: true,
    attributes: true,
    characterData: true,
  });
  return {
    taken() {
      seen.push(...observer.takeRecords());
      observer.disconnect();
      return seen;
    },
  };
}

/** Every measurement of the page from here on, which each forces style or layout. */
function reads() {
  const spies = [
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get"),
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get"),
    vi.spyOn(Element.prototype, "getBoundingClientRect"),
    vi.spyOn(window, "getComputedStyle"),
  ];
  return () => spies.map((spy) => spy.mock.calls.length);
}

const lineOf = (node: Node) =>
  (node instanceof Element ? node : node.parentElement)?.closest('[data-testid="miniature-line"]');

it("writes and measures nothing while nothing changes", async () => {
  await city();
  const measured = reads();
  const written = writes();
  await rest(1200);
  expect(written.taken()).toEqual([]);
  expect(measured()).toEqual([0, 0, 0, 0]);
});

it("writes only the line that moved for a step, and measures nothing", async () => {
  const { walk } = await city();
  const measured = reads();
  const written = writes();
  for (let step = 1; step <= 20; step += 1) {
    walk(-4 + step * 0.05);
    await frame();
  }
  await frame();
  const lines = written.taken().flatMap((record) => lineOf(record.target) ?? []);
  expect(lines.length).toBeGreaterThan(0);
  expect(new Set(lines.map((line) => line.getAttribute("data-for")))).toEqual(new Set(["walker"]));
  expect(measured()).toEqual([0, 0, 0, 0]);
});

it("measures the page again after a change beside the cards, not after one of a bubble", async () => {
  await city();
  const measured = reads();
  const bubble = document.querySelector('[data-testid="bubble"]') as HTMLElement;
  bubble.style.left = "60px";
  bubble.textContent = "stuck";
  await rest(600);
  expect(measured()).toEqual([0, 0, 0, 0]);
  const block = document.querySelector('[data-testid="in-the-way"]') as HTMLElement;
  block.style.top = "300px";
  await vi.waitFor(() => expect(measured()[2]).toBeGreaterThan(0), WAIT);
});

// The selected person's file screen hangs in such a layer too, and the cards leave it its place.
it("measures the page again when a file screen comes, moves or goes in such a layer", async () => {
  await city();
  const measured = reads();
  const rects = () => measured()[2] as number;
  const layer = document.querySelector("[data-anchor-layer]") as HTMLElement;
  const hung = document.createElement("div");
  hung.style.cssText = "position: absolute; left: 40px; top: 40px";
  hung.innerHTML = '<div data-testid="file-screen" style="width: 200px; height: 40px">a</div>';
  layer.append(hung);
  await vi.waitFor(() => expect(rects()).toBeGreaterThan(0), WAIT);
  for (const change of [
    () => {
      hung.style.left = "400px";
    },
    () => hung.remove(),
  ]) {
    await rest(600);
    const before = rects();
    change();
    await vi.waitFor(() => expect(rects()).toBeGreaterThan(before), WAIT);
  }
});

it("puts a number that changes its size where its new size says", async () => {
  await city();
  const mark = document.querySelector('[data-testid="need-mark"]') as HTMLElement;
  const at = () => new DOMMatrixReadOnly(mark.style.transform).m41;
  const centre = at() + mark.offsetWidth / 2;
  // As a font that arrives or a theme would: no render of the cards says so.
  mark.style.minWidth = "60px";
  await vi.waitFor(() => expect(Math.abs(at() + 30 - centre)).toBeLessThanOrEqual(1), WAIT);
});

it("draws again only the card whose words changed", async () => {
  await city();
  renders.reset();
  movementLabels.set(
    Object.keys(WHERE).map((id) => row(id, id === "walker" ? "Testing" : undefined)),
  );
  await vi.waitFor(() => expect(document.body.textContent).toContain("Testing"), WAIT);
  await rest(600);
  expect(renders.of("Miniature")).toBeGreaterThan(0);
  expect(renders.of("CardFace")).toBe(1);
  expect(renders.of("CardLine")).toBe(1);
});
