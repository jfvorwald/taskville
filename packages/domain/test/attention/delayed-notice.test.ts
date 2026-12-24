import { mapClaudeCodeHook } from "@taskville/adapters/claude-code";
import { type StoredEnvelope, storedEnvelopeSchemas } from "@taskville/protocol";
import { describe, expect, it } from "vitest";
import { canonicalJson } from "../../src/hash/index.ts";
import { type ProjectState, type RequestsState, reduce, replay } from "../../src/reducer/index.ts";
import { BRIDGE, type Emit, ENGINE, eventStream, reason, TELEMETRY } from "./envelopes.ts";

const PROJECT = "p1";
const SESSION = "s1";
const LEAD = { agentId: "claude-code:s1", sessionId: SESSION };
const TEAMMATE = { agentId: "claude-code:s1:teammate", sessionId: SESSION };
const HOLD = "bridge:request:one";
const UNHELD = "taskville:bridge-unheld";
const PROMPT = "prompt-one";
const PREVIEW = JSON.stringify({ command: "printf 'hello\\n'" });
const at = (ms: number) => new Date(Date.UTC(2026, 9, 30, 9, 59, 50) + ms).toISOString();

const run = (events: StoredEnvelope[]) => replay(PROJECT, events);
const openIds = (state: RequestsState) =>
  Object.values(state.requests)
    .filter((request) => request.state === "open")
    .map((request) => request.id)
    .sort();

function bridge(
  emit: Emit,
  { id = HOLD, sourceId = BRIDGE, toolName = "Bash", prompt = PROMPT, subject = LEAD } = {},
) {
  return storedEnvelopeSchemas["request.opened"].parse({
    ...emit(
      "request.opened",
      { requestId: id, kind: "permission", toolName, inputPreview: PREVIEW },
      { ...subject, sourceId, occurredAt: at(0) },
    ),
    ...(prompt === "" ? {} : { correlationId: prompt }),
  });
}

function notice(emit: Emit, { ms = 6100, prompt = PROMPT, late = false, worker = false } = {}) {
  const { events } = mapClaudeCodeHook(
    {
      session_id: SESSION,
      hook_event_name: "Notification",
      notification_type: worker ? "worker_permission_prompt" : "permission_prompt",
      message: worker ? "teammate needs permission for Bash" : "Claude Code needs your permission",
      ...(prompt === "" ? {} : { prompt_id: prompt }),
    },
    { projectId: PROJECT, sourceEventId: "notice-one", receivedAt: at(ms), late },
  );
  const [mapped] = events;
  if (events.length !== 1 || mapped?.type !== "request.opened") {
    throw new Error("Expected one mapped Claude permission notice");
  }
  const { reason: text, ...payload } = mapped.payload;
  const storedPayload = { ...payload, ...(text === undefined ? {} : { reason: reason(text) }) };
  return storedEnvelopeSchemas["request.opened"].parse({
    ...emit("request.opened", storedPayload, LEAD),
    ...mapped,
    payload: storedPayload,
  });
}

function allow(emit: Emit, requestId = HOLD, sourceId = ENGINE) {
  return emit(
    "request.resolved",
    { requestId, resolution: "answered_here", decision: "allow" },
    { ...LEAD, sourceId, occurredAt: at(6400) },
  );
}

describe("a delayed Claude permission notice", () => {
  it("clears the sole decision at Allow while Bash is still running", () => {
    const emit = eventStream();
    const call = emit(
      "tool_call.started",
      { toolCallId: "shell-one", toolName: "Bash" },
      { ...LEAD, occurredAt: at(-10) },
    );
    const held = bridge(emit);
    const notification = notice(emit, { prompt: "" });
    const allowed = allow(emit);
    const beforeAllow = run([call, held, notification]);
    const afterAllow = reduce(beforeAllow, allowed);

    expect(afterAllow.toolCalls["shell-one"]?.phase).toBe("running");
    expect(afterAllow.requests[HOLD]?.state).toBe("answered_here");
    expect(openIds(afterAllow)).toEqual([]);
    expect(openIds(beforeAllow)).toEqual([HOLD]);
    expect(beforeAllow.requests[HOLD]).toMatchObject({
      answerable: true,
      inputPreview: PREVIEW,
      openedAt: held.occurredAt,
      mergedRequestIds: [notification.payload.requestId],
    });
    const checkpoint = JSON.parse(canonicalJson(beforeAllow)) as ProjectState;
    expect(reduce(checkpoint, allowed)).toEqual(run([call, held, notification, allowed]));
  });

  it.each([
    { name: "notice first, held", noticeFirst: true, sourceId: BRIDGE },
    { name: "bridge first, unheld", noticeFirst: false, sourceId: UNHELD },
    { name: "notice first, unheld", noticeFirst: true, sourceId: UNHELD },
  ])("keeps the bridge record and the first wait ($name)", ({ noticeFirst, sourceId }) => {
    const emit = eventStream();
    const earlyNotice = noticeFirst ? notice(emit, { ms: -100 }) : undefined;
    const opened = bridge(emit, { sourceId });
    const notification = earlyNotice ?? notice(emit);
    const alias = notification.payload.requestId;
    const before = run(noticeFirst ? [notification, opened] : [opened, notification]);
    expect(openIds(before)).toEqual([HOLD]);
    expect(before.requests[HOLD]).toMatchObject({
      id: HOLD,
      toolName: "Bash",
      answerable: sourceId === BRIDGE,
      inputPreview: PREVIEW,
      openedAt: noticeFirst ? at(-100) : at(0),
      mergedRequestIds: [alias],
    });
    const resolution =
      sourceId === BRIDGE
        ? allow(emit, alias)
        : emit(
            "request.resolved",
            { requestId: HOLD, resolution: "answered_elsewhere", decision: "allow" },
            { ...LEAD, sourceId: BRIDGE, occurredAt: at(6400) },
          );
    const resolved = reduce(before, resolution);
    expect(openIds(resolved)).toEqual([]);
    expect(resolved.requests[HOLD]?.state).toBe(resolution.payload.resolution);
  });

  it.each([
    { name: "conflicting prompt IDs", prompt: "other-prompt" },
    { name: "two holds for the same tool and prompt", secondTool: "Bash" },
    { name: "two different tools sharing a prompt", secondTool: "Edit" },
    { name: "a different teammate in the same session", subject: TEAMMATE },
    { name: "a guessed teammate on the lead", worker: true },
  ])("keeps an independent notice for $name", ({ prompt, secondTool, subject, worker }) => {
    const emit = eventStream();
    const held = bridge(emit, { subject: subject ?? LEAD });
    const holds =
      secondTool === undefined
        ? [held]
        : [held, bridge(emit, { id: "bridge:request:two", toolName: secondTool })];
    const notification = notice(emit, { prompt: prompt ?? PROMPT, worker: worker ?? false });
    const state = run([...holds, notification]);
    expect(openIds(state)).toEqual(
      [...holds.map((event) => event.payload.requestId), notification.payload.requestId].sort(),
    );
    expect(state.requests[notification.payload.requestId]).toMatchObject({
      agentId: LEAD.agentId,
      answerable: false,
      ...(worker ? { heuristic: true } : {}),
    });
    for (const hold of holds) {
      expect(state.requests[hold.payload.requestId]?.mergedRequestIds).toEqual([]);
    }
  });

  it("keeps unrelated tool-less telemetry separate from a named bridge request", () => {
    const emit = eventStream();
    const held = bridge(emit);
    const generic = emit(
      "request.opened",
      { requestId: "generic-notice", kind: "permission" },
      { ...LEAD, occurredAt: at(6100) },
    );
    expect(openIds(run([held, generic]))).toEqual([HOLD, "generic-notice"]);
  });

  it("keeps a mapped Claude notice separate from named telemetry", () => {
    const emit = eventStream();
    const named = emit(
      "request.opened",
      { requestId: "generic-bash", kind: "permission", toolName: "Bash" },
      { ...LEAD, occurredAt: at(0) },
    );
    const notification = notice(emit);
    expect(openIds(run([named, notification]))).toEqual([
      notification.payload.requestId,
      "generic-bash",
    ]);
  });

  it("ignores a forged Allow and keeps a spooled notice out of open attention", () => {
    const emit = eventStream();
    const held = bridge(emit);
    const spooled = notice(emit, { late: true });
    const state = run([held, spooled, allow(emit, HOLD, TELEMETRY)]);
    expect(openIds(state)).toEqual([HOLD]);
    expect(state.requests[HOLD]?.mergedRequestIds).toEqual([]);
    expect(state.requests[spooled.payload.requestId]).toMatchObject({
      answerable: false,
      state: "expired",
      late: true,
    });
  });

  it("absorbs a notice delivered after Allow when it occurred during the same prompt's wait", () => {
    const emit = eventStream();
    const held = bridge(emit);
    const allowed = allow(emit);
    const notification = notice(emit);
    const state = run([held, allowed, notification]);
    expect(openIds(state)).toEqual([]);
    expect(Object.keys(state.requests)).toEqual([HOLD]);
    expect(state.requests[HOLD]).toMatchObject({
      state: "answered_here",
      openedAt: held.occurredAt,
      mergedRequestIds: [notification.payload.requestId],
    });
  });

  it.each([
    { name: "notice has no prompt ID", noticePrompt: "" },
    { name: "bridge has no prompt ID", bridgePrompt: "" },
    { name: "the prompts differ", noticePrompt: "other-prompt" },
    { name: "notice occurred before the hold", ms: -1 },
    { name: "notice occurred after Allow", ms: 6401 },
  ])(
    "keeps an unmatched late delivery separate when $name",
    ({ bridgePrompt, noticePrompt, ms }) => {
      const emit = eventStream();
      const held = bridge(emit, { prompt: bridgePrompt ?? PROMPT });
      const allowed = allow(emit);
      const notification = notice(emit, { prompt: noticePrompt ?? PROMPT, ms: ms ?? 6100 });
      const state = run([held, allowed, notification]);
      expect(openIds(state)).toEqual([notification.payload.requestId]);
      expect(state.requests[HOLD]).toMatchObject({ state: "answered_here", mergedRequestIds: [] });
      expect(state.requests[notification.payload.requestId]?.answerable).toBe(false);
    },
  );
});
