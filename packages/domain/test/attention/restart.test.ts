import type { StoredEnvelope, StoredPayload } from "@taskville/protocol";
import { describe, expect, it } from "vitest";
import {
  initialRequestsState,
  type RequestsState,
  reduceRequests,
} from "../../src/reducer/attention/index.ts";
import {
  BRIDGE,
  type Emit,
  ENGINE,
  type EnvelopeFields,
  eventStream,
  TELEMETRY,
} from "./envelopes.ts";

// M11.58 (#789): a restart of the engine, or a hold that runs out, ends the hold and not the need.

const run = (events: StoredEnvelope[], from: RequestsState = initialRequestsState()) =>
  events.reduce(reduceRequests, from);

const SESSION = "s1";
const LEAD = { agentId: "claude-code:s1", sessionId: SESSION } as const;
const HELPER = { agentId: "claude-code:s1:h1", sessionId: SESSION } as const;
const UNHELD = "taskville:bridge-unheld";

const opened = (emit: Emit, requestId: string, fields: EnvelopeFields = {}) =>
  emit(
    "request.opened",
    { requestId, kind: "permission", toolName: "Bash", inputPreview: "echo one" },
    { ...LEAD, sourceId: BRIDGE, ...fields },
  );

const restart = (emit: Emit, requestId: string) =>
  emit("request.expired", { requestId, stillWaits: "possibly" }, { sourceId: ENGINE });

const lapse = (emit: Emit, requestId: string) =>
  emit("request.expired", { requestId, stillWaits: "yes" }, { sourceId: BRIDGE, ...LEAD });

/** One later event of each kind that shows an agent went on. */
const WENT_ON = {
  "tool_call.started": { toolCallId: "t2", toolName: "Read" },
  "tool_call.finished": { toolCallId: "t2", phase: "succeeded" },
  "session.started": {},
  "session.prompt_submitted": {},
  "session.turn_ended": {},
  "session.turn_failed": {},
  "session.idle_prompt": {},
  "session.ended": {},
  "agent.finished": {},
  "activity.ended": {},
} as const;

type WentOn = keyof typeof WENT_ON;
const KINDS = Object.keys(WENT_ON) as WentOn[];

const wentOn = (emit: Emit, type: WentOn, fields: EnvelopeFields = {}) =>
  emit(type, WENT_ON[type] as StoredPayload<WentOn>, { ...LEAD, ...fields });

describe("an engine start ends the hold, not the need", () => {
  it.each([
    ["held by the bridge", BRIDGE],
    ["never held", UNHELD],
    ["from telemetry", TELEMETRY],
  ])("leaves a request %s open, not answerable here, with its first time", (_, sourceId) => {
    const emit = eventStream();
    const asked = opened(emit, "r1", { sourceId });
    const restarted = restart(emit, "r1");
    expect(run([asked, restarted]).requests.r1).toMatchObject({
      state: "open",
      answerable: false,
      openedAt: asked.occurredAt,
      restartedAt: restarted.occurredAt,
    });
  });

  it("closes as before where the engine knows that nothing waits", () => {
    const emit = eventStream();
    const state = run([
      opened(emit, "r1"),
      restart(emit, "r1"),
      emit("request.expired", { requestId: "r1" }, { sourceId: ENGINE }),
    ]);
    expect(state.requests.r1?.state).toBe("expired");
  });

  it("keeps the time of the first restart over a second one", () => {
    const emit = eventStream();
    const events = [opened(emit, "r1"), restart(emit, "r1"), restart(emit, "r1")];
    expect(run(events).requests.r1?.restartedAt).toBe(events[1]?.occurredAt);
  });

  it("takes the word only from the engine's own sources", () => {
    const emit = eventStream();
    const state = run([
      opened(emit, "r1"),
      emit("request.expired", { requestId: "r1", stillWaits: "possibly" }, { sourceId: TELEMETRY }),
    ]);
    expect(state.requests.r1).toMatchObject({ state: "open", answerable: true });
  });

  it.each(KINDS)("ends a kept request with the agent's own %s", (type) => {
    const emit = eventStream();
    const state = run([opened(emit, "r1"), restart(emit, "r1"), wentOn(emit, type)]);
    expect(state.requests.r1?.state).toBe("answered_elsewhere");
  });

  it.each(KINDS)("keeps it over a helper's %s, unless the session ended", (type) => {
    const emit = eventStream();
    const state = run([opened(emit, "r1"), restart(emit, "r1"), wentOn(emit, type, HELPER)]);
    expect(state.requests.r1?.state).toBe(type === "session.ended" ? "answered_elsewhere" : "open");
  });

  it.each(KINDS)("keeps it over %s of another session", (type) => {
    const emit = eventStream();
    const other = { agentId: "claude-code:s2", sessionId: "s2" };
    const state = run([opened(emit, "r1"), restart(emit, "r1"), wentOn(emit, type, other)]);
    expect(state.requests.r1?.state).toBe("open");
  });

  it("goes by when a spooled event happened", () => {
    const emit = eventStream();
    const before = "2026-10-30T09:59:00Z";
    const kept = run([opened(emit, "r1"), restart(emit, "r1")]);
    const early = wentOn(emit, "tool_call.started", { late: true, occurredAt: before });
    expect(run([early], kept).requests.r1?.state).toBe("open");
    // While the engine was away, after the asking and before the start that replays it.
    const meanwhile = wentOn(emit, "tool_call.started", {
      late: true,
      occurredAt: "2026-10-30T10:00:01.500Z",
    });
    expect(run([meanwhile], kept).requests.r1?.state).toBe("answered_elsewhere");
  });

  it("ends both requests of one agent with one event", () => {
    const emit = eventStream();
    const state = run([
      opened(emit, "r1"),
      opened(emit, "r2"),
      restart(emit, "r1"),
      restart(emit, "r2"),
      wentOn(emit, "session.turn_ended"),
    ]);
    expect(Object.values(state.requests).map((request) => request.state)).toEqual([
      "answered_elsewhere",
      "answered_elsewhere",
    ]);
  });

  it.each([
    ["held", BRIDGE],
    ["never held", UNHELD],
    ["from telemetry", TELEMETRY],
  ])("does not hand the old wait to a new request that is %s", (_, sourceId) => {
    const emit = eventStream();
    const state = run([
      opened(emit, "r1", { sourceId: TELEMETRY }),
      restart(emit, "r1"),
      opened(emit, "r2", { sourceId }),
    ]);
    expect(state.requests.r2).toMatchObject({ state: "open", mergedRequestIds: [] });
    expect(state.requests.r1).toMatchObject({ state: "open", answerable: false });
  });
});

describe("a hold that ran out", () => {
  it("leaves the request open and no longer answerable, and not a guess", () => {
    const emit = eventStream();
    const asked = opened(emit, "r1");
    const lapsed = lapse(emit, "r1");
    const request = run([asked, lapsed]).requests.r1;
    expect(request).toMatchObject({
      state: "open",
      answerable: false,
      openedAt: asked.occurredAt,
      holdEndedAt: lapsed.occurredAt,
    });
    expect(request?.restartedAt).toBeUndefined();
  });

  it.each(KINDS)("changes nothing else: %s does to it what it did before", (type) => {
    const emit = eventStream();
    const state = run([opened(emit, "r1"), lapse(emit, "r1"), wentOn(emit, type)]);
    // The bridge records how a request it held ended.
    expect(state.requests.r1?.state).toBe("open");
  });

  it("does not take a new held request for the same one", () => {
    const emit = eventStream();
    const state = run([opened(emit, "r1"), lapse(emit, "r1"), opened(emit, "r2")]);
    expect(state.requests.r1).toMatchObject({ state: "open", answerable: false });
    expect(state.requests.r2).toMatchObject({ state: "open", answerable: true });
  });

  it("is a guess once the engine restarts, and the agent's next step ends it", () => {
    const emit = eventStream();
    const kept = run([opened(emit, "r1"), lapse(emit, "r1"), restart(emit, "r1")]);
    expect(kept.requests.r1).toMatchObject({ state: "open", answerable: false });
    expect(kept.requests.r1?.restartedAt).toBeDefined();
    expect(run([wentOn(emit, "tool_call.started")], kept).requests.r1?.state).toBe(
      "answered_elsewhere",
    );
  });
});
