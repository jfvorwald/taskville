import type { StoredEnvelope } from "@taskville/protocol";
import { describe, expect, it } from "vitest";
import { replay } from "../../src/reducer/index.ts";
import { attention } from "../../src/selectors/index.ts";
import { BRIDGE, deepFreeze, type Emit, type EnvelopeFields, eventStream } from "./envelopes.ts";

// M11.07 (issue 575): a main session sends no `agent.connected`, so its silence needs evidence of
// live work instead. The warning stays a guess, and nothing here invents a connection.

const T0 = Date.parse("2026-10-30T10:00:00.000Z");
const LIMIT = 600_000;
const at = (offset: number) => new Date(T0 + offset).toISOString();

type Fields = EnvelopeFields & { agentId: string; sessionId: string };
const RUNTIMES = {
  "Claude Code": { agentId: "claude-code:s1", sessionId: "s1", sourceId: "claude-code" },
  Codex: { agentId: "codex:s1", sessionId: "s1", sourceId: "codex" },
} satisfies Record<string, Fields>;
const MAIN: Fields = RUNTIMES["Claude Code"];
const HELPER: Fields = { ...MAIN, agentId: "claude-code:s1:h1" };

const started = (emit: Emit, who: Fields = MAIN) => [
  emit(
    "agent.registered",
    { sourceAgentId: "s1", displayName: "proj", role: "main", kind: "session" },
    { ...who, occurredAt: at(-3000) },
  ),
  emit("session.started", {}, { ...who, occurredAt: at(-2000) }),
  emit("session.prompt_submitted", {}, { ...who, occurredAt: at(-1000) }),
];

const tool = (emit: Emit, id: string, offset: number, who: Fields = MAIN) =>
  emit(
    "tool_call.started",
    { toolCallId: id, toolName: "Bash" },
    { occurredAt: at(offset), ...who },
  );

const silent = (events: readonly StoredEnvelope[], offset: number) =>
  attention(deepFreeze(replay("p1", events)), T0 + offset).filter((r) => r.kind === "silent");
const silentAt = (events: readonly StoredEnvelope[], ...offsets: number[]) =>
  offsets.map((offset) => silent(events, offset).length > 0);

describe("a silent main session", () => {
  it.each(Object.entries(RUNTIMES))("warns for %s after ten minutes, and not before", (_, who) => {
    const emit = eventStream();
    const events = [...started(emit, who), tool(emit, "t1", 0, who)];
    expect(silentAt(events, LIMIT, LIMIT + 1)).toEqual([false, true]);
    expect(replay("p1", events).agents[who.agentId]?.connection).toBe("unknown");
    expect(silent(events, 11 * 60_000)).toEqual([
      {
        agentId: who.agentId,
        level: "trouble",
        kind: "silent",
        reason: { text: "quiet for 11 min", masked: false, truncated: false },
        since: at(0),
        heuristic: true,
      },
    ]);
  });

  it("warns after a recorded activity with no tool running", () => {
    const emit = eventStream();
    const events = [
      ...started(emit),
      emit("activity.started", { activity: "implementing" }, { ...MAIN, occurredAt: at(0) }),
    ];
    expect(silentAt(events, LIMIT, LIMIT + 1)).toEqual([false, true]);
  });

  it("warns when the tool was reported before the session", () => {
    const emit = eventStream();
    const events = [tool(emit, "t1", 0), ...started(emit).slice(0, 2)];
    expect(silentAt(events, LIMIT, LIMIT + 1)).toEqual([false, true]);
  });

  it("starts the ten minutes again at any newer observation", () => {
    const emit = eventStream();
    const events = [...started(emit), tool(emit, "t1", 0), tool(emit, "t2", 60_000)];
    expect(silentAt(events, LIMIT + 1, 60_000 + LIMIT, 60_001 + LIMIT)).toEqual([
      false,
      false,
      true,
    ]);
  });

  it("follows a replay clock that runs backward", () => {
    const emit = eventStream();
    const events = [...started(emit), tool(emit, "t1", 0)];
    expect(silentAt(events, LIMIT + 1, 1, -5000, LIMIT + 1)).toEqual([true, false, false, true]);
  });

  it("keeps the rule for a connected helper", () => {
    const emit = eventStream();
    const events = [
      ...started(emit),
      emit("agent.connected", {}, { ...HELPER, occurredAt: at(0) }),
    ];
    expect(silent(events, LIMIT + 1).map((r) => r.agentId)).toEqual([HELPER.agentId]);
  });
});

describe("no warning without evidence of current work", () => {
  type Case = (emit: Emit) => StoredEnvelope[];
  const later = { ...MAIN, occurredAt: at(1000) };
  const cases: Record<string, Case> = {
    "nothing ran yet": () => [],
    "an idle session": (emit) => [tool(emit, "t1", 0), emit("activity.ended", {}, later)],
    "an ended turn": (emit) => [tool(emit, "t1", 0), emit("session.turn_ended", {}, later)],
    "a failed turn": (emit) => [tool(emit, "t1", 0), emit("session.turn_failed", {}, later)],
    "a session waiting at its prompt": (emit) => [
      tool(emit, "t1", 0),
      emit("session.idle_prompt", {}, later),
    ],
    "a session that asked something": (emit) => [
      tool(emit, "t1", 0),
      emit(
        "request.opened",
        { requestId: "r1", kind: "permission" },
        { ...later, sourceId: BRIDGE },
      ),
    ],
    "an ended session": (emit) => [tool(emit, "t1", 0), emit("session.ended", {}, later)],
    "an explicit disconnect": (emit) => [
      tool(emit, "t1", 0),
      emit("agent.disconnected", {}, later),
    ],
    "work that only arrived late": (emit) => [tool(emit, "t1", 0, { ...MAIN, late: true })],
    "work read from a transcript": (emit) => [
      tool(emit, "t1", 0, { ...MAIN, sourceId: "claude-code:transcript" }),
    ],
    "a helper working in its session": (emit) => [tool(emit, "t1", 0, HELPER)],
    "a prompt with nothing after it": (emit) => [
      emit("activity.started", { activity: "implementing" }, { ...MAIN, occurredAt: at(0) }),
      emit("session.turn_ended", {}, later),
      emit("session.prompt_submitted", {}, { ...MAIN, occurredAt: at(2000) }),
    ],
    "a session that started again": (emit) => [
      tool(emit, "t1", 0),
      emit("session.ended", {}, later),
      emit("session.started", {}, { ...MAIN, occurredAt: at(2000) }),
    ],
  };
  it.each(Object.entries(cases))("%s", (_, more) => {
    const emit = eventStream();
    expect(silent([...started(emit), ...more(emit)], 3 * LIMIT)).toEqual([]);
  });

  it("ignores a tool of an earlier turn reported after the next prompt", () => {
    const emit = eventStream();
    const events = [
      ...started(emit),
      emit("session.turn_ended", {}, { ...MAIN, occurredAt: at(1000) }),
      emit("session.prompt_submitted", {}, { ...MAIN, occurredAt: at(2000) }),
      tool(emit, "t1", 0),
    ];
    expect(silentAt(events, LIMIT * 2)).toEqual([false]);
    expect(silentAt([...events, tool(emit, "t2", 3000)], LIMIT * 2)).toEqual([true]);
  });

  it("keeps work that started after a prompt reported late", () => {
    const emit = eventStream();
    const [registered, session] = started(emit);
    const events = [
      registered,
      session,
      tool(emit, "t1", 0),
      emit("session.prompt_submitted", {}, { ...MAIN, occurredAt: at(-1000) }),
      emit("activity.started", { activity: "testing" }, { ...MAIN, occurredAt: at(-500) }),
    ].filter((e) => e !== undefined);
    const state = replay("p1", events);
    expect(state.sessions.s1?.lastLiveWorkAt).toBe(at(0));
    expect(silentAt(events, LIMIT + 1)).toEqual([true]);
  });
});
