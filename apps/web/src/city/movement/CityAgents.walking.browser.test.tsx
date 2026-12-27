import { Canvas } from "@react-three/fiber";
import { expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";
import { PROJECT } from "../../../test/data/fake-engine.ts";
import { type Agent, initialState, type ProjectState } from "../../data/domain.ts";
import { createDataStore } from "../../data/store.ts";
import { createAnchorSource } from "../../overlays/host/index.ts";
import { drawnHelpers, restingSessions } from "../crew/subagents/bodies.ts";
import { SubagentCrew } from "../crew/subagents/SubagentCrew.tsx";
import { CityAgents } from "./CityAgents.tsx";
import { createLabelStore } from "./labels.ts";
import { drawnWays } from "./ways.ts";

// M11.36: a helper that crosses the city with its parent says it is on the way, as its parent does.

const T = "2026-10-31T10:00:00.000Z";
const WAIT = { timeout: 45_000 };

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

const LEAD = agent("lead", { kind: "lead" });
const HELPER = agent("kid", { kind: "subagent", parentAgentId: "lead", role: "Explore" });

/** Everyone tests, but for a lead that has gone on to other work: its helper's work is as it was. */
function stateOf(agents: readonly Agent[], area: "testing" | "researching"): ProjectState {
  return {
    ...initialState(PROJECT),
    agents: Object.fromEntries(agents.map((a) => [a.id, a])),
    activity: Object.fromEntries(
      agents.map((a) => [a.id, { activity: a.id === "lead" ? area : "testing", at: T }]),
    ),
  } as unknown as ProjectState;
}

/** The lead and its helper in a city, with every change of what their labels say. */
async function city(agents: readonly Agent[]) {
  const started = performance.now();
  const store = createDataStore({ now: () => performance.now() - started });
  store.getState().reset(PROJECT);
  store.getState().applySnapshotState(stateOf(agents, "testing"));
  const anchors = createAnchorSource();
  const labels = createLabelStore();
  const said: Record<string, boolean[]> = {};
  labels.subscribe(() => {
    for (const row of labels.getSnapshot()) {
      said[row.id] ??= [];
      const past = said[row.id] as boolean[];
      // A session's card names where it goes instead of the mark: "Toward Archives · …".
      const walks = row.onTheWay || row.status.startsWith("Toward ");
      if (past.at(-1) !== walks) past.push(walks);
    }
  });
  const view = await render(
    <div style={{ width: 480, height: 320 }}>
      <Canvas camera={{ position: [0, 30, 30], fov: 40 }}>
        <CityAgents surface="browser" store={store} anchors={anchors} labels={labels} />
        <SubagentCrew store={store} anchors={anchors} />
      </Canvas>
    </div>,
  );
  const set = (next: readonly Agent[], area: "testing" | "researching", asking: string[] = []) =>
    store.getState().applySnapshotState({
      ...stateOf(next, area),
      requests: Object.fromEntries(
        asking.map((agentId) => [
          `r-${agentId}`,
          {
            id: `r-${agentId}`,
            agentId,
            kind: "permission",
            answerable: false,
            openedAt: T,
            state: "open",
            late: false,
            mergedRequestIds: [],
          },
        ]),
      ),
    } as unknown as ProjectState);
  return { anchors, said, set, unmount: () => view.unmount() };
}

const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));

it("says a helper is on the way for as long as it walks with its parent, once", {
  timeout: 90_000,
}, async () => {
  const scene = await city([LEAD, HELPER]);
  try {
    await vi.waitFor(() => expect(restingSessions(scene.anchors).has("lead")).toBe(true), WAIT);
    await pause(3000);
    // It walked out to its desk beside a parent who stood.
    expect(scene.said.kid).toEqual([false]);

    scene.set([LEAD, HELPER], "researching");
    await vi.waitFor(() => expect(scene.said.kid?.at(-1)).toBe(true), WAIT);
    expect(scene.said.lead?.at(-1)).toBe(true);
    await vi.waitFor(() => expect(scene.said.lead?.at(-1)).toBe(false), WAIT);
    await vi.waitFor(() => expect(scene.said.kid?.at(-1)).toBe(false), WAIT);
    await pause(1000);
    // On at the start of the walk, off at its end, and nothing in between.
    expect(scene.said.kid).toEqual([false, true, false]);
  } finally {
    await scene.unmount();
  }
});

it("says nothing of a helper that walks out beside a parent who stands", {
  timeout: 90_000,
}, async () => {
  const scene = await city([LEAD]);
  try {
    await vi.waitFor(() => expect(restingSessions(scene.anchors).has("lead")).toBe(true), WAIT);
    scene.set([LEAD, HELPER], "testing");
    await vi.waitFor(() => expect(scene.said.kid).toBeDefined(), WAIT);
    await pause(4000);
    expect(scene.said.kid).toEqual([false]);
  } finally {
    await scene.unmount();
  }
});

it("says it too of a helper that walks after its parent once its own request is answered", {
  timeout: 90_000,
}, async () => {
  const scene = await city([LEAD, HELPER]);
  try {
    await vi.waitFor(() => expect(restingSessions(scene.anchors).has("lead")).toBe(true), WAIT);
    await pause(3000);
    // The helper asks, and stays there while the lead crosses the city without it.
    scene.set([LEAD, HELPER], "testing", ["kid"]);
    scene.set([LEAD, HELPER], "researching", ["kid"]);
    await vi.waitFor(() => expect(scene.said.lead?.at(-1)).toBe(true), WAIT);
    await vi.waitFor(() => expect(scene.said.lead?.at(-1)).toBe(false), WAIT);
    expect(scene.said.kid).toEqual([false]);
    scene.set([LEAD, HELPER], "researching");
    await vi.waitFor(() => expect(scene.said.kid?.at(-1)).toBe(true), WAIT);
    await vi.waitFor(() => expect(scene.said.kid?.at(-1)).toBe(false), WAIT);
    await pause(1000);
    expect(scene.said.kid).toEqual([false, true, false]);
  } finally {
    await scene.unmount();
  }
});

// After the others, so that it is the one without a place of its own.
const CROWD = [
  LEAD,
  ...["a", "b", "c", "z"].map((id) =>
    agent(id, { kind: "subagent", parentAgentId: "lead", role: "Explore" }),
  ),
];

it("says it only of the helpers the city draws, not of one behind the crew's marker", {
  timeout: 90_000,
}, async () => {
  const scene = await city(CROWD);
  try {
    await vi.waitFor(() => expect(restingSessions(scene.anchors).has("lead")).toBe(true), WAIT);
    await vi.waitFor(() => expect(drawnHelpers(scene.anchors).get("z")).toBeNull(), WAIT);
    scene.set(CROWD, "researching");
    await vi.waitFor(() => expect(scene.said.a?.at(-1)).toBe(true), WAIT);
    await vi.waitFor(() => expect(scene.said.lead?.at(-1)).toBe(false), WAIT);
    await vi.waitFor(() => expect(scene.said.a?.at(-1)).toBe(false), WAIT);
    expect(scene.said.a).toEqual([false, true, false]);
    expect(scene.said.z).toEqual([false]);
  } finally {
    await scene.unmount();
  }
});

it("says nothing of a helper that goes behind the crew's marker once its parent has arrived", {
  timeout: 90_000,
}, async () => {
  const scene = await city(CROWD);
  try {
    await vi.waitFor(() => expect(restingSessions(scene.anchors).has("lead")).toBe(true), WAIT);
    await pause(3000);
    // It asks, so it has a place, and stays there while the lead crosses the city without it.
    scene.set(CROWD, "testing", ["z"]);
    scene.set(CROWD, "researching", ["z"]);
    await vi.waitFor(() => expect(scene.said.lead?.at(-1)).toBe(true), WAIT);
    await vi.waitFor(() => expect(scene.said.lead?.at(-1)).toBe(false), WAIT);
    scene.set(CROWD, "researching");
    await pause(3000);
    expect(drawnHelpers(scene.anchors).get("z") ?? null).toBeNull();
    expect(scene.said.z?.at(-1)).toBe(false);
  } finally {
    await scene.unmount();
  }
});

it("keeps the path of whoever walks for the cards, until they stand", {
  timeout: 90_000,
}, async () => {
  const scene = await city([LEAD]);
  let gone = false;
  try {
    await vi.waitFor(() => expect(restingSessions(scene.anchors).has("lead")).toBe(true), WAIT);
    expect(drawnWays(scene.anchors).size).toBe(0);
    scene.set([LEAD], "researching");
    await vi.waitFor(() => expect(drawnWays(scene.anchors).get("lead")).toBeDefined(), WAIT);
    const legs = drawnWays(scene.anchors).get("lead")?.length ?? 0;
    expect(legs).toBeGreaterThan(0);
    await vi.waitFor(() => expect(scene.said.lead?.at(-1)).toBe(false), WAIT);
    expect(drawnWays(scene.anchors).size).toBe(0);
    // A city that is taken down half way through a walk leaves no path behind.
    scene.set([LEAD], "testing");
    await vi.waitFor(() => expect(drawnWays(scene.anchors).size).toBe(1), WAIT);
    await scene.unmount();
    gone = true;
    expect(drawnWays(scene.anchors).size).toBe(0);
  } finally {
    if (!gone) await scene.unmount();
  }
});
