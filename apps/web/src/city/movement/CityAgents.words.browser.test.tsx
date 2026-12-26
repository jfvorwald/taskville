import { Canvas } from "@react-three/fiber";
import { afterEach, describe, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";
import { at, type Emit, eventLog } from "../../../test/data/fake-city-engine.ts";
import { initialState, reduce, type StoredEnvelope } from "../../data/domain.ts";
import { createDataStore } from "../../data/store.ts";
import { agentListRows } from "../../overlays/agent-list/rows.ts";
import { getSettingsStore } from "../../overlays/settings/store.ts";
import { CityAgents } from "./CityAgents.tsx";
import { createLabelStore } from "./labels.ts";

// M11.13: the city publishes the described words, and privacy hides names at once.
// Run: pnpm --filter @taskville/web test:browser src/city/movement/CityAgents.words --browser.screenshotFailures=false

const FRAME_WAIT = { timeout: 10_000 };
const who = (seconds: number) => ({
  agentId: "a",
  sessionId: "s",
  sourceId: "claude-code",
  at: seconds,
});

function session(emit: Emit): StoredEnvelope[] {
  return [
    emit(
      "agent.registered",
      { sourceAgentId: "x", displayName: "Ada", role: "main", kind: "session" },
      who(0),
    ),
    emit("session.started", { workingDirectory: "/synthetic/secret-project" }, who(0)),
  ];
}

const edit = (emit: Emit, call: string, file: string) =>
  emit(
    "tool_call.started",
    { toolCallId: call, toolName: "Edit", filePaths: [`/synthetic/secret-project/${file}`] },
    who(1),
  );

async function mount(events: readonly StoredEnvelope[]) {
  const store = createDataStore({ now: () => Date.parse(at(30)) });
  store.getState().reset("p");
  store.getState().applySnapshotState(events.reduce(reduce, initialState("p")));
  const labels = createLabelStore();
  const screen = await render(
    <div style={{ width: 240, height: 180 }}>
      <Canvas camera={{ position: [0, 3, 6], fov: 40 }}>
        <CityAgents surface="browser" store={store} labels={labels} reducedMotion={true} />
      </Canvas>
    </div>,
  );
  const row = () => labels.getSnapshot()[0];
  await vi.waitFor(() => expect(row()).toBeDefined(), FRAME_WAIT);
  return { store, labels, row, screen };
}

afterEach(() => {
  getSettingsStore().set("privacyMode", false);
});

describe("CityAgents with the described words", () => {
  it("publishes what is recorded, and hides it in the same tick privacy goes on", async () => {
    const emit = eventLog("p");
    const { labels, row, screen } = await mount([...session(emit), edit(emit, "t", "layer.ts")]);
    try {
      expect(row()).toMatchObject({ name: "Ada", status: "Editing layer.ts" });
      getSettingsStore().set("privacyMode", true);
      // No wait: the rows are republished by the setting itself.
      expect(row()).toMatchObject({ name: "Session 1", status: "Editing a file" });
      const heard = agentListRows(labels.getSnapshot()).map((r) => r.description);
      expect(JSON.stringify([labels.getSnapshot(), heard])).not.toMatch(/Ada|layer|secret/);
      getSettingsStore().set("privacyMode", false);
      expect(row()).toMatchObject({ name: "Ada", status: "Editing layer.ts" });
    } finally {
      await screen.unmount();
    }
  });

  it("starts hidden when privacy was already on", async () => {
    getSettingsStore().set("privacyMode", true);
    const emit = eventLog("p");
    const { row, screen } = await mount([...session(emit), edit(emit, "t", "layer.ts")]);
    try {
      expect(row()).toMatchObject({ name: "Session 1", status: "Editing a file" });
    } finally {
      await screen.unmount();
    }
  });

  it("paints the latest words after quick calls, with no further event", async () => {
    const emit = eventLog("p");
    const { store, row, screen } = await mount([...session(emit), edit(emit, "t", "one.ts")]);
    try {
      store.getState().applyEvent(edit(emit, "u", "two.ts"));
      store.getState().applyEvent(edit(emit, "v", "three.ts"));
      await vi.waitFor(() => expect(row()?.status).toBe("Editing three.ts"), FRAME_WAIT);
    } finally {
      await screen.unmount();
    }
  });
});
