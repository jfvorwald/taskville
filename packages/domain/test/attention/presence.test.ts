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

  it("keeps newer classified work ahead of a failed turn once its call has failed too", () => {
    const emit = eventStream();
    const events = [
      ...working(emit),
      emit("session.turn_failed", {}, main),
      call(emit, "t2"),
      emit("activity.started", { activity: "testing" }, main),
      emit("tool_call.finished", { toolCallId: "t2", phase: "failed" }, main),
    ];
    expect(of(events)).toBe("working");
    expect(of([...events, emit("session.turn_failed", {}, main)])).toBe("failed");
  });

  it("keeps waiting when only a handoff follows the end of its turn", () => {
    const emit = eventStream();
    const events = [
      ...working(emit),
      emit("session.idle_prompt", {}, main),
      emit("activity.started", { activity: "handing_off" }, main),
    ];
    // Attention still says waiting, so the count and the label agree.
    expect(of(events)).toBe("waiting");
    expect(of([...events, call(emit, "t2")])).toBe("working");
  });

  it("ignores a late start of a call from a session that has ended", () => {
    const emit = eventStream();
    const second = { agentId: MAIN, sessionId: "s2" };
    const events = [
      ...working(emit),
      emit("session.started", {}, second),
      emit("session.ended", {}, main),
      call(emit, "t2"),
    ];
    expect(of(events)).toBe("unknown");
    expect(of([...events, call(emit, "t3", second)])).toBe("working");
  });

  it("counts a helper's new call after its parent's session has ended", () => {
    const emit = eventStream();
    const events = [
      ...working(emit),
      registerHelper(emit),
      emit("session.ended", {}, main),
      call(emit, "h1", helper),
    ];
    expect(of(events, HELPER)).toBe("working");
  });

  it("clears the wait for a later call that arrives after newer evidence", () => {
    const emit = eventStream();
    const events = [...working(emit), emit("session.idle_prompt", {}, main)];
    // The call was spooled, so a newer event is applied first.
    const newer = emit("agent.connected", {}, { ...main, occurredAt: "2026-10-30T10:00:30Z" });
    const spooled = emit(
      "tool_call.started",
      { toolCallId: "t2", toolName: "Read" },
      { ...main, occurredAt: "2026-10-30T10:00:20Z", late: true },
    );
    const state = run([...events, newer, spooled]);
    expect(presence(state, MAIN)).toBe("working");
    expect(attention(state, NOW)).toEqual([]);
    expect(attention(run(events), NOW).map((r) => r.kind)).toEqual(["idle_prompt"]);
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

describe("a turn a prompt began, before its first call (M11.59)", () => {
  const prompted = (emit: Emit, fields = {}) => [
    registerMain(emit),
    emit("session.started", {}, main),
    emit("session.prompt_submitted", {}, { ...main, ...fields }),
  ];

  it("is at work", () => {
    const emit = eventStream();
    expect(of(prompted(emit))).toBe("working");
  });

  it("stays at work between calls until the turn ends", () => {
    const emit = eventStream();
    const events = [
      ...prompted(emit),
      call(emit, "t1"),
      emit("tool_call.finished", { toolCallId: "t1", phase: "succeeded" }, main),
    ];
    expect(of(events)).toBe("working");
  });

  it("is idle where the runtime says its activity ended", () => {
    const emit = eventStream();
    expect(of([...prompted(emit), emit("activity.ended", {}, main)])).toBe("idle");
  });

  it("raises no silence warning, which still takes a call or an activity (M11.07)", () => {
    const emit = eventStream();
    const later = Date.parse("2026-10-30T23:00:00Z");
    expect(attention(run(prompted(emit)), later)).toEqual([]);
  });

  it.each([
    ["session.turn_ended", "waiting"],
    ["session.turn_failed", "failed"],
    ["session.idle_prompt", "waiting"],
    ["session.ended", "closed"],
  ] as const)("is over after %s", (type, after) => {
    const emit = eventStream();
    expect(of([...prompted(emit), emit(type, {}, main)])).toBe(after);
  });

  it("does not come back when the session starts again", () => {
    const emit = eventStream();
    expect(
      of([...prompted(emit), emit("session.ended", {}, main), emit("session.started", {}, main)]),
    ).toBe("unknown");
  });

  it("is not claimed from a prompt that was reported late", () => {
    const emit = eventStream();
    expect(of(prompted(emit, { late: true }))).toBe("unknown");
  });

  it("is not claimed from an imported conversation", () => {
    const emit = eventStream();
    const events = prompted(emit, { sourceId: "claude-code:transcript" });
    expect(of(events)).toBe("unknown");
  });
});
