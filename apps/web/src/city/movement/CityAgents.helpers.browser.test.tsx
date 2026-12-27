import { Canvas } from "@react-three/fiber";
import { describe, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";
import { eventBuilder, PROJECT } from "../../../test/data/fake-engine.ts";
import { type Agent, initialState, type ProjectState } from "../../data/domain.ts";
import { createDataStore } from "../../data/store.ts";
import { createAnchorSource } from "../../overlays/host/index.ts";
import { restingSessions } from "../crew/subagents/bodies.ts";
import { CITY_LAYOUT } from "../layout/index.ts";
import { agentAnchorId } from "./AgentLabels.tsx";
import { CityAgents } from "./CityAgents.tsx";

// M11.29: the city places everybody on a fresh load before the crew layer has drawn a frame, so it
// tells the navigator who the crew's helpers are, and the crew layer who stands. Here no crew layer
// draws at all.

const T = "2026-10-31T10:00:00.000Z";

function agent(id: string, extra: Partial<Agent> = {}): Agent {
  return {
    id,
    sourceId: "demo:7",
    sourceAgentId: id,
    displayName: id,
    kind: "session",
    registered: true,
    connection: "connected",
    firstSeenAt: T,
    lastSeenAt: T,
    toolCallCount: 0,
    consecutiveToolFailures: 0,
    ...extra,
  } as Agent;
}

describe("a fresh load with a lead that has left and four helpers at work", () => {
  it("leaves the one who asks in its place in line", async () => {
    const helpers = [0, 1, 2, 3].map((n) =>
      agent(`h${n}`, { kind: "subagent", parentAgentId: "lead", role: "Explore" }),
    );
    const all = [agent("lead", { finishedAt: T }), ...helpers, agent("asker")];
    const testing = Object.fromEntries(
      [...helpers, agent("asker")].map(({ id }) => [id, { activity: "testing", at: T }]),
    );
    const store = createDataStore({ now: () => Date.parse(T) });
    store.getState().reset(PROJECT);
    store.getState().applySnapshotState({
      ...initialState(PROJECT),
      agents: Object.fromEntries(all.map((a) => [a.id, a])),
      activity: testing,
    } as unknown as ProjectState);
    store.getState().applyEvent({
      ...eventBuilder()("agent.connected", "asker"),
      type: "request.opened",
      sourceId: "taskville:bridge",
      payload: { requestId: "r1", kind: "permission" },
    } as never);
    const anchors = createAnchorSource();

    const screen = await render(
      <div style={{ width: 480, height: 320 }}>
        <Canvas camera={{ position: [0, 30, 30], fov: 40 }}>
          <CityAgents surface="browser" store={store} anchors={anchors} reducedMotion={true} />
        </Canvas>
      </div>,
    );
    try {
      const head = CITY_LAYOUT.areas.find(({ id }) => id === "test_lab")?.queue[0];
      await vi.waitFor(() => {
        const at = anchors.getAnchor(agentAnchorId("asker"));
        expect([at?.[0], at?.[2]]).toEqual([head?.x, head?.z]);
      });
      // It stands there, so the crew layer may step a helper aside for its request.
      await vi.waitFor(() => expect(restingSessions(anchors).has("asker")).toBe(true));
      // Gone from the city, it stands nowhere.
      store.getState().applySnapshotState({
        ...initialState(PROJECT),
        agents: Object.fromEntries(all.filter(({ id }) => id !== "asker").map((a) => [a.id, a])),
      } as unknown as ProjectState);
      await vi.waitFor(() => expect(restingSessions(anchors).has("asker")).toBe(false));
    } finally {
      await screen.unmount();
    }
  });
});
