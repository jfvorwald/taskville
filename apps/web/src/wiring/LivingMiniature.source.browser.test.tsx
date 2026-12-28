import { act, StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";
import type { WatchView } from "../../../../packages/protocol/src/index.ts";
import { changed, everydayView, watchSource } from "../../test/data/watch-source.ts";
import { selectionStore } from "../city/interaction/selection.ts";
import { DEFAULT_PROJECT_ID, filterProject, selectProject } from "../data/project.ts";
import { dataStore } from "../data/store.ts";
import { attentionStore } from "../overlays/header/attentionSync.ts";
import { SceneRoot } from "../SceneRoot.tsx";
import "../styles/tokens.css";
import { createLiveCity } from "./liveCity.ts";

vi.mock(
  "../../../engine/src/sources/git/watcher.ts",
  async () => (await import("./livingMiniature.mocks.tsx")).watcher,
);

// M12.02: the same city, fed by another source than the engine. A watch has no pairing, so the
// page is mounted without one. All data is invented.

const WAIT = { timeout: 30_000 };

/** Every way the page could ask for anything, each one counted and none let through. */
const asked: string[] = [];
function deny(): void {
  asked.length = 0;
  const refuse = (kind: string) =>
    function refused(url: unknown) {
      asked.push(`${kind} ${String(url)}`);
      throw new Error(`${kind} on a watch`);
    };
  vi.stubGlobal("fetch", refuse("fetch"));
  vi.stubGlobal("EventSource", refuse("EventSource"));
  vi.stubGlobal("WebSocket", refuse("WebSocket"));
  vi.stubGlobal("XMLHttpRequest", refuse("XMLHttpRequest"));
  vi.spyOn(navigator, "sendBeacon").mockImplementation((url) => {
    asked.push(`sendBeacon ${String(url)}`);
    return false;
  });
}

let view: Awaited<ReturnType<typeof render>> | undefined;
const viewport = { width: window.innerWidth, height: window.innerHeight };

async function mount(source: ReturnType<typeof watchSource>): Promise<void> {
  const container = document.body.appendChild(document.createElement("div"));
  container.id = "root";
  view = await render(
    <StrictMode>
      <SceneRoot surface="watch" source={source.source} />
    </StrictMode>,
    { container },
  );
}

vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });
beforeEach(async () => {
  window.localStorage.removeItem("taskville.project");
  window.localStorage.removeItem("taskville.filter");
  filterProject(null);
  selectProject(DEFAULT_PROJECT_ID);
  selectionStore.select(null);
  attentionStore.setState({ ready: false, feed: {} });
  dataStore.getState().reset(DEFAULT_PROJECT_ID);
  vi.stubEnv("VITE_TV_TEST_HOOKS", "1");
  await page.viewport(1440, 900);
  deny();
});
afterEach(async () => {
  await view?.unmount();
  view = undefined;
  document.getElementById("root")?.remove();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  await page.viewport(viewport.width, viewport.height);
});

const all = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)];
const cards = () => all('[data-testid="agent-label"]');
const asking = () => cards().filter((card) => card.dataset.request !== undefined);
const header = () => document.querySelector('[data-slot="header"]')?.textContent ?? "";
const rows = () => all('[data-testid="agent-list"] [role="row"]');
const rowText = () => rows().map((r) => r.textContent ?? "");
const openList = () => page.getByRole("button", { name: /^Agents \d+$/ }).click(WAIT);
const said = () => document.body.textContent ?? "";

/** The score's eight people: five of one rig and three of the other; the third rig is silent. */
const PEOPLE = (view: WatchView) =>
  view.rigs.flatMap((rig) => (rig.online ? rig.state.projects.flatMap((p) => p.agents) : []));

describe("a city fed by another source", () => {
  it("shows its agents, its requests and its counts, and asks nobody for anything", async () => {
    const first = everydayView();
    const source = watchSource(first);
    await mount(source);
    await expect.poll(() => asking().length, WAIT).toBe(2);
    await openList();
    await expect.poll(() => rows().length, WAIT).toBe(PEOPLE(first).length);
    await expect.poll(header, WAIT).toContain("2 need you");
    // Three at work by the score, the two who ask not counted among them.
    expect(header()).toMatch(/[1-9]\d* active/);
    for (const card of asking()) {
      await expect.poll(() => card.textContent ?? "", WAIT).toContain("Answer needed");
      // Since when, as the card says it.
      expect(card.textContent).toMatch(/\d+s|\d+m/);
    }
    expect(rowText().filter((text) => text.includes("Tern")).length).toBeGreaterThan(0);
    expect(rowText().filter((text) => text.includes("Helper")).length).toBeGreaterThan(0);
    // Nothing to answer, open or go back to.
    for (const name of [/open session/i, /allow/i, /deny/i, /^History$/]) {
      expect(page.getByRole("button", { name }).elements()).toEqual([]);
    }
    expect(said()).not.toContain("Taskville · paired");
    expect(asked).toEqual([]);
  });

  it("opens an asker's card with how long they have waited, and nothing to press", async () => {
    const source = watchSource(everydayView());
    await mount(source);
    await expect.poll(() => asking().length, WAIT).toBe(2);
    const first = asking()[0] as HTMLElement;
    selectionStore.select(first.dataset.agentId ?? "", first.dataset.request);
    const card = page.getByTestId("action-card");
    await expect.element(card, WAIT).toBeVisible();
    await expect
      .poll(() => page.getByTestId("action-card-waited").element().textContent, WAIT)
      .toMatch(/^Needs you for \d/);
    expect(card.element().querySelectorAll("button, input, textarea, pre")).toHaveLength(0);
    expect(asked).toEqual([]);
  });

  it("lets a silent rig leave", async () => {
    const first = everydayView();
    const source = watchSource(first);
    await mount(source);
    await openList();
    await expect.poll(() => rows().length, WAIT).toBe(PEOPLE(first).length);
    const without: WatchView = {
      rigs: first.rigs.map((rig) =>
        rig.name === "Spool Heron" ? { name: rig.name, online: false } : rig,
      ),
    };
    act(() => source.show(without));
    await expect.poll(() => rows().length, WAIT).toBe(PEOPLE(without).length);
    await expect.poll(() => rowText().filter((text) => text.includes("Heron")), WAIT).toEqual([]);
    // The rest is not made partial or stale by it.
    expect(said()).not.toContain("Taskville · stale");
    expect(header()).not.toMatch(/partial/i);
    expect(asked).toEqual([]);
  });

  it("moves somebody whose work changes", async () => {
    const first = changed(everydayView(), (a) =>
      a.kind === "session" && a.activity === "implementing" ? { activity: "implementing" } : {},
    );
    const source = watchSource(first);
    await mount(source);
    await openList();
    await expect.poll(() => rows().length, WAIT).toBe(PEOPLE(first).length);
    const worker = PEOPLE(first).find((a) => a.kind === "session" && a.activity !== "needs_you");
    expect(worker).toBeDefined();
    act(() =>
      source.show(changed(first, (a) => (a.id === worker?.id ? { activity: "testing" } : {}))),
    );
    await expect
      .poll(() => rowText().filter((text) => text.includes("Testing")).length, WAIT)
      .toBeGreaterThan(0);
    await expect.poll(said, WAIT).toMatch(/Toward Test Lab/);
    expect(asked).toEqual([]);
  });

  it("says nothing it was not told", async () => {
    const [one, two] = PEOPLE(everydayView()).filter(
      (a) => a.kind === "session" && a.activity !== "needs_you",
    );
    const [asker] = PEOPLE(everydayView()).filter((a) => a.activity === "needs_you");
    const first = changed(everydayView(), (a) => {
      if (a.id === asker?.id) return { possibly: true };
      if (a.id === one?.id) return { activity: "working" };
      if (a.id === two?.id) return { kind: "unknown", activity: "unknown", start: undefined };
      return {};
    });
    // The page first heard all of it an hour ago, and has heard nothing since.
    const source = watchSource(first, () => Date.now() - 3_600_000);
    await mount(source);
    await openList();
    await expect.poll(() => rows().length, WAIT).toBe(PEOPLE(first).length);
    await expect
      .poll(() => rowText().filter((text) => text.includes("Using a tool")).length, WAIT)
      .toBe(1);
    const unknown = rowText().filter((text) => text.startsWith("Unknown"));
    expect(unknown).toHaveLength(1);
    expect(unknown[0]).not.toMatch(/Session|Tern|Heron|Toward/);
    expect(said()).not.toMatch(/gone quiet|trouble|just now|\b0 tools/i);
    // A guess is said as one.
    expect(rowText().filter((text) => text.includes("Possibly needs you"))).toHaveLength(1);
    // Nobody was told since when the unknown one is here, so their panel says no time.
    await page.getByRole("row", { name: /^Unknown/ }).click(WAIT);
    await expect.element(page.getByTestId("agent-panel"), WAIT).toBeVisible();
    expect(page.getByTestId("agent-panel-elapsed").elements()).toEqual([]);
    expect(asked).toEqual([]);
  });

  it("says no wait for somebody asked at a time it was not told", async () => {
    const first = changed(everydayView(), (a) =>
      a.activity === "needs_you" ? { needsSince: undefined } : {},
    );
    const source = watchSource(first);
    await mount(source);
    await expect.poll(() => asking().length, WAIT).toBe(2);
    for (const card of asking()) {
      await expect.poll(() => card.textContent ?? "", WAIT).toContain("Answer needed");
      // Piece by piece: the age stands alone in the card's head.
      const pieces = [...card.querySelectorAll("span")].map((one) => one.textContent ?? "");
      expect(pieces.filter((piece) => /^\d+[smh]/.test(piece))).toEqual([]);
    }
    const one = asking()[0] as HTMLElement;
    selectionStore.select(one.dataset.agentId ?? "", one.dataset.request);
    await expect
      .poll(() => page.getByTestId("action-card-waited").element().textContent, WAIT)
      .toBe("Needs you");
    expect(asked).toEqual([]);
  });

  it("keeps the source it was first given, whatever a later render hands it", async () => {
    const first = watchSource(everydayView());
    await mount(first);
    await expect.poll(() => asking().length, WAIT).toBe(2);
    const started = first.audiences.length;
    const second = watchSource(everydayView());
    await view?.rerender(
      <StrictMode>
        <SceneRoot surface="watch" source={second.source} />
      </StrictMode>,
    );
    expect(first.running()).toBe(true);
    expect(first.audiences).toHaveLength(started);
    expect(second.audiences).toEqual([]);
    expect(asked).toEqual([]);
  });

  it("is told what the window looks at, and is stopped with the city", async () => {
    const source = watchSource(everydayView());
    const city = createLiveCity("watch", source.source);
    const stop = city.start();
    try {
      await expect
        .poll(() => Object.keys(city.scene.getState().state?.agents ?? {}).length)
        .toBeGreaterThan(0);
      const [project] = city.projects().map((p) => p.projectId);
      filterProject(project as string);
      expect(source.audiences.at(-1)).toEqual({ selected: project, observer: false });
    } finally {
      stop();
    }
    expect(source.running()).toBe(false);
    expect(asked).toEqual([]);
  });
});
