import type { StoredEnvelope } from "@taskville/protocol";
import { describe, expect, it } from "vitest";
import { replay } from "../../src/reducer/index.ts";
import {
  attention,
  attentionCounts,
  isClosed,
  type Presence,
  presence,
} from "../../src/selectors/index.ts";
import { BRIDGE, deepFreeze, type Emit, ENGINE, eventStream } from "./envelopes.ts";

// M11.06 (issue 574): one answer to "what is this agent doing", and who has left the city.

const MAIN = "claude-code:s1";
const HELPER = "claude-code:s1:h1";
const main = { agentId: MAIN, sessionId: "s1" };
// A helper's events name its parent's session, which it never owns (S-2).
const helper = { agentId: HELPER, sessionId: "s1" };
const NOW = Date.parse("2026-10-30T10:05:00Z");

const run = (events: readonly StoredEnvelope[]) => deepFreeze(replay("p1", events));

const registerMain = (emit: Emit, kind: "session" | "teammate" = "session") =>
  emit("agent.registered", { sourceAgentId: "s1", displayName: "proj", role: "main", kind }, main);

const registerHelper = (emit: Emit) =>
  emit(
    "agent.registered",
    {
      sourceAgentId: "h1",
      displayName: "Explore",
      role: "Explore",
      kind: "subagent",
      parentAgentId: MAIN,
    },
    helper,
  );

/** A main session mid-turn, implementing. */
const working = (emit: Emit) => [
  registerMain(emit),
  emit("session.started", {}, main),
  emit("session.prompt_submitted", {}, main),
  emit("activity.started", { activity: "implementing" }, main),
];

const call = (emit: Emit, id: string, fields = main) =>
  emit("tool_call.started", { toolCallId: id, toolName: "Read" }, fields);

// A bridge-held request outlives its session in the reducer; a telemetry notice does not.
const ask = (emit: Emit, requestId = "r1") =>
  emit("request.opened", { requestId, kind: "permission" }, { ...main, sourceId: BRIDGE });

const of = (events: readonly StoredEnvelope[], id = MAIN): Presence => presence(run(events), id);

describe("a closed session", () => {
  it("lets a separately working helper survive its closed main session", () => {
    const emit = eventStream();
    const state = run([
      ...working(emit),
      registerHelper(emit),
      emit("activity.started", { activity: "researching" }, helper),
      call(emit, "t1", helper),
      emit("session.ended", {}, main),
    ]);
    expect([presence(state, MAIN), presence(state, HELPER)]).toEqual(["closed", "working"]);
    expect([isClosed(state, MAIN), isClosed(state, HELPER)]).toEqual([true, false]);
  });

  it("closes on an end with no Stop, whatever was still running", () => {
    const emit = eventStream();
    expect(of([...working(emit), call(emit, "t1"), emit("session.ended", {}, main)])).toBe(
      "closed",
    );
  });

  it("closes a session first heard of from its end", () => {
    const emit = eventStream();
    expect(of([emit("session.ended", {}, main)])).toBe("closed");
  });

  it("stays open while another of the agent's sessions is open", () => {
    const emit = eventStream();
    const second = { agentId: MAIN, sessionId: "s2" };
    const events = [
      ...working(emit),
      emit("session.started", {}, second),
      emit("session.ended", {}, second),
    ];
    expect(of(events)).toBe("working");
    expect(of([...events, emit("session.ended", {}, main)])).toBe("closed");
  });

  it("returns when its session starts again, and works only once work is observed", () => {
    const emit = eventStream();
    const closed = [...working(emit), emit("session.ended", {}, main)];
    const reopened = [...closed, emit("session.started", {}, main)];
    expect(of(reopened)).toBe("unknown");
    expect(of([...reopened, emit("activity.started", { activity: "implementing" }, main)])).toBe(
      "working",
    );
  });

  it("closes a finished helper, and never closes one because its parent ended", () => {
    const emit = eventStream();
    const events = [...working(emit), registerHelper(emit), emit("session.ended", {}, main)];
    expect(of(events, HELPER)).toBe("unknown");
    expect(of([...events, emit("agent.finished", {}, helper)], HELPER)).toBe("closed");
  });

  it("calls an agent that is not in the state closed", () => {
    expect(of([], "constructor")).toBe("closed");
  });
});

describe("a session that starts again", () => {
  it.each([
    ["a failed turn", "session.turn_failed"],
    ["an ended turn", "session.turn_ended"],
    ["an idle prompt", "session.idle_prompt"],
  ] as const)("leaves %s from the earlier run behind", (_, type) => {
    const emit = eventStream();
    const reopened = [
      ...working(emit),
      emit(type, {}, main),
      emit("session.ended", {}, main),
      emit("session.started", {}, main),
    ];
    expect(of(reopened)).toBe("unknown");
    expect(attention(run(reopened), NOW)).toEqual([]);

    const again = [...reopened, emit("activity.started", { activity: "implementing" }, main)];
    expect(of(again)).toBe("working");

    const failed = [...again, emit("session.turn_failed", {}, main)];
    expect(of(failed)).toBe("failed");
    expect(attention(run(failed), NOW).map((r) => r.kind)).toEqual(["stop_failure"]);
  });

  it("does not count a call replayed from the earlier run", () => {
    const emit = eventStream();
    const events = [
      ...working(emit),
      emit("session.ended", {}, main),
      emit("session.started", {}, main),
      emit(
        "tool_call.started",
        { toolCallId: "old", toolName: "Read" },
        { ...main, occurredAt: "2026-10-30T10:00:04.500Z", late: true },
      ),
    ];
    const state = run(events);
    expect(state.toolCalls.old?.phase).toBe("running");
    expect(presence(state, MAIN)).toBe("unknown");
    expect(of([...events, call(emit, "new")])).toBe("working");
  });

  it("judges a replayed call by its own session while another stays open", () => {
    const emit = eventStream();
    const second = { agentId: MAIN, sessionId: "s2" };
    const events = [
      emit("session.started", {}, main),
      emit("session.started", {}, second),
      emit("session.ended", {}, second),
      emit("session.started", {}, second),
      emit(
        "tool_call.started",
        { toolCallId: "old", toolName: "Read" },
        { ...second, occurredAt: "2026-10-30T10:00:02.500Z", late: true },
      ),
    ];
    expect(of(events)).toBe("unknown");
    expect(of([...events, call(emit, "new", second)])).toBe("working");
  });

  it("keeps a failed turn while the session it came from stays open", () => {
    const emit = eventStream();
    const events = [
      ...working(emit),
      emit("session.turn_failed", {}, main),
      emit("session.started", {}, { agentId: MAIN, sessionId: "s2" }),
    ];
    expect(of(events)).toBe("failed");
    expect(attention(run(events), NOW).map((r) => r.kind)).toEqual(["stop_failure"]);
  });

  it("still counts a helper's call from before its parent's session started again", () => {
    const emit = eventStream();
    const events = [
      ...working(emit),
      registerHelper(emit),
      emit("session.ended", {}, main),
      call(emit, "t1", helper),
      emit("session.started", {}, main),
    ];
    expect(of(events, HELPER)).toBe("working");
  });
});

describe("work is only what was observed", () => {
  it.each([
    "implementing",
    "testing",
    "reviewing",
    "researching",
    "documenting",
    "dispatching",
    "handing_off",
  ] as const)("counts a %s activity as working", (activity) => {
    const emit = eventStream();
    expect(of([...working(emit), emit("activity.started", { activity }, main)])).toBe("working");
  });

  it("counts an inferred activity, which keeps its flag in the state", () => {
    const emit = eventStream();
    const state = run([
      ...working(emit),
      emit("activity.started", { activity: "testing", heuristic: true }, main),
    ]);
    expect(presence(state, MAIN)).toBe("working");
    expect(state.activity[MAIN]?.heuristic).toBe(true);
  });

  it("counts a running tool with no activity", () => {
    const emit = eventStream();
    expect(of([emit("session.started", {}, main), call(emit, "t1")])).toBe("working");
  });

  // The reducer leaves idle only through a session the agent owns, and a helper owns none.
  it("counts a helper's tool started after it went idle", () => {
    const emit = eventStream();
    const events = [
      ...working(emit),
      registerHelper(emit),
      emit("activity.started", { activity: "researching" }, helper),
      emit("activity.ended", {}, helper),
    ];
    expect(of(events, HELPER)).toBe("idle");
    expect(of([...events, call(emit, "t1", helper)], HELPER)).toBe("working");
  });

  it("is unknown with no evidence: no event, a finished call, a test result, a connection", () => {
    const emit = eventStream();
    const started = [emit("session.started", {}, main)];
    expect(of(started)).toBe("unknown");
    expect(
      of([
        ...started,
        call(emit, "t1"),
        emit("tool_call.finished", { toolCallId: "t1", phase: "returned" }, main),
        emit("test.result", { passed: 1, failed: 0, skipped: 0 }, main),
        emit("agent.connected", {}, main),
      ]),
    ).toBe("unknown");
  });

  it("does not take an unrecognised activity for work", () => {
    const emit = eventStream();
    expect(
      of([
        emit("session.started", {}, main),
        emit("activity.started", { activity: "unknown", sourceValue: "pondering" }, main),
      ]),
    ).toBe("unknown");
  });
});

describe("waiting, idle and failed", () => {
  it.each([
    ["an ended turn", "session.turn_ended"],
    ["an idle prompt", "session.idle_prompt"],
  ] as const)("waits after %s, even with an activity still recorded", (_, type) => {
    const emit = eventStream();
    expect(of([...working(emit), emit(type, {}, main)])).toBe("waiting");
  });

  it("waits on a waiting activity", () => {
    const emit = eventStream();
    expect(of([...working(emit), emit("activity.started", { activity: "waiting" }, main)])).toBe(
      "waiting",
    );
  });

  it("is idle, not waiting, when a teammate's turn ends", () => {
    const emit = eventStream();
    expect(
      of([
        emit("session.started", {}, main),
        registerMain(emit, "teammate"),
        emit("session.turn_ended", {}, main),
      ]),
    ).toBe("idle");
  });

  it("is idle after an activity ends", () => {
    const emit = eventStream();
    expect(of([...working(emit), emit("activity.ended", {}, main)])).toBe("idle");
  });

  it("fails after a failed turn until a new prompt reopens the work", () => {
    const emit = eventStream();
    const failed = [...working(emit), emit("session.turn_failed", {}, main)];
    expect(of(failed)).toBe("failed");
    const reopened = [...failed, emit("session.prompt_submitted", {}, main)];
    expect(of(reopened)).toBe("working");
  });

  it("lets a fresh running call clear an earlier failed turn", () => {
    const emit = eventStream();
    expect(of([...working(emit), emit("session.turn_failed", {}, main), call(emit, "t2")])).toBe(
      "working",
    );
  });
});

describe("open requests", () => {
  it("puts an open request ahead of work on an open agent, until it is answered", () => {
    const emit = eventStream();
    const asked = [...working(emit), call(emit, "t1"), ask(emit)];
    expect(of(asked)).toBe("needs_you");
    expect(
      of([
        ...asked,
        emit(
          "request.resolved",
          { requestId: "r1", resolution: "answered_elsewhere" },
          { ...main, sourceId: ENGINE },
        ),
      ]),
    ).toBe("working");
  });

  it("keeps the decision of a closed agent, and still reports the body as gone", () => {
    const emit = eventStream();
    const state = run([...working(emit), ask(emit), emit("session.ended", {}, main)]);
    expect(presence(state, MAIN)).toBe("needs_you");
    expect(isClosed(state, MAIN)).toBe(true);
    expect(attention(state, NOW).map((r) => [r.level, r.requestId])).toEqual([["needs_you", "r1"]]);
  });
});

describe("attention leaves closed agents out", () => {
  it.each([
    ["an ended turn", "session.turn_ended"],
    ["a failed turn", "session.turn_failed"],
    ["an idle prompt", "session.idle_prompt"],
  ] as const)("raises nothing for %s once the session ended", (_, type) => {
    const emit = eventStream();
    const open = [...working(emit), emit(type, {}, main)];
    expect(attention(run(open), NOW)).toHaveLength(1);
    const ended = run([...open, emit("session.ended", {}, main)]);
    expect(attention(ended, NOW)).toEqual([]);
    expect(attentionCounts(ended, NOW)).toEqual({ needsYou: 0, trouble: 0, waiting: 0 });
  });

  it("raises no tool failure or silence trouble for a closed connected agent", () => {
    const emit = eventStream();
    const events = [
      ...working(emit),
      emit("agent.connected", {}, main),
      ...["t1", "t2", "t3"].flatMap((id) => [
        call(emit, id),
        emit("tool_call.finished", { toolCallId: id, phase: "failed" }, main),
      ]),
    ];
    const later = Date.parse("2026-10-30T11:00:00Z");
    expect(attention(run(events), later).map((r) => r.kind)).toEqual(["silent", "tool_failures"]);
    expect(attention(run([...events, emit("session.ended", {}, main)]), later)).toEqual([]);
  });
});
