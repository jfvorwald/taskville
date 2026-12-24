import type { StoredEnvelope } from "@taskville/protocol";
import { describe, expect, it } from "vitest";
import { replay } from "../../src/reducer/index.ts";
import { attention, presence } from "../../src/selectors/index.ts";
import { deepFreeze, type EnvelopeFields, eventStream } from "./envelopes.ts";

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
