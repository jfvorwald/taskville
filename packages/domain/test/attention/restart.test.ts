import {
  type StoredEnvelope,
  type StoredPayload,
  storedEnvelopeSchemas,
} from "@taskville/protocol";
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

const NOTICE = "claude-code:request:n1";

/** The same event, under the prompt the session was on. */
const prompted = (event: StoredEnvelope, promptId: string | undefined) =>
  promptId === undefined
    ? event
    : storedEnvelopeSchemas["request.opened"].parse({ ...event, correlationId: promptId });

/** The `permission_prompt` notification as the telemetry mapper writes it: no tool, no input. */
const notice = (emit: Emit, promptId: string | undefined) => {
  const event = emit("request.opened", { requestId: NOTICE, kind: "permission" }, LEAD);
  return prompted({ ...event, sourceEventId: "n1:request.opened" }, promptId);
};

describe("a notice and a kept request", () => {
  it.each([
    ["held", BRIDGE],
    ["never held", UNHELD],
  ])("are one wait where both name the same prompt, %s", (_, sourceId) => {
    const emit = eventStream();
    const state = run([
      prompted(opened(emit, "r1", { sourceId }), "p1"),
      restart(emit, "r1"),
      notice(emit, "p1"),
    ]);
    expect(Object.keys(state.requests)).toEqual(["r1"]);
    expect(state.requests.r1?.mergedRequestIds).toEqual([NOTICE]);
  });

  it.each([
    ["the request names none", undefined, "p1"],
    ["the notice names none", "p1", undefined],
    ["neither names one", undefined, undefined],
    ["they name two", "p1", "p2"],
  ])("are two where %s, and the notice's is certain", (_, asked, noticed) => {
    const emit = eventStream();
    const state = run([
      prompted(opened(emit, "r1"), asked),
      restart(emit, "r1"),
      notice(emit, noticed),
    ]);
    expect(state.requests.r1?.mergedRequestIds).toEqual([]);
    expect(state.requests[NOTICE]).toMatchObject({ state: "open" });
    expect(state.requests[NOTICE]?.restartedAt).toBeUndefined();
  });

  it("stay a guess when a teammate's request takes them apart again", () => {
    const emit = eventStream();
    const asked = prompted(opened(emit, "r1"), "p1");
    const noticed = notice(emit, "p1");
    const restarted = restart(emit, "r1");
    const kept = run([asked, noticed, restarted]);
    expect(kept.requests.r1?.mergedRequestIds).toEqual([NOTICE]);
    // The clock stepped back, so the teammate's wait may be the one the notice told of.
    const teammate = prompted(
      opened(emit, "r2", { ...HELPER, occurredAt: asked.occurredAt }),
      "p1",
    );
    const apart = run([teammate], kept);
    expect(apart.requests[NOTICE]).toMatchObject({
      state: "open",
      restartedAt: restarted.occurredAt,
    });
    const after = run([wentOn(emit, "tool_call.started")], apart);
    expect(after.requests[NOTICE]?.state).toBe("answered_elsewhere");
    expect(after.requests.r2?.state).toBe("open");
  });
});

describe("a notice delayed past the end of a kept request", () => {
  /** Asked, restarted, gone on from; then the notice of `promptId`, raised before that. */
  const delayed = (sourceId: string, promptId: string | undefined, late = false) => {
    const emit = eventStream();
    const asked = prompted(opened(emit, "r1", { sourceId }), "p1");
    const restarted = restart(emit, "r1");
    const noticed = notice(emit, promptId);
    const ended = wentOn(emit, "tool_call.started", late ? { late: true } : {});
    return { emit, ended, state: run([asked, restarted, ended, noticed]) };
  };

  it.each([
    ["held", BRIDGE, false],
    ["never held", UNHELD, false],
    ["held, ended by a spooled event", BRIDGE, true],
  ])("folds into the closed request of its prompt, %s", (_, sourceId, late) => {
    const { emit, ended, state } = delayed(sourceId, "p1", late);
    expect(Object.keys(state.requests)).toEqual(["r1"]);
    expect(state.requests.r1).toMatchObject({
      state: "answered_elsewhere",
      unheldEndedAt: ended.occurredAt,
      mergedRequestIds: [NOTICE],
    });
    expect(state.requests.r1?.resolvedAt).toBeUndefined();
    // Folded away, the notice ends with the next step as any other does.
    const next = run([wentOn(emit, "session.turn_ended")], state);
    expect(next.requests.r1?.leadNotices?.requests.map((one) => one.state)).not.toContain("open");
  });

  it.each([
    ["names none", undefined],
    ["names another", "p2"],
  ])("stays its own where it %s", (_, promptId) => {
    const { state } = delayed(BRIDGE, promptId);
    expect(state.requests.r1?.mergedRequestIds).toEqual([]);
    expect(state.requests[NOTICE]).toMatchObject({ state: "open" });
    expect(state.requests[NOTICE]?.restartedAt).toBeUndefined();
  });

  describe("where the request had taken in a notice without a prompt before", () => {
    /** Asked with `p1`, noticed without a prompt, restarted; then a second notice. */
    const second = (promptId: string | undefined, over: boolean) => {
      const emit = eventStream();
      const events = [prompted(opened(emit, "r1"), "p1"), notice(emit, undefined)];
      events.push(restart(emit, "r1"));
      const event = emit("request.opened", { requestId: SECOND, kind: "permission" }, LEAD);
      const later = prompted({ ...event, sourceEventId: "n2:request.opened" }, promptId);
      const ended = wentOn(emit, "tool_call.started");
      return run(over ? [...events, ended, later] : [...events, later]);
    };
    const SECOND = "claude-code:request:n2";

    it.each([
      ["once it is over", true, []],
      ["while it is kept", false, ["r1"]],
    ])("folds the one that names its hook's prompt, %s", (_, over, open) => {
      const state = second("p1", over);
      expect(openIds(state)).toEqual(open);
      expect(state.requests.r1?.mergedRequestIds).toEqual([NOTICE, SECOND]);
    });

    it.each([
      ["names none", undefined],
      ["names another", "p2"],
    ])("leaves the one by itself that %s", (_, promptId) => {
      expect(openIds(second(promptId, true))).toEqual([SECOND]);
      expect(openIds(second(promptId, false))).toEqual([SECOND, "r1"]);
    });
  });

  it("stays its own where it happened after the end", () => {
    const emit = eventStream();
    const asked = prompted(opened(emit, "r1"), "p1");
    const restarted = restart(emit, "r1");
    const ended = wentOn(emit, "tool_call.started");
    const state = run([asked, restarted, ended, notice(emit, "p1")]);
    expect(state.requests[NOTICE]).toMatchObject({ state: "open" });
  });
});

/** The notice under its own ID, raised at `at` seconds past ten. */
const noticeAt = (emit: Emit, id: string, promptId: string, at: string) => {
  const requestId = `claude-code:request:${id}`;
  const event = emit(
    "request.opened",
    { requestId, kind: "permission" },
    { ...LEAD, occurredAt: `2026-10-30T10:00:${at}Z` },
  );
  return prompted({ ...event, sourceEventId: `${id}:request.opened` }, promptId);
};

const openIds = (state: RequestsState) =>
  Object.values(state.requests)
    .filter((request) => request.state === "open")
    .map((request) => request.id)
    .sort();

describe("the prompt of a kept request is the one its hook named", () => {
  // The hook named no prompt. The one the record goes by came from a notice folded into it.
  it.each([
    ["the hold came first", ["hold", "notice"]],
    ["the notice came first", ["notice", "hold"]],
  ])("takes no later notice by a folded one's prompt, where %s", (_, order) => {
    const emit = eventStream();
    const events = order.map((which) =>
      which === "hold" ? opened(emit, "r1") : notice(emit, "p1"),
    );
    const before = run(events);
    expect(openIds(before)).toEqual(["r1"]);
    const kept = run([restart(emit, "r1")], before);
    const later = run([noticeAt(emit, "n2", "p1", "30")], kept);
    expect(openIds(later)).toEqual(["claude-code:request:n2", "r1"]);
    expect(later.requests.r1?.mergedRequestIds).toEqual([NOTICE]);
    expect(later.requests["claude-code:request:n2"]?.restartedAt).toBeUndefined();
  });

  it("still takes one where no restart came between", () => {
    const emit = eventStream();
    const state = run([opened(emit, "r1"), notice(emit, "p1"), noticeAt(emit, "n2", "p1", "30")]);
    expect(openIds(state)).toEqual(["r1"]);
    expect(state.requests.r1?.mergedRequestIds).toHaveLength(2);
  });
});

describe("a notice of a wait that is over, taken apart again", () => {
  /** A teammate's wait that began before the notice, so that the notice may be its own. */
  const teammate = (emit: Emit) =>
    prompted(opened(emit, "r2", { ...HELPER, occurredAt: "2026-10-30T10:00:01.200Z" }), "p1");

  /** Asked, restarted and gone on from; the notice raised before the end arrives after it. */
  const overAlready = (emit: Emit) => [
    prompted(opened(emit, "r1"), "p1"),
    restart(emit, "r1"),
    wentOn(emit, "tool_call.started", { occurredAt: "2026-10-30T10:00:09Z" }),
  ];

  it("keeps the lead's wait over where the teammate's arrives after the notice", () => {
    const emit = eventStream();
    const joined = run([...overAlready(emit), noticeAt(emit, "n1", "p1", "04")]);
    expect(joined.requests.r1?.mergedRequestIds).toEqual([NOTICE]);
    const apart = run([teammate(emit)], joined);
    expect(openIds(apart)).toEqual(["r2"]);
    expect(apart.requests[NOTICE]).toMatchObject({ state: "answered_elsewhere" });
    expect(apart.requests[NOTICE]?.restartedAt).toBeDefined();
    expect(apart.requests[NOTICE]?.resolvedAt).toBeUndefined();
  });

  // Ambiguous between the two as it arrives, the notice is never folded: the rule as it was.
  it("leaves the notice by itself where the teammate's arrives first", () => {
    const emit = eventStream();
    const events = overAlready(emit);
    const state = run([...events, teammate(emit), noticeAt(emit, "n1", "p1", "04")]);
    expect(state.requests.r1).toMatchObject({ state: "answered_elsewhere", mergedRequestIds: [] });
    expect(openIds(state)).toEqual([NOTICE, "r2"]);
  });

  // Folded while the request was kept and open, it ends however the request then ends.
  it.each([
    [
      "the computer was restarted",
      (emit: Emit) => emit("request.expired", { requestId: "r1" }, { sourceId: ENGINE }),
      "expired",
    ],
    [
      "its answer was recorded",
      (emit: Emit) =>
        emit(
          "request.resolved",
          { requestId: "r1", resolution: "answered_elsewhere" },
          { ...LEAD, sourceId: BRIDGE },
        ),
      "answered_elsewhere",
    ],
    ["the agent went on", (emit: Emit) => wentOn(emit, "tool_call.started"), "answered_elsewhere"],
  ])("keeps it over where %s", (_, end, to) => {
    const emit = eventStream();
    const kept = run([
      prompted(opened(emit, "r1"), "p1"),
      noticeAt(emit, "n1", "p1", "04"),
      restart(emit, "r1"),
    ]);
    const over = run([end(emit)], kept);
    const apart = run([teammate(emit)], over);
    expect(openIds(apart)).toEqual(["r2"]);
    expect(apart.requests[NOTICE]).toMatchObject({ state: to });
  });
});
