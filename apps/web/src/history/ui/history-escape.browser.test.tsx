import { Canvas } from "@react-three/fiber";
import { useSyncExternalStore } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";
import { PROJECT, SECRET } from "../../../test/data/fake-engine.ts";
import { stateAt, timelineEngine } from "../../../test/history/ui/timeline-fixture.ts";
import { AgentsLayer } from "../../city/agents/index.ts";
import { createCameraRig } from "../../city/interaction/cameraRig.ts";
import { InteractionLayer } from "../../city/interaction/InteractionLayer.tsx";
import { selectionStore } from "../../city/interaction/selection.ts";
import { useSelection } from "../../city/interaction/useSelection.ts";
import { DEFAULT_PROJECT_ID, selectProject } from "../../data/project.ts";
import { dataStore } from "../../data/store.ts";
import { AgentPanel } from "../../overlays/agent-panel/shell/AgentPanel.tsx";
import { createAnchorSource } from "../../overlays/host/anchors.ts";
import { SessionProvider } from "../../pairing/session.tsx";
import { HistoryControls } from "./HistoryControls.tsx";
import { HistoryProvider, useHistoryPresentation } from "./HistoryProvider.tsx";

// M6.09 (#311), as changed by M11.18: in history mode Escape closes the open panel first, and
// only then returns to live. Real composition: the real history controls, the real agent panel and the real city
// InteractionLayer all listen on the window, as in the app.

// Full-scene tests on software WebGL: the work is real rendering, 1 to 3 s idle and 3 to 12 s at 24
// busy processes on 8 cores, against the browser project's 15 s test default and the 1 s default
// of `expect.element` and `vi.waitFor`. Every wait below ends the moment its condition holds, so a
// long ceiling costs nothing on an idle machine (LESSONS L-206). No assertion measures time.
const WAIT = { timeout: 30_000 };
vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

const rig = createCameraRig();
const anchors = createAnchorSource();
const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
  vi.unstubAllGlobals();
  selectionStore.select(null);
  dataStore.getState().reset(DEFAULT_PROJECT_ID);
  selectProject(DEFAULT_PROJECT_ID);
});

function Shell() {
  const history = useHistoryPresentation();
  const selection = useSelection();
  const mode = useSyncExternalStore(
    history.store.subscribe,
    () => history.mode,
    () => history.mode,
  );
  const panelMode = history.mode === "history" ? "history" : "live";
  return (
    <>
      <output aria-label="Mode">{mode}</output>
      <output aria-label="Selected">{selection.selectedId ?? "none"}</output>
      <div style={{ width: 300, height: 200 }}>
        <Canvas camera={{ position: [0, 3, 6], fov: 40 }}>
          <ambientLight />
          <InteractionLayer store={selectionStore} rig={rig} reducedMotion />
          <AgentsLayer
            agents={[
              {
                id: "a1",
                kind: "session",
                displayName: "Ada",
                activity: "idle",
                placement: { x: 0, y: 0, z: 0, heading: 0 },
              },
            ]}
            reducedMotion
          />
        </Canvas>
      </div>
      <AgentPanel
        surface="browser"
        mode={panelMode}
        selectors={{
          counts: { subscribe: () => () => {}, getSnapshot: () => ({ active: 0, needsYou: 0 }) },
        }}
        selection={selection}
        anchors={anchors}
        intents={{ available: panelMode === "live", run: () => {} }}
        settings={{ get: (_k, f) => f, set: () => {} }}
        store={dataStore}
      />
    </>
  );
}

async function mount() {
  const transport = timelineEngine();
  vi.stubGlobal("fetch", transport.fetcher);
  selectProject(PROJECT);
  dataStore.getState().reset(PROJECT);
  dataStore.getState().applySnapshotState(stateAt(2));
  const view = await render(
    <SessionProvider value={SECRET}>
      <HistoryProvider>
        <Shell />
        <HistoryControls surface="browser" />
      </HistoryProvider>
    </SessionProvider>,
  );
  cleanups.push(() => view.unmount());
}

const mode = () => page.getByRole("status", { name: "Mode" });
const selected = () => page.getByRole("status", { name: "Selected" });
const panel = () => page.getByTestId("agent-panel");

async function selectAda() {
  selectionStore.select("a1");
  await expect.element(selected(), WAIT).toHaveTextContent("a1");
  await expect.element(panel(), WAIT).toBeVisible();
}
async function enterHistory() {
  await page.getByRole("button", { name: "History", exact: true }).click();
  await expect.element(mode(), WAIT).toHaveTextContent("history");
}
// The city rescans for the selected agent every half second; let it settle before pressing.
const settle = () => new Promise((r) => setTimeout(r, 900));

describe("Escape in history mode (M6.09)", () => {
  // M11.18: Escape closes what is on top first; History is left from its top level.
  it("closes the panel first, and returns to live with the next press", async () => {
    await mount();
    await selectAda();
    await enterHistory(); // the history listener registers last: the worst order for the bug
    await settle();
    await userEvent.keyboard("{Escape}");
    await expect.element(selected(), WAIT).toHaveTextContent("none");
    expect(panel().elements()).toHaveLength(0);
    await expect.element(mode(), WAIT).toHaveTextContent("history");
    await userEvent.keyboard("{Escape}");
    await expect.element(mode(), WAIT).toHaveTextContent("live");
  });

  it("does the same when focus is inside the panel", async () => {
    await mount();
    await selectAda();
    await enterHistory(); // the history listener registers last: the worst order for the bug
    await settle();
    const tab = page.getByRole("tab", { name: "Files" });
    (tab.element() as HTMLElement).focus();
    expect(panel().element().contains(document.activeElement)).toBe(true);
    await userEvent.keyboard("{Escape}");
    await expect.element(selected(), WAIT).toHaveTextContent("none");
    await expect.element(mode(), WAIT).toHaveTextContent("history");
    await userEvent.keyboard("{Escape}");
    await expect.element(mode(), WAIT).toHaveTextContent("live");
  });

  it("guard: in live mode Escape still clears the selection and closes the panel", async () => {
    await mount();
    await selectAda();
    await settle();
    await userEvent.keyboard("{Escape}");
    await expect.element(selected(), WAIT).toHaveTextContent("none");
    expect(panel().elements()).toHaveLength(0);
    await expect.element(mode(), WAIT).toHaveTextContent("live");
  });
});
