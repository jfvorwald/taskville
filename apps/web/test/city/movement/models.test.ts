import { describe, expect, it } from "vitest";
import type { AgentLabelEntry, Placement } from "../../../src/city/agents/index.ts";
import { DEFAULT_ACTIVITY_AREAS, resolveActivityAreas } from "../../../src/city/movement/areas.ts";
import { createLabelStore, labelRows } from "../../../src/city/movement/labels.ts";
import {
  type AgentActivity,
  agentCounts,
  buildModels,
  listEntries,
  type ModelInput,
} from "../../../src/city/movement/models.ts";
import {
  type Agent,
  type Attention,
  attention,
  initialState,
  type ProjectState,
  reduce,
} from "../../../src/data/domain.ts";
import { eventBuilder, PROJECT } from "../../data/fake-engine.ts";

const T = "2026-10-31T10:00:00.000Z";

function agent(id: string, extra: Partial<Agent> = {}): Agent {
  return {
    id,
    sourceId: "demo:7",
    sourceAgentId: id,
    displayName: id.toUpperCase(),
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

function activity(agentId: string, value: AgentActivity["activity"]): AgentActivity {
  return { agentId, activity: value, heuristic: false, since: T, openSessionCount: 1 };
}

const pool = () => {
  const placements = new Map<string, Placement>();
  return (id: string) => {
    let p = placements.get(id);
    if (!p) {
      p = { x: 0, y: 0, z: 0, heading: 0 };
      placements.set(id, p);
    }
    return p;
  };
};

describe("store to agents and navigation", () => {
  const input: ModelInput = {
    agents: [
      agent("ada", { kind: "lead", teamId: "t1" }),
      agent("dee"),
      agent("sub", { kind: "subagent", parentAgentId: "ada", role: "security-reviewer" }),
      agent("subsub", { kind: "subagent", parentAgentId: "sub", role: "Explore" }),
      agent("gone", { finishedAt: T }),
    ],
    activity: {
      ada: activity("ada", "dispatching"),
      dee: activity("dee", "testing"),
      sub: activity("sub", "reviewing"),
    },
    attention: [
      {
        agentId: "dee",
        level: "needs_you",
        kind: "permission",
        since: T,
        heuristic: false,
      } as Attention,
      { agentId: "dee", level: "waiting", kind: "turn_ended", since: T, heuristic: false },
      { agentId: "ada", level: "trouble", kind: "silent", since: T, heuristic: true },
    ],
  };

  it("maps each live non-subagent to a view with a stable placement, and finished agents leave", () => {
    const placementFor = pool();
    const { views, intents } = buildModels(input, DEFAULT_ACTIVITY_AREAS, placementFor);
    // Subagents are drawn by the crew layer, so they have no block-agent view here (M5.02).
    expect(views.map((v) => v.id)).toEqual(["ada", "dee"]);
    // They keep their navigation intents, so the navigator still knows them.
    expect(intents.map((i) => i.id)).toEqual(["ada", "dee", "sub", "subsub"]);

    const [ada, dee] = views;
    expect(ada).toMatchObject({ kind: "lead", teamId: "t1", activity: "dispatching", depth: 0 });
    expect(ada?.attention).toMatchObject({ level: "trouble", heuristic: true });
    expect(dee).toMatchObject({ displayName: "DEE", activity: "testing" });
    // The most urgent record wins.
    expect(dee?.attention?.level).toBe("needs_you");
    expect(dee?.placement).toBe(placementFor("dee"));

    // A second build reuses the placement objects navigation mutates.
    const again = buildModels(input, DEFAULT_ACTIVITY_AREAS, placementFor);
    expect(again.views[1]?.placement).toBe(dee?.placement);
  });

  it("rests a body that waits for an answer or shows no work, whatever was recorded", () => {
    const { views } = buildModels(
      {
        agents: [agent("busy"), agent("asking"), agent("fresh")],
        activity: {
          busy: activity("busy", "implementing"),
          asking: activity("asking", "implementing"),
        },
        attention: [
          { agentId: "asking", level: "needs_you", kind: "permission", since: T, heuristic: false },
        ],
      },
      DEFAULT_ACTIVITY_AREAS,
      pool(),
    );
    expect(views.map((v) => [v.id, v.activity, v.atWork])).toEqual([
      ["busy", "implementing", true],
      ["asking", "implementing", false],
      ["fresh", "unknown", false],
    ]);
  });

  it("draws a subagent once: no block-agent view at any depth, intent kept", () => {
    const { views, intents } = buildModels(input, DEFAULT_ACTIVITY_AREAS, pool());
    expect(views.some((v) => v.kind === "subagent")).toBe(false);
    expect(views.map((v) => v.id)).not.toContain("sub");
    expect(views.map((v) => v.id)).not.toContain("subsub");
    expect(intents.find((i) => i.id === "sub")).toEqual({
      id: "sub",
      area: "security",
      hold: false,
      rest: "working",
      parentId: "ada",
    });
    expect(intents.find((i) => i.id === "subsub")).toMatchObject({ parentId: "sub" });
  });

  it("leaves leads, teammates and solo sessions as block-agent views", () => {
    const { views, intents } = buildModels(
      {
        agents: [
          agent("lead1", { kind: "lead", teamId: "t1" }),
          agent("mate", { kind: "teammate", teamId: "t1", parentAgentId: "lead1" }),
          agent("solo"),
          agent("kid", { kind: "subagent", parentAgentId: "solo" }),
        ],
        activity: {},
        attention: [],
      },
      DEFAULT_ACTIVITY_AREAS,
      pool(),
    );
    expect(views.map((v) => [v.id, v.kind])).toEqual([
      ["lead1", "lead"],
      ["mate", "teammate"],
      ["solo", "session"],
    ]);
    expect(intents.map((i) => i.id)).toEqual(["lead1", "mate", "solo", "kid"]);
  });

  it("keeps the block view of a subagent with no known parent, so it never vanishes", () => {
    // No parent recorded, and a parent id that is not in the store: neither has a door to walk
    // out of, and the crew layer has nothing to anchor a bot to, so each stays a block agent.
    const { views, intents } = buildModels(
      {
        agents: [
          agent("orphan", { kind: "subagent", role: "Explore" }),
          agent("lost", { kind: "subagent", parentAgentId: "nobody", role: "Explore" }),
        ],
        activity: { orphan: activity("orphan", "reviewing") },
        attention: [],
      },
      DEFAULT_ACTIVITY_AREAS,
      pool(),
    );
    expect(views.map((v) => [v.id, v.kind])).toEqual([
      ["orphan", "subagent"],
      ["lost", "subagent"],
    ]);
    expect(views[0]?.agentType).toBe("Explore");
    expect(intents.map((i) => i.id)).toEqual(["orphan", "lost"]);
  });

  it("keeps a subagent's needs-you hold in its intent, though it has no view", () => {
    const { views, intents } = buildModels(
      {
        agents: [agent("solo"), agent("kid", { kind: "subagent", parentAgentId: "solo" })],
        activity: {},
        attention: [
          { agentId: "kid", level: "needs_you", kind: "permission", since: T, heuristic: false },
        ],
      },
      DEFAULT_ACTIVITY_AREAS,
      pool(),
    );
    expect(views.map((v) => v.id)).toEqual(["solo"]);
    expect(intents.find((i) => i.id === "kid")?.hold).toBe(true);
  });

  it("derives destinations, holds and rest states from the recorded state", () => {
    const { intents } = buildModels(input, DEFAULT_ACTIVITY_AREAS, pool());
    expect(intents).toEqual([
      { id: "ada", area: "dispatch", hold: false, rest: "working" },
      { id: "dee", area: "test_lab", hold: true, rest: "working" },
      { id: "sub", area: "security", hold: false, rest: "working", parentId: "ada" },
      // M11.06: nothing was observed, so it is not shown at work.
      { id: "subsub", area: null, hold: false, rest: "idle", parentId: "sub" },
    ]);
    const waiting = buildModels(
      {
        agents: [agent("a"), agent("b")],
        activity: { a: activity("a", "idle"), b: activity("b", "implementing") },
        attention: [
          { agentId: "b", level: "waiting", kind: "turn_ended", since: T, heuristic: false },
        ],
      },
      DEFAULT_ACTIVITY_AREAS,
      pool(),
    );
    expect(waiting.intents.map((i) => i.rest)).toEqual(["idle", "waiting"]);
  });

  it("counts working agents and agents that need you for the header", () => {
    // M11.06: ada, dee and sub were observed working. subsub has no evidence and gone finished.
    const state = {
      ...initialState("p1"),
      agents: Object.fromEntries(input.agents.map((a) => [a.id, a])),
      activity: input.activity,
    } as ProjectState;
    expect(agentCounts(state, { needsYou: 1, trouble: 1, waiting: 1 })).toEqual({
      active: 3,
      needsYou: 1,
    });
    expect(agentCounts(null, { needsYou: 0, trouble: 0, waiting: 0 })).toEqual({
      active: 0,
      needsYou: 0,
    });
  });
});

describe("agent labels", () => {
  const entry = (id: string, status: string): AgentLabelEntry => ({
    id,
    name: id,
    status,
    anchor: { x: 0, y: 0, z: 0, heading: 0 },
    offsetY: 1.25,
  });

  it("shows the recorded status at once while the agent is still walking, with an on-the-way mark", () => {
    const rows = labelRows(
      [entry("dee", "Testing"), entry("ada", "Needs you")],
      (id) =>
        id === "dee" ? { state: "walking", onTheWay: true } : { state: "stuck", onTheWay: false },
      new Set(["ada"]),
    );
    expect(rows).toEqual([
      {
        id: "dee",
        name: "dee",
        status: "Testing",
        onTheWay: true,
        state: "walking",
        urgent: false,
      },
      {
        id: "ada",
        name: "ada",
        status: "Needs you",
        onTheWay: false,
        state: "stuck",
        urgent: true,
      },
    ]);
  });

  it("keeps its snapshot reference until the rows change", () => {
    const store = createLabelStore();
    let calls = 0;
    store.subscribe(() => calls++);
    const rows = labelRows([entry("a", "Testing")], () => ({ state: "working", onTheWay: false }));
    store.set(rows);
    const first = store.getSnapshot();
    store.set(labelRows([entry("a", "Testing")], () => ({ state: "working", onTheWay: false })));
    expect(store.getSnapshot()).toBe(first);
    expect(calls).toBe(1);
    store.set(labelRows([entry("a", "Testing")], () => ({ state: "walking", onTheWay: true })));
    expect(store.getSnapshot()).not.toBe(first);
    expect(calls).toBe(2);
  });
});

describe("attention wiring into the agent view", () => {
  const MIN = 60_000;
  const SEEN = "2026-05-01T10:00:00.000Z";
  const SEEN_MS = Date.parse(SEEN);

  /** A real silent-trouble record: `since` is `lastSeenAt`, `reason.text` comes from the selector. */
  function silentRecord(now: number): Attention {
    const quiet = {
      id: "a1",
      connection: "connected" as const,
      lastSeenAt: SEEN,
      consecutiveToolFailures: 0,
    };
    const found = attention({ agents: { a1: quiet }, requests: {} }, now);
    const first = found[0];
    if (first === undefined) throw new Error("no attention record");
    return first;
  }

  const build = (record: Attention) =>
    buildModels(
      { agents: [agent("a1")], activity: { a1: activity("a1", "idle") }, attention: [record] },
      DEFAULT_ACTIVITY_AREAS,
      pool(),
    ).views[0]?.attention;

  it("carries the parsed since, the kind and the selector's quiet text onto the view", () => {
    const view = build(silentRecord(SEEN_MS + 12 * MIN));
    expect(view?.sinceMs).toBe(Date.parse(SEEN));
    expect(view?.kind).toBe("silent");
    expect(view?.level).toBe("trouble");
    expect(view?.detail).toBe("quiet for 12 min");
  });

  it("leaves sinceMs off the view when since does not parse", () => {
    const view = build({ ...silentRecord(SEEN_MS + 12 * MIN), since: "not a date" });
    expect(view).toBeDefined();
    expect(view).not.toHaveProperty("sinceMs");
  });

  it("carries that a wait is uncertain onto the view", () => {
    const record = { agentId: "a1", level: "needs_you", kind: "permission" } as const;
    expect(build({ ...record, since: SEEN, heuristic: false, waitUncertain: true })).toMatchObject({
      waitUncertain: true,
      heuristic: false,
    });
  });
});

// M11.06: the moving bodies follow the recorded activity's certainty and the same closure rule as
// the CLI and the header.
describe("presence in the moving bodies", () => {
  it("keeps the heuristic flag of an inferred activity on the view", () => {
    const { views } = buildModels(
      {
        agents: [agent("a"), agent("b")],
        activity: {
          a: { ...activity("a", "testing"), heuristic: true },
          b: activity("b", "testing"),
        },
        attention: [],
      },
      DEFAULT_ACTIVITY_AREAS,
      pool(),
    );
    expect(views.map((v) => (v as { activityHeuristic?: boolean }).activityHeuristic)).toEqual([
      true,
      undefined,
    ]);
  });

  it("walks a closed main session out and keeps its working helper", () => {
    const emit = eventBuilder();
    const state = [
      emit("agent.registered", "main"),
      emit("agent.registered", "helper", { kind: "subagent", parentAgentId: "main" }),
      {
        ...emit("agent.connected", "main"),
        type: "session.ended",
        payload: {},
        sessionId: "s-main",
      } as never,
    ].reduce(reduce, initialState(PROJECT));
    // What `CityAgents` holds for this state.
    const held = {
      agents: Object.values(state.agents),
      activity: state.activity,
      attention: attention(state, Date.parse("2026-10-30T10:01:00Z")),
      sessions: state.sessions,
      toolCalls: state.toolCalls,
    };
    const { intents } = buildModels(held, DEFAULT_ACTIVITY_AREAS, pool());
    expect(intents.map((i) => i.id)).toEqual(["helper"]);
  });

  const needsYou = (agentId: string): Attention => ({
    agentId,
    level: "needs_you",
    kind: "permission",
    since: T,
    requestId: `r-${agentId}`,
    heuristic: false,
  });
  const ended = (agentId: string) => ({ id: `s-${agentId}`, agentId, endedAt: T });
  const closedActivity = (agentId: string): AgentActivity => ({
    ...activity(agentId, "idle"),
    openSessionCount: 0,
  });

  it("gives a closed agent with an open decision a row, and no body or intent", () => {
    const { views, crew, intents, closed } = buildModels(
      {
        agents: [
          agent("main"),
          agent("quiet"),
          agent("lead"),
          agent("kid", { kind: "subagent", parentAgentId: "lead", finishedAt: T }),
          agent("done", { kind: "subagent", parentAgentId: "lead", finishedAt: T }),
        ],
        activity: { main: closedActivity("main"), quiet: closedActivity("quiet") },
        sessions: { "s-main": ended("main"), "s-quiet": ended("quiet") } as never,
        toolCalls: {},
        attention: [needsYou("main"), needsYou("kid")],
      },
      DEFAULT_ACTIVITY_AREAS,
      pool(),
    );
    expect([views.map((v) => v.id), crew, intents.map((i) => i.id)]).toEqual([
      ["lead"],
      [],
      ["lead"],
    ]);
    expect(closed.views.map((v) => [v.id, v.attention?.level])).toEqual([["main", "needs_you"]]);
    expect(closed.crew.map((v) => [v.id, v.attention?.level])).toEqual([["kid", "needs_you"]]);
  });

  it("rests an agent as working only when work was observed", () => {
    const running = {
      id: "t1",
      agentId: "tool",
      phase: "running",
      filePaths: [],
      evidenceIds: [],
      startedAt: T,
      startSeq: 1,
    };
    const { intents } = buildModels(
      {
        agents: [
          agent("unknown"),
          agent("failed", { lastTurn: "failed", lastTurnAt: T }),
          agent("stopped", { lastTurn: "ended", lastTurnAt: T }),
          agent("tool"),
          agent("busy"),
        ],
        activity: {
          failed: activity("failed", "implementing"),
          stopped: activity("stopped", "implementing"),
          busy: activity("busy", "implementing"),
        },
        sessions: {},
        toolCalls: { t1: running } as never,
        attention: [],
      },
      DEFAULT_ACTIVITY_AREAS,
      pool(),
    );
    expect(intents.map((i) => [i.id, i.rest])).toEqual([
      ["unknown", "idle"],
      ["failed", "idle"],
      ["stopped", "waiting"],
      ["tool", "working"],
      ["busy", "working"],
    ]);
  });
});

describe("one agent list row per agent (M11.06)", () => {
  const row = (id: string, status: string) => ({ id, status });

  it("puts a closed agent's decision in place of the row of its departing body", () => {
    expect(
      listEntries(
        [row("main", "Implementing"), row("lead", "Idle")],
        [],
        [row("main", "Needs you"), row("gone", "Needs you")],
      ),
    ).toEqual([row("lead", "Idle"), row("main", "Needs you"), row("gone", "Needs you")]);
  });

  it("keeps the crew layer's row while its bot is still drawn", () => {
    expect(
      listEntries([], [row("kid", "Completed; Needs you")], [row("kid", "Needs you")]),
    ).toEqual([row("kid", "Completed; Needs you")]);
  });
});

describe("a destination that was guessed (M11.16)", () => {
  const guess = (area: AgentActivity["activity"]) => ({
    ...activity("x", area),
    heuristic: true,
  });
  const intentOf = (extra: Partial<Agent>, table: ReturnType<typeof resolveActivityAreas>) =>
    buildModels(
      {
        agents: [agent("x", extra), agent("lead", { kind: "lead" })],
        activity: { x: guess("testing") },
        attention: [],
      },
      table,
      pool(),
    ).intents.find((i) => i.id === "x");
  // An override that also sends the unknown activity somewhere.
  const table = resolveActivityAreas({ activities: { unknown: "archives" } });

  it("is one that an inferred activity supplied, whatever the unknown activity maps to", () => {
    expect(intentOf({}, table)).toMatchObject({ area: "test_lab", guessed: true });
    const worker = { kind: "subagent", parentAgentId: "lead", role: "Explore" } as const;
    expect(intentOf(worker, table)).toMatchObject({ area: "test_lab", guessed: true });
  });

  it("is not one that a role rule supplied", () => {
    const reviewer = { kind: "subagent", parentAgentId: "lead", role: "code-reviewer" } as const;
    expect(intentOf(reviewer, table)?.area).toBe("review");
    expect(intentOf(reviewer, table)?.guessed).toBeUndefined();
  });
});
