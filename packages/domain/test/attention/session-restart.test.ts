import type { StoredEnvelope } from "@taskville/protocol";
import { describe, expect, it } from "vitest";
import { replay } from "../../src/reducer/index.ts";
import { attention, presence } from "../../src/selectors/index.ts";
import { deepFreeze, type Emit, type EnvelopeFields, eventStream } from "./envelopes.ts";

// M11.07 (issue 575): a session that starts again leaves its earlier run behind, and a turn result
// speaks only for the session it came from.

const AGENT = "claude-code:s1";
const one = { agentId: AGENT, sessionId: "s1" };
const two = { agentId: AGENT, sessionId: "s2" };
const at = (second: number) => new Date(Date.UTC(2026, 9, 30, 10, 0, second)).toISOString();
const NOW = Date.parse(at(59));

const run = (events: readonly StoredEnvelope[]) => deepFreeze(replay("p1", events));
const kinds = (events: readonly StoredEnvelope[]) => attention(run(events), NOW).map((r) => r.kind);
const call = (toolCallId: string) => ({ toolCallId, toolName: "Bash" });

describe("a session that starts again", () => {
  it.each(["session.turn_failed", "session.turn_ended", "session.idle_prompt"] as const)(
    "drops the %s of its earlier run",
    (type) => {
      const emit = eventStream();
      const events = [
        emit("session.started", {}, one),
        emit(type, {}, one),
        emit("session.ended", {}, one),
        emit("session.started", {}, one),
      ];
      expect(kinds(events)).toEqual([]);
      expect(run(events).agents[AGENT]).not.toHaveProperty("lastTurn");
      expect(presence(run(events), AGENT)).toBe("unknown");
    },
  );

  it("drops the failure count of its earlier run", () => {
    const emit = eventStream();
    const failed = (id: string) => [
      emit("tool_call.started", call(id), one),
      emit("tool_call.finished", { toolCallId: id, phase: "failed" }, one),
    ];
    const events = [
      emit("session.started", {}, one),
      ...["a", "b", "c"].flatMap(failed),
      emit("session.ended", {}, one),
      emit("session.started", {}, one),
    ];
    expect(kinds(events.slice(0, -2))).toEqual(["tool_failures"]);
    expect(kinds(events)).toEqual([]);
    expect(run(events).agents[AGENT]?.toolCallCount).toBe(3);
  });

  it("closes a call that arrived after its end", () => {
    const emit = eventStream();
    const events = [
      emit("session.started", {}, one),
      emit("session.ended", {}, one),
      emit("tool_call.started", call("t1"), one),
      emit("session.started", {}, one),
    ];
    expect(run(events).toolCalls.t1).toMatchObject({ phase: "unfinished", finishedAt: at(4) });
    expect(presence(run(events), AGENT)).toBe("unknown");
  });

  it.each([true, false])("does not run a call of its earlier run again (late: %s)", (late) => {
    const emit = eventStream();
    const events = [
      emit("session.started", {}, one),
      emit("session.ended", {}, { ...one, occurredAt: at(10) }),
      emit("session.started", {}, { ...one, occurredAt: at(20) }),
      emit("tool_call.started", call("t1"), { ...one, occurredAt: at(5), late }),
    ];
    const state = run(events);
    expect(state.toolCalls.t1).toMatchObject({ phase: "unfinished", finishedAt: at(20) });
    expect(state.agents[AGENT]?.toolCallCount).toBe(1);
    expect(state.sessions.s1).not.toHaveProperty("lastLiveWorkAt");
    expect(presence(state, AGENT)).toBe("unknown");
    const finished = run([
      ...events,
      emit(
        "tool_call.finished",
        { toolCallId: "t1", phase: "failed" },
        { ...one, occurredAt: at(6), late },
      ),
    ]);
    expect(finished.toolCalls.t1).toMatchObject({ phase: "failed", toolName: "Bash" });
    expect(finished.agents[AGENT]?.consecutiveToolFailures).toBe(0);
  });

  it("ignores a turn result of its earlier run that arrives afterward", () => {
    const emit = eventStream();
    const events = [
      emit("session.started", {}, one),
      emit("session.ended", {}, { ...one, occurredAt: at(10) }),
      emit("session.started", {}, { ...one, occurredAt: at(20) }),
      emit("session.turn_failed", {}, { ...one, occurredAt: at(9) }),
    ];
    expect(kinds(events)).toEqual([]);
  });

  it("keeps the newer finished call when an old start is replayed", () => {
    const emit = eventStream();
    const events = [
      emit("session.started", {}, one),
      emit("session.ended", {}, { ...one, occurredAt: at(10) }),
      emit("session.started", {}, { ...one, occurredAt: at(20) }),
      emit("tool_call.started", call("new"), { ...one, occurredAt: at(21) }),
      emit(
        "tool_call.finished",
        { toolCallId: "new", phase: "succeeded" },
        { ...one, occurredAt: at(22) },
      ),
      emit("tool_call.started", call("old"), { ...one, occurredAt: at(5), late: true }),
    ];
    expect(Object.keys(run(events).toolCalls)).toEqual(["new"]);
    expect(run(events).agents[AGENT]?.toolCallCount).toBe(2);
  });

  it("keeps what the new run already did when its start arrives after it", () => {
    const emit = eventStream();
    const events = [
      emit("session.started", {}, one),
      emit("session.ended", {}, { ...one, occurredAt: at(10) }),
      emit("tool_call.started", call("t1"), { ...one, occurredAt: at(21) }),
      emit("session.started", {}, { ...one, occurredAt: at(20) }),
    ];
    expect(run(events).toolCalls.t1?.phase).toBe("running");
    expect(presence(run(events), AGENT)).toBe("working");
    expect(run(events).sessions.s1?.lastLiveWorkAt).toBe(at(21));
  });

  it("keeps the activity the new run already reported", () => {
    const emit = eventStream();
    const events = [
      emit("session.started", {}, one),
      emit("session.ended", {}, { ...one, occurredAt: at(10) }),
      emit("activity.started", { activity: "testing" }, { ...one, occurredAt: at(21) }),
      emit("session.started", {}, { ...one, occurredAt: at(20) }),
    ];
    expect(run(events).activity[AGENT]).toMatchObject({ activity: "testing", since: at(21) });
  });

  // A resumed session, then one event of the earlier run that was only recorded now.
  const resumed = (emit: ReturnType<typeof eventStream>) => [
    emit("session.started", {}, one),
    emit("session.ended", {}, { ...one, occurredAt: at(10) }),
    emit("session.started", {}, { ...one, occurredAt: at(20) }),
    emit("tool_call.started", call("new"), { ...one, occurredAt: at(21) }),
  ];

  it("keeps a new tool running when the earlier run's Stop arrives", () => {
    const emit = eventStream();
    const events = [
      ...resumed(emit),
      emit("session.turn_ended", {}, { ...one, occurredAt: at(9) }),
      emit("activity.ended", {}, { ...one, occurredAt: at(9) }),
    ];
    expect(run(events).toolCalls.new?.phase).toBe("running");
    expect(presence(run(events), AGENT)).toBe("working");
    expect(run(events).activity[AGENT]?.activity).toBe("unknown");
  });

  it("keeps the new run's finished call when an older result arrives", () => {
    const emit = eventStream();
    const events = [
      ...resumed(emit),
      emit(
        "tool_call.finished",
        { toolCallId: "new", phase: "succeeded" },
        { ...one, occurredAt: at(22) },
      ),
      emit(
        "tool_call.finished",
        { toolCallId: "old", phase: "failed" },
        { ...one, occurredAt: at(8) },
      ),
    ];
    expect(Object.keys(run(events).toolCalls)).toEqual(["new"]);
    expect(run(events).agents[AGENT]?.consecutiveToolFailures).toBe(0);
  });

  it("closes an old call of an unregistered helper, and not of a registered one", () => {
    const phase = (registered: boolean) => {
      const emit = eventStream();
      const helper = { agentId: `${AGENT}:h1`, sessionId: "s1" };
      const events = [
        ...resumed(emit),
        ...(registered
          ? [
              emit(
                "agent.registered",
                { sourceAgentId: "h1", displayName: "Explore", role: "Explore", kind: "subagent" },
                { ...helper, occurredAt: at(4) },
              ),
            ]
          : []),
        emit("tool_call.started", call("h"), { ...helper, occurredAt: at(5) }),
      ];
      return run(events).toolCalls.h?.phase;
    };
    expect([phase(false), phase(true)]).toEqual(["unfinished", "running"]);
  });

  it("keeps the new run's failure when its start arrives after it", () => {
    const emit = eventStream();
    const failed = (id: string, second: number) => [
      emit("tool_call.started", call(id), { ...one, occurredAt: at(second) }),
      emit(
        "tool_call.finished",
        { toolCallId: id, phase: "failed" },
        { ...one, occurredAt: at(second) },
      ),
    ];
    const events = [
      emit("session.started", {}, { ...one, occurredAt: at(1) }),
      ...failed("a", 2),
      ...failed("b", 3),
      emit("session.ended", {}, { ...one, occurredAt: at(10) }),
      ...failed("c", 21),
      emit("session.started", {}, { ...one, occurredAt: at(20) }),
    ];
    expect(run(events).agents[AGENT]?.consecutiveToolFailures).toBe(1);
    expect(kinds([...events, ...failed("d", 22), ...failed("e", 23)])).toEqual(["tool_failures"]);
  });

  it("clears nothing when the first start arrives late", () => {
    const emit = eventStream();
    const events = [
      emit("tool_call.started", call("t1"), { ...one, occurredAt: at(1) }),
      emit("session.turn_failed", {}, { ...two, occurredAt: at(2) }),
      emit("tool_call.started", call("t2"), { ...one, occurredAt: at(3) }),
      emit("session.started", {}, { ...one, occurredAt: at(4) }),
    ];
    const state = run(events);
    expect(state.toolCalls.t2?.phase).toBe("running");
    expect(state.agents[AGENT]?.lastTurn).toBe("failed");
  });
});

describe("events around a restart that arrive out of order", () => {
  const start = (second: number) => (emit: Emit) =>
    emit("session.started", {}, { ...one, occurredAt: at(second) });
  const end = (second: number) => (emit: Emit) =>
    emit("session.ended", {}, { ...one, occurredAt: at(second) });
  const begin =
    (id: string, second: number, who: EnvelopeFields = one) =>
    (emit: Emit) =>
      emit("tool_call.started", call(id), { ...who, occurredAt: at(second) });
  const finish =
    (id: string, second: number, phase: "failed" | "succeeded" = "failed", who = one) =>
    (emit: Emit) =>
      emit("tool_call.finished", { toolCallId: id, phase }, { ...who, occurredAt: at(second) });
  const build = (...steps: ((emit: Emit) => StoredEnvelope)[]) => {
    const emit = eventStream();
    return steps.map((step) => step(emit));
  };

  it("counts every failure of the new run when its start arrives after them", () => {
    const old = [start(1), finish("a", 2), finish("b", 3), end(10)];
    const events = build(...old, finish("c", 21), finish("d", 22), start(20));
    expect(run(events).agents[AGENT]?.consecutiveToolFailures).toBe(2);
    const more = build(...old, finish("c", 21), finish("d", 22), start(20), finish("e", 23));
    expect(kinds(more)).toEqual(["tool_failures"]);
  });

  it("does not add the earlier run's failures to the new run's before its start arrives", () => {
    const events = build(start(1), finish("a", 2), finish("b", 3), end(10), finish("c", 21));
    expect(kinds(events)).toEqual([]);
  });

  it("keeps the new run's result over an old call that arrived after the end", () => {
    const events = build(
      start(1),
      end(10),
      begin("old", 5),
      finish("new", 21, "succeeded"),
      start(20),
    );
    expect(Object.values(run(events).toolCalls).map((c) => [c.id, c.phase])).toEqual([
      ["new", "succeeded"],
    ]);
  });

  it("keeps a resumed session open when the earlier run's end arrives after its start", () => {
    const events = build(start(1), begin("old", 5), start(20), begin("new", 21), end(10));
    const state = run(events);
    expect(state.sessions.s1).not.toHaveProperty("endedAt");
    expect(state.toolCalls.new?.phase).toBe("running");
    expect(state.toolCalls.old?.phase).toBe("unfinished");
    expect(presence(state, AGENT)).toBe("working");
  });

  it("still ends a resumed session at its own end", () => {
    const state = run(build(start(1), start(20), end(10), end(30)));
    expect(state.sessions.s1?.endedAt).toBe(at(30));
  });

  it("drops the earlier run's failed turn when its end arrives after the new start", () => {
    const failed = (emit: Emit) => emit("session.turn_failed", {}, { ...one, occurredAt: at(5) });
    expect(kinds(build(start(1), failed, start(20), end(10)))).toEqual([]);
  });

  it("does not warn about old failures of an unregistered helper after a restart", () => {
    const helper = { ...one, agentId: "claude-code:s1:h1" };
    const events = build(
      start(1),
      end(10),
      start(20),
      finish("a", 5, "failed", helper),
      finish("b", 6, "failed", helper),
      finish("c", 7, "failed", helper),
    );
    expect(kinds(events)).toEqual([]);
    expect(run(events).toolCalls.c?.phase).toBe("failed");
  });

  it.each(["claude-code", "codex"])("never gives a %s helper its parent's session", (runtime) => {
    const main = { agentId: `${runtime}:s1`, sessionId: "s1", sourceId: runtime };
    const events = build(begin("h", 5, { ...main, agentId: `${runtime}:s1:h1` }), (emit) =>
      emit("session.started", {}, { ...main, occurredAt: at(4) }),
    );
    expect(run(events).sessions.s1?.agentId).toBe(`${runtime}:s1`);
  });
});

describe("two open sessions of one agent", () => {
  const both = (emit: ReturnType<typeof eventStream>, extra: EnvelopeFields = {}) => [
    emit("session.started", {}, { ...one, ...extra }),
    emit("session.started", {}, two),
  ];

  it("keeps one session's turn result when the other starts again", () => {
    const emit = eventStream();
    const events = [
      ...both(emit),
      emit("session.turn_failed", {}, two),
      emit("session.ended", {}, one),
      emit("session.started", {}, one),
    ];
    expect(kinds(events)).toEqual(["stop_failure"]);
  });

  it.each(["session.turn_ended", "session.idle_prompt"] as const)(
    "works on in one session after a %s in the other",
    (type) => {
      const emit = eventStream();
      const events = [
        ...both(emit),
        emit("tool_call.started", call("t1"), one),
        emit(type, {}, two),
      ];
      expect(presence(run(events), AGENT)).toBe("working");
      expect(kinds(events)).toEqual([]);
      const done = [...events, emit("session.turn_ended", {}, one)];
      expect(presence(run(done), AGENT)).toBe("waiting");
      expect(kinds(done)).toEqual(["turn_ended"]);
    },
  );

  it("still shows a failed turn while the other session works", () => {
    const emit = eventStream();
    const events = [
      ...both(emit),
      emit("tool_call.started", call("t1"), one),
      emit("session.turn_failed", {}, two),
    ];
    expect(presence(run(events), AGENT)).toBe("failed");
    expect(kinds(events)).toEqual(["stop_failure"]);
  });
});
