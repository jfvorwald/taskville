import { describe, expect, it } from "vitest";
import { initialState, reduce } from "../../src/data/domain.ts";
import { createDataStore } from "../../src/data/store.ts";
import { eventBuilder, PROJECT, registered } from "./fake-engine.ts";

const NOW = Date.parse("2026-10-30T10:30:00Z");

describe("data store", () => {
  it("starts empty and connecting", () => {
    const store = createDataStore({ now: () => NOW });
    const s = store.getState();
    expect(s).toMatchObject({
      state: null,
      cursor: 0,
      connection: "connecting",
      error: null,
      agents: [],
      selectedAgentId: null,
    });
    expect(s.counts).toEqual({ needsYou: 0, trouble: 0, waiting: 0 });
  });

  it("derives agents, attention and header counts from the reducer state on each event", () => {
    const emit = eventBuilder();
    const store = createDataStore({ now: () => NOW });
    store.getState().reset(PROJECT);
    store.getState().applySnapshotState(initialState(PROJECT));
    for (const event of registered(emit, "a1", "a2")) store.getState().applyEvent(event);
    store.getState().applyEvent(emit("session.turn_failed", "a2"));

    const s = store.getState();
    expect(s.cursor).toBe(3);
    expect(s.agents.map((a) => a.id)).toEqual(["a1", "a2"]);
    expect(s.counts.trouble).toBe(1);
    expect(s.attention.map((a) => [a.agentId, a.level])).toEqual([["a2", "trouble"]]);
  });

  it("keeps the agents reference when attention is refreshed and no agent changed", () => {
    const emit = eventBuilder();
    const store = createDataStore({ now: () => NOW });
    store.getState().reset(PROJECT);
    store
      .getState()
      .applySnapshotState(registered(emit, "a1").reduce(reduce, initialState(PROJECT)));
    const before = store.getState().agents;
    store.getState().refreshAttention();
    expect(store.getState().agents).toBe(before);
    store.getState().applyEvent(emit("agent.connected", "a1"));
    expect(store.getState().agents).not.toBe(before);
  });

  it("selects and clears an agent for navigation", () => {
    const store = createDataStore({ now: () => NOW });
    store.getState().select("a1");
    expect(store.getState().selectedAgentId).toBe("a1");
    store.getState().select(null);
    expect(store.getState().selectedAgentId).toBeNull();
  });

  it("reset to another project clears the view", () => {
    const emit = eventBuilder();
    const store = createDataStore({ now: () => NOW });
    store.getState().reset(PROJECT);
    store.getState().applySnapshotState(initialState(PROJECT));
    store.getState().applyEvent(registered(emit, "a1")[0] as never);
    store.getState().select("a1");
    store.getState().reset("other");
    expect(store.getState()).toMatchObject({
      projectId: "other",
      state: null,
      agents: [],
      selectedAgentId: null,
      connection: "connecting",
    });
  });

  it("recomputes attention when a session ends without changing the agent (M11.06)", () => {
    const emit = eventBuilder();
    const store = createDataStore({ now: () => NOW });
    store.getState().reset(PROJECT);
    store.getState().applySnapshotState(initialState(PROJECT));
    for (const event of registered(emit, "a1")) store.getState().applyEvent(event);
    const stopped = emit("session.turn_failed", "a1");
    store.getState().applyEvent(stopped);
    expect(store.getState().counts.trouble).toBe(1);
    const agents = store.getState().agents;
    // The same instant as the last event, so nothing about the agent itself moves.
    store.getState().applyEvent({
      ...emit("agent.connected", "a1"),
      type: "session.ended",
      payload: {},
      occurredAt: stopped.occurredAt,
    } as never);
    expect(store.getState().agents).toBe(agents);
    expect(store.getState().attention).toEqual([]);
    expect(store.getState().counts.trouble).toBe(0);
  });

  it("shows the wait again when a late tool call ends without changing the agent", () => {
    const emit = eventBuilder();
    const store = createDataStore({ now: () => NOW });
    store.getState().reset(PROJECT);
    store.getState().applySnapshotState(initialState(PROJECT));
    for (const event of registered(emit, "a1")) store.getState().applyEvent(event);
    const idle = {
      ...emit("agent.connected", "a1"),
      type: "session.idle_prompt",
      payload: {},
    } as const;
    const at = (ms: number) => new Date(Date.parse(idle.occurredAt) + ms).toISOString();
    const tool = (type: string, payload: object, ms: number) =>
      ({
        ...emit("agent.connected", "a1"),
        type,
        payload: { toolCallId: "t1", ...payload },
        occurredAt: at(ms),
        late: true,
      }) as never;
    store.getState().applyEvent(idle as never);
    store.getState().applyEvent({ ...emit("agent.connected", "a1"), occurredAt: at(30_000) });
    expect(store.getState().counts.waiting).toBe(1);
    store.getState().applyEvent(tool("tool_call.started", { toolName: "Read" }, 10_000));
    expect(store.getState().counts.waiting).toBe(0);
    const agents = store.getState().agents;
    store.getState().applyEvent(tool("tool_call.finished", { phase: "succeeded" }, 11_000));
    expect(store.getState().agents).toBe(agents);
    expect(store.getState().counts.waiting).toBe(1);
  });

  it("keeps the attention and counts references for an event attention does not read", () => {
    const emit = eventBuilder();
    const store = createDataStore({ now: () => NOW });
    store.getState().reset(PROJECT);
    store
      .getState()
      .applySnapshotState(
        [...registered(emit, "a1"), emit("session.turn_failed", "a1")].reduce(
          reduce,
          initialState(PROJECT),
        ),
      );
    const { attention, counts, cursor } = store.getState();
    // A task event that names no agent and no session.
    const { agentId: _agent, sessionId: _session, ...event } = emit("agent.connected", "a1");
    store
      .getState()
      .applyEvent({ ...event, type: "task.created", taskId: "t1", payload: {} } as never);
    expect(store.getState().cursor).toBeGreaterThan(cursor);
    expect(store.getState().attention).toBe(attention);
    expect(store.getState().counts).toBe(counts);
  });

  it("refreshAttention recomputes time-based attention with the clock", () => {
    let now = Date.parse("2026-10-30T10:05:00Z"); // five minutes after the agent's last event
    const emit = eventBuilder();
    const store = createDataStore({ now: () => now });
    store.getState().reset(PROJECT);
    store
      .getState()
      .applySnapshotState(
        [...registered(emit, "a1"), emit("agent.connected", "a1")].reduce(
          reduce,
          initialState(PROJECT),
        ),
      );
    expect(store.getState().counts.trouble).toBe(0);
    now += 11 * 60_000; // past the 10 minute silent threshold
    store.getState().refreshAttention();
    expect(store.getState().counts.trouble).toBe(1);
  });

  it.each(["stale", "failed"] as const)("reports nobody quiet while %s", (connection) => {
    let now = Date.parse("2026-10-30T10:05:00Z");
    const emit = eventBuilder();
    const store = createDataStore({ now: () => now });
    store.getState().reset(PROJECT);
    const events = [
      ...registered(emit, "a1"),
      emit("agent.connected", "a1"),
      ...registered(emit, "a2"),
      emit("session.turn_failed", "a2"),
    ];
    store.getState().applySnapshotState(events.reduce(reduce, initialState(PROJECT)));
    store.getState().setConnection("live");
    now += 11 * 60_000;
    store.getState().refreshAttention();
    const kinds = () => store.getState().attention.map((r) => r.kind);
    expect(kinds()).toContain("silent");
    expect(store.getState().counts.trouble).toBe(2);

    if (connection === "stale") store.getState().setConnection("stale");
    else store.getState().fail("unauthorized");
    expect(kinds()).toEqual(["stop_failure"]);
    now += 60_000;
    store.getState().refreshAttention();
    expect(kinds()).toEqual(["stop_failure"]);
    expect(store.getState().counts.trouble).toBe(1);

    store.getState().setConnection("live");
    store.getState().refreshAttention();
    expect(kinds()).toContain("silent");
  });
});
