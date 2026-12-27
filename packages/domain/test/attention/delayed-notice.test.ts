import { mapClaudeCodeHook } from "@taskville/adapters/claude-code";
import { sessionAgentId as codexSessionAgentId, mapCodexHook } from "@taskville/adapters/codex";
import {
  inputEventSchemas,
  producerPolicyViolation,
  type StoredEnvelope,
  storedEnvelopeSchema,
  storedEnvelopeSchemas,
} from "@taskville/protocol";
import { describe, expect, it } from "vitest";
import { canonicalJson } from "../../src/hash/index.ts";
import {
  type ProjectState,
  projectStateHash,
  RETAIN_CLOSED_REQUESTS,
  type RequestsState,
  reduce,
  replay,
} from "../../src/reducer/index.ts";
import { BRIDGE, type Emit, ENGINE, eventStream, reason, TELEMETRY } from "./envelopes.ts";

const PROJECT = "p1";
const SESSION = "s1";
const LEAD = { agentId: "claude-code:s1", sessionId: SESSION };
const TEAMMATE = { agentId: "claude-code:s1:teammate", sessionId: SESSION };
const HOLD = "bridge:request:one";
const UNHELD = "taskville:bridge-unheld";
const PROMPT = "prompt-one";
const OTHER_PROMPT = "prompt-two";
const PREVIEW = JSON.stringify({ command: "printf 'hello\\n'" });
const UNHELD_PREVIEW = JSON.stringify({ command: "printf 'terminal\\n'" });
const at = (ms: number) => new Date(Date.UTC(2026, 9, 30, 9, 59, 50) + ms).toISOString();

const run = (events: StoredEnvelope[]) => replay(PROJECT, events);
const openIds = (state: RequestsState) =>
  Object.values(state.requests)
    .filter((request) => request.state === "open")
    .map((request) => request.id)
    .sort();

function bridge(
  emit: Emit,
  {
    id = HOLD,
    sourceId = BRIDGE,
    toolName = "Bash",
    prompt = PROMPT,
    subject = LEAD,
    ms = 0,
    inputPreview = PREVIEW,
  } = {},
) {
  return storedEnvelopeSchemas["request.opened"].parse({
    ...emit(
      "request.opened",
      { requestId: id, kind: "permission", toolName, inputPreview },
      { ...subject, sourceId, occurredAt: at(ms) },
    ),
    ...(prompt === "" ? {} : { correlationId: prompt }),
  });
}

function notice(
  emit: Emit,
  {
    id = "notice-one",
    ms = 6100,
    prompt = PROMPT,
    late = false,
    worker = false,
    agentId,
  }: {
    id?: string;
    ms?: number;
    prompt?: string;
    late?: boolean;
    worker?: boolean;
    agentId?: string;
  } = {},
) {
  const { events } = mapClaudeCodeHook(
    {
      session_id: SESSION,
      hook_event_name: "Notification",
      notification_type: worker ? "worker_permission_prompt" : "permission_prompt",
      message: worker ? "teammate needs permission for Bash" : "Claude Code needs your permission",
      ...(prompt === "" ? {} : { prompt_id: prompt }),
      ...(agentId === undefined ? {} : { agent_id: agentId, agent_type: "reviewer" }),
    },
    { projectId: PROJECT, sourceEventId: id, receivedAt: at(ms), late },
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

function allow(emit: Emit, requestId = HOLD, sourceId = ENGINE, ms = 6400) {
  return emit(
    "request.resolved",
    { requestId, resolution: "answered_here", decision: "allow" },
    { ...LEAD, sourceId, occurredAt: at(ms) },
  );
}

function terminalAllow(emit: Emit, requestId = HOLD, ms = 6400) {
  return emit(
    "request.resolved",
    { requestId, resolution: "answered_elsewhere", decision: "allow" },
    { ...LEAD, sourceId: BRIDGE, occurredAt: at(ms) },
  );
}

const CLAUDE_BOUNDARIES = ["UserPromptSubmit", "Stop", "StopFailure", "SessionEnd"] as const;
type ClaudeBoundary = (typeof CLAUDE_BOUNDARIES)[number];

function claudeBoundary(emit: Emit, hook: ClaudeBoundary, ms: number, late = false) {
  const { events } = mapClaudeCodeHook(
    { session_id: SESSION, hook_event_name: hook },
    { projectId: PROJECT, sourceEventId: hook, receivedAt: at(ms), late },
  );
  if (events.length === 0) throw new Error(`Expected events for Claude ${hook}`);
  return events.map((mapped) =>
    storedEnvelopeSchema.parse({ ...emit(mapped.type, {}, LEAD), ...mapped }),
  );
}

function committedAt<T extends StoredEnvelope>(event: T, ms: number): T {
  return { ...event, receivedAt: at(ms) };
}

function claudeCompletion(emit: Emit, toolName: string, toolInput: object, ms: number) {
  const { events } = mapClaudeCodeHook(
    {
      session_id: SESSION,
      prompt_id: PROMPT,
      hook_event_name: "PostToolUse",
      tool_name: toolName,
      tool_input: toolInput,
      tool_use_id: "toolu_terminal",
      tool_response: { success: true },
    },
    { projectId: PROJECT, sourceEventId: "terminal-completion", receivedAt: at(ms), late: false },
  );
  if (!events.some((event) => event.type === "tool_call.finished")) {
    throw new Error("Expected a mapped Claude tool completion");
  }
  return events.map((mapped) => {
    const { eventId, ingestSequence, evidenceIds } = emit("session.turn_ended", {}, LEAD);
    return storedEnvelopeSchema.parse({
      ...mapped,
      eventId,
      ingestSequence,
      evidenceIds,
      receivedAt: at(ms),
    });
  });
}

describe("a delayed Claude permission notice", () => {
  describe("a plain permission notification from an in-process team", () => {
    const teammateId = "bridge:request:reviewer-edit";
    const teammateInput = JSON.stringify({ file_path: "/sample/notes.txt" });
    const sourceEventId = "team-permission-notification";

    it.each([
      { scenario: "the clock rolls back after the teammate opens Edit", teammateFirst: true },
      { scenario: "the teammate opens Edit after the notice", teammateFirst: false },
    ])("keeps the correct lead notice attribution when $scenario", ({ teammateFirst }) => {
      const emit = eventStream();
      const lead = committedAt(bridge(emit, { ms: 100 }), 100);
      const teammate = () =>
        committedAt(
          bridge(emit, {
            id: teammateId,
            subject: TEAMMATE,
            toolName: "Edit",
            inputPreview: teammateInput,
            ms: 300,
          }),
          300,
        );
      const notification = () => committedAt(notice(emit, { id: sourceEventId, ms: 200 }), 200);
      const [first, second] = teammateFirst
        ? [teammate(), notification()]
        : [notification(), teammate()];
      const noticeId = "claude-code:request:team-permission-notification";
      const allowed = committedAt(allow(emit, HOLD, ENGINE, 400), 400);
      const checkpoint = JSON.parse(canonicalJson(run([lead, first]))) as ProjectState;
      const beforeAllow = reduce(checkpoint, second);
      const afterAllow = reduce(beforeAllow, allowed);
      expect(beforeAllow).toEqual(run([lead, first, second]));
      expect(afterAllow).toEqual(run([lead, first, second, allowed]));
      expect
        .soft(openIds(beforeAllow))
        .toEqual([HOLD, teammateId, ...(teammateFirst ? [noticeId] : [])].sort());
      expect(afterAllow.requests[teammateId]).toEqual(beforeAllow.requests[teammateId]);
      expect(afterAllow.requests[teammateId]).toMatchObject({
        ...TEAMMATE,
        state: "open",
        answerable: true,
        inputPreview: teammateInput,
        openedAt: at(300),
        mergedRequestIds: [],
      });
      expect
        .soft(openIds(afterAllow))
        .toEqual([teammateId, ...(teammateFirst ? [noticeId] : [])].sort());
      expect(afterAllow.requests[HOLD]).toMatchObject({
        ...LEAD,
        state: "answered_here",
        toolName: "Bash",
        inputPreview: PREVIEW,
        openedAt: at(100),
        mergedRequestIds: teammateFirst ? [] : [noticeId],
      });
      if (teammateFirst) {
        expect(afterAllow.requests[noticeId]).toMatchObject({
          ...LEAD,
          state: "open",
          answerable: false,
          openedAt: at(200),
        });
      }
    });

    it.each([
      { order: ["lead", "teammate", "notification"] },
      { order: ["lead", "notification", "teammate"] },
      { order: ["teammate", "lead", "notification"] },
      { order: ["teammate", "notification", "lead"] },
      { order: ["notification", "lead", "teammate"] },
      { order: ["notification", "teammate", "lead"] },
    ] as const)("keeps an ambiguous notice through lead Allow ($order)", ({ order }) => {
      const emit = eventStream();
      const arrivals = {
        lead: () => bridge(emit, { ms: 100 }),
        teammate: () =>
          bridge(emit, {
            id: teammateId,
            subject: TEAMMATE,
            toolName: "Edit",
            inputPreview: teammateInput,
            ms: 200,
          }),
        notification: () => notice(emit, { id: sourceEventId, ms: 1500 }),
      };
      const events = order.map((arrival) => arrivals[arrival]());
      const notification = events.find((event) => event.sourceId === TELEMETRY);
      if (notification === undefined) throw new Error("Expected the mapped notice");
      expect(notification).toMatchObject({ ...LEAD, correlationId: PROMPT, late: false });
      expect(notification.payload.toolName).toBeUndefined();
      const requestId = notification.payload.requestId;
      const allowed = allow(emit, HOLD, ENGINE, 2400);
      const prefix = events.slice(0, 2);
      const checkpoint = JSON.parse(canonicalJson(run(prefix))) as ProjectState;
      const beforeAllow = events.slice(2).reduce(reduce, checkpoint);
      const afterAllow = reduce(JSON.parse(canonicalJson(beforeAllow)) as ProjectState, allowed);
      expect(beforeAllow).toEqual(run(events));
      expect(afterAllow).toEqual(run([...events, allowed]));

      const teammate = beforeAllow.requests[teammateId];
      expect(teammate).toMatchObject({
        ...TEAMMATE,
        state: "open",
        answerable: true,
        toolName: "Edit",
        inputPreview: teammateInput,
        openedAt: at(200),
        mergedRequestIds: [],
      });
      expect(afterAllow.requests[teammateId]).toEqual(teammate);
      expect({
        before: openIds(beforeAllow),
        after: openIds(afterAllow),
        lead: afterAllow.requests[HOLD],
        notification: afterAllow.requests[requestId],
      }).toMatchObject({
        before: [HOLD, teammateId, requestId].sort(),
        after: [teammateId, requestId].sort(),
        lead: {
          ...LEAD,
          state: "answered_here",
          toolName: "Bash",
          inputPreview: PREVIEW,
          openedAt: at(100),
          mergedRequestIds: [],
        },
        notification: {
          ...LEAD,
          state: "open",
          answerable: false,
          openedAt: at(1500),
          mergedRequestIds: [],
        },
      });
      expect(afterAllow.requests[requestId]).toEqual(beforeAllow.requests[requestId]);
    });

    it.each([
      { scenario: "the lead is alone", target: "lead" },
      {
        scenario: "the teammate has a conflicting prompt",
        teammate: { prompt: OTHER_PROMPT },
        target: "lead",
      },
      {
        scenario: "the teammate is in a different session",
        teammate: { subject: { agentId: "claude-code:s-review:teammate", sessionId: "s-review" } },
        target: "lead",
      },
      {
        scenario: "only the teammate matches the prompt",
        teammate: {},
        leadPrompt: OTHER_PROMPT,
        target: "independent",
      },
      {
        scenario: "the notification explicitly identifies the teammate",
        teammate: {},
        agentId: "teammate",
        target: "teammate",
      },
    ])("correlates only with an identifiable owner when $scenario", (row) => {
      const emit = eventStream();
      const lead = bridge(emit, { prompt: row.leadPrompt });
      const subject = row.teammate?.subject ?? TEAMMATE;
      const teammate =
        row.teammate !== undefined
          ? bridge(emit, {
              id: teammateId,
              subject,
              prompt: row.teammate.prompt,
              toolName: "Edit",
              inputPreview: teammateInput,
            })
          : undefined;
      const notification = notice(emit, {
        id: sourceEventId,
        ...(row.agentId === undefined ? {} : { agentId: row.agentId }),
      });
      expect(notification).toMatchObject(row.agentId === undefined ? LEAD : TEAMMATE);
      expect(notification.payload.toolName).toBeUndefined();
      const requestId = notification.payload.requestId;
      const history =
        teammate === undefined ? [lead, notification] : [lead, teammate, notification];
      const beforeAllow = run(history);
      const afterAllow = reduce(beforeAllow, allow(emit));
      const independent = row.target === "independent";
      expect(openIds(beforeAllow)).toEqual(
        [HOLD, ...(teammate ? [teammateId] : []), ...(independent ? [requestId] : [])].sort(),
      );
      expect(openIds(afterAllow)).toEqual(
        [...(teammate ? [teammateId] : []), ...(independent ? [requestId] : [])].sort(),
      );
      expect(afterAllow.requests[HOLD]).toMatchObject({
        state: "answered_here",
        inputPreview: PREVIEW,
        mergedRequestIds: row.target === "lead" ? [requestId] : [],
      });
      if (independent) {
        expect(afterAllow.requests[requestId]).toMatchObject({
          ...LEAD,
          state: "open",
          answerable: false,
          mergedRequestIds: [],
        });
      } else {
        expect(afterAllow.requests[requestId]).toBeUndefined();
      }
      if (teammate !== undefined) {
        expect(afterAllow.requests[teammateId]).toEqual(beforeAllow.requests[teammateId]);
        expect(afterAllow.requests[teammateId]).toMatchObject({
          ...subject,
          state: "open",
          answerable: true,
          inputPreview: teammateInput,
          mergedRequestIds: row.target === "teammate" ? [requestId] : [],
        });
        const teammateAllow = emit(
          "request.resolved",
          { requestId: teammateId, resolution: "answered_here", decision: "allow" },
          { ...subject, sourceId: ENGINE, occurredAt: at(6500) },
        );
        expect(openIds(reduce(afterAllow, teammateAllow))).toEqual(independent ? [requestId] : []);
      }
    });

    it.each([
      { ending: "answer", noticeAt: 1500, afterLeadAllow: false, independent: true },
      { ending: "answer", noticeAt: 1500, afterLeadAllow: true, independent: true },
      { ending: "expiry", noticeAt: 1500, afterLeadAllow: false, independent: true },
      { ending: "expiry", noticeAt: 1500, afterLeadAllow: true, independent: true },
      { ending: "answer", noticeAt: 2100, afterLeadAllow: true, independent: false },
      { ending: "expiry", noticeAt: 2000, afterLeadAllow: true, independent: false },
    ])(
      "checks the teammate wait ending by $ending for a notice at +$noticeAt ms (delivered after lead Allow: $afterLeadAllow)",
      ({ ending, noticeAt, afterLeadAllow, independent }) => {
        const emit = eventStream();
        const lead = bridge(emit, { ms: 100 });
        const teammate = bridge(emit, {
          id: teammateId,
          subject: TEAMMATE,
          toolName: "Edit",
          inputPreview: teammateInput,
          ms: 200,
        });
        const endFields = { ...TEAMMATE, sourceId: ENGINE, occurredAt: at(2000) };
        const end =
          ending === "expiry"
            ? emit("request.expired", { requestId: teammateId }, endFields)
            : emit(
                "request.resolved",
                { requestId: teammateId, resolution: "answered_here", decision: "allow" },
                endFields,
              );
        const history: StoredEnvelope[] = [lead, teammate, end];
        if (afterLeadAllow) history.push(allow(emit, HOLD, ENGINE, 2400));
        const observation = notice(emit, { id: sourceEventId, ms: noticeAt });
        const requestId = observation.payload.requestId;
        const remaining = afterLeadAllow
          ? [observation]
          : [observation, allow(emit, HOLD, ENGINE, 2400)];
        const beforeDelivery = run(history);
        const closed = beforeDelivery.requests[teammateId];
        expect(closed?.state).toBe(ending === "expiry" ? "expired" : "answered_here");
        const checkpoint = JSON.parse(canonicalJson(beforeDelivery)) as ProjectState;
        const after = remaining.reduce(reduce, checkpoint);
        expect(after).toEqual(run([...history, ...remaining]));
        expect(after.requests[teammateId]).toEqual(closed);
        expect({
          open: openIds(after),
          lead: after.requests[HOLD],
          notification: after.requests[requestId],
        }).toMatchObject({
          open: independent ? [requestId] : [],
          lead: { state: "answered_here", mergedRequestIds: independent ? [] : [requestId] },
          notification: independent
            ? {
                ...LEAD,
                state: "open",
                answerable: false,
                openedAt: at(noticeAt),
                mergedRequestIds: [],
              }
            : undefined,
        });
      },
    );
  });

  describe("a matched terminal outcome committed after a notice", () => {
    const unheldId = "bridge:request:unheld-tool";
    const heldEditId = "bridge:request:held-edit";
    const teammateId = "bridge:request:teammate-edit";
    const editInput = { file_path: "/sample/notes.txt", old_string: "draft", new_string: "final" };
    const otherEditPreview = JSON.stringify({ ...editInput, file_path: "/sample/review.txt" });

    it.each<{
      scenario: string;
      noticeAt?: number;
      secondNotice?: boolean;
      outcomeAfterAllow?: boolean;
      toolName?: "Edit" | "SendMessage";
      competitor?: "teammate" | "folded alias";
      joins: boolean;
    }>([
      { scenario: "after Edit completes, outcome before Bash Allow", joins: true },
      {
        scenario: "after Edit completes, outcome after Bash Allow",
        outcomeAfterAllow: true,
        joins: true,
      },
      {
        scenario: "after SendMessage completes, outcome after Bash Allow",
        toolName: "SendMessage",
        outcomeAfterAllow: true,
        joins: true,
      },
      {
        scenario: "two later notices, outcome before Bash Allow",
        secondNotice: true,
        joins: true,
      },
      {
        scenario: "two later notices, outcome after Bash Allow",
        secondNotice: true,
        outcomeAfterAllow: true,
        joins: true,
      },
      { scenario: "at the Edit wait's endpoint", noticeAt: 7000, joins: true },
      {
        scenario: "at the Edit wait's endpoint, outcome after Bash Allow",
        noticeAt: 7000,
        outcomeAfterAllow: true,
        joins: true,
      },
      { scenario: "during the Edit wait", noticeAt: 6900, joins: false },
      {
        scenario: "one of two notices during the Edit wait, outcome after Bash Allow",
        noticeAt: 6900,
        secondNotice: true,
        outcomeAfterAllow: true,
        joins: false,
      },
      { scenario: "a teammate still waiting", competitor: "teammate", joins: false },
      {
        scenario: "Edit was folded into an answered hold",
        competitor: "folded alias",
        joins: true,
      },
    ])(
      "keeps only ambiguous permission notices ($scenario)",
      ({
        noticeAt = 7100,
        secondNotice = false,
        outcomeAfterAllow = false,
        toolName = "Edit",
        competitor,
        joins,
      }) => {
        const emit = eventStream();
        const toolInput = toolName === "Edit" ? editInput : { to: "reviewer", message: "Ready" };
        const inputPreview = JSON.stringify(toolInput);
        const history: StoredEnvelope[] = [
          committedAt(bridge(emit, { id: unheldId, sourceId: UNHELD, toolName, inputPreview }), 0),
          committedAt(bridge(emit, { ms: 100 }), 100),
        ];
        if (competitor === "folded alias") {
          history.push(
            committedAt(
              bridge(emit, {
                id: heldEditId,
                toolName: "Edit",
                inputPreview: otherEditPreview,
                ms: 200,
              }),
              200,
            ),
            committedAt(allow(emit, heldEditId, ENGINE, 300), 300),
          );
        } else if (competitor === "teammate") {
          history.push(
            committedAt(
              bridge(emit, {
                id: teammateId,
                subject: TEAMMATE,
                toolName: "Edit",
                inputPreview: otherEditPreview,
                ms: 200,
              }),
              200,
            ),
          );
        }
        history.push(...claudeCompletion(emit, toolName, toolInput, 7000));
        const firstNotice = committedAt(notice(emit, { ms: noticeAt }), 7100);
        const noticeId = firstNotice.payload.requestId;
        history.push(firstNotice);
        const noticeIds = [noticeId];
        if (secondNotice) {
          const second = committedAt(notice(emit, { id: "notice-two", ms: 7150 }), 7150);
          history.push(second);
          noticeIds.push(second.payload.requestId);
        }
        const before = run(history);
        const originalHold = {
          ...LEAD,
          id: HOLD,
          answerable: true,
          inputPreview: PREVIEW,
          toolName: "Bash",
          openedAt: at(100),
        };
        const standaloneNotice = {
          ...LEAD,
          state: "open",
          answerable: false,
          openedAt: at(noticeAt),
          mergedRequestIds: noticeIds.slice(1),
        };
        expect(before.requests[HOLD]).toMatchObject({
          ...originalHold,
          state: "open",
          mergedRequestIds: [],
        });
        expect(before.requests[noticeId]).toMatchObject(standaloneNotice);
        if (competitor === "folded alias") {
          expect(before.requests[heldEditId]).toMatchObject({
            state: "answered_here",
            mergedRequestIds: [unheldId],
          });
          expect(before.bridgeAliases?.[unheldId]?.closedAt).toBeUndefined();
        } else {
          expect(before.requests[unheldId]).toMatchObject({
            state: "open",
            answerable: false,
            toolName,
            inputPreview,
          });
        }

        const allowed = () => committedAt(allow(emit, HOLD, ENGINE, 7200), 7200);
        const outcome = (ms: number) => committedAt(terminalAllow(emit, unheldId, 7000), ms);
        const [first, second] = outcomeAfterAllow
          ? [allowed(), outcome(7300)]
          : [outcome(7180), allowed()];
        const checkpoint = JSON.parse(canonicalJson(before)) as ProjectState;
        const intermediate = reduce(checkpoint, first);
        const resumed = JSON.parse(canonicalJson(intermediate)) as ProjectState;
        const after = reduce(resumed, second);
        expect(intermediate).toEqual(run([...history, first]));
        expect(after).toEqual(run([...history, first, second]));

        expect
          .soft(intermediate.requests[noticeId]?.state)
          .toBe(joins && !outcomeAfterAllow ? undefined : "open");
        if (competitor === "folded alias") {
          expect(after.requests[heldEditId]).toEqual(before.requests[heldEditId]);
          expect(after.bridgeAliases?.[unheldId]?.closedAt).toBe(at(7000));
        } else {
          expect(after.requests[unheldId]).toMatchObject({
            ...LEAD,
            state: "answered_elsewhere",
            answerable: false,
            resolvedAt: at(7000),
            inputPreview,
          });
        }
        const teammateIds = competitor === "teammate" ? [teammateId] : [];
        expect(after.requests[teammateId]).toEqual(before.requests[teammateId]);
        expect.soft(openIds(after)).toEqual([...teammateIds, ...(joins ? [] : [noticeId])].sort());
        expect(after.requests[HOLD]).toMatchObject({
          ...originalHold,
          state: "answered_here",
          resolvedAt: at(7200),
        });
        expect(after.requests[HOLD]?.mergedRequestIds.toSorted()).toEqual(
          joins ? noticeIds.toSorted() : [],
        );
        if (joins) expect(after.requests[noticeId]).toBeUndefined();
        else expect(after.requests[noticeId]).toMatchObject(standaloneNotice);
      },
    );

    it.each([
      {
        scenario: "after completion, before the boundary",
        boundaryAt: 7050,
        noticeAt: 7025,
        joins: true,
      },
      { scenario: "before completion", boundaryAt: 7050, noticeAt: 6900, joins: false },
      {
        scenario: "after a boundary during rollback",
        boundaryAt: 6950,
        noticeAt: 6975,
        joins: true,
      },
    ])(
      "uses the earliest end of a folded Edit wait for a notice $scenario",
      ({ boundaryAt, noticeAt, joins }) => {
        const emit = eventStream();
        const history = [
          committedAt(
            bridge(emit, {
              id: unheldId,
              sourceId: UNHELD,
              toolName: "Edit",
              inputPreview: JSON.stringify(editInput),
            }),
            0,
          ),
          committedAt(
            bridge(emit, {
              id: heldEditId,
              toolName: "Edit",
              inputPreview: otherEditPreview,
              ms: 100,
            }),
            100,
          ),
          committedAt(allow(emit, heldEditId, ENGINE, 200), 200),
          committedAt(bridge(emit, { ms: 300 }), 300),
          ...claudeCompletion(emit, "Edit", editInput, 7000),
          ...claudeBoundary(emit, "Stop", boundaryAt).map((event) => committedAt(event, 7050)),
        ];
        const inferred = run(history);
        expect(inferred.bridgeAliases?.[unheldId]?.closedAt).toBe(at(boundaryAt));
        const outcome = committedAt(terminalAllow(emit, unheldId, 7000), 7100);
        // An earlier hook receipt can survive project lookup and commit after the boundary.
        const notification = committedAt(notice(emit, { ms: noticeAt }), 7150);
        const allowed = committedAt(allow(emit, HOLD, ENGINE, 7200), 7200);
        const noticeId = notification.payload.requestId;
        const checkpoint = JSON.parse(canonicalJson(inferred)) as ProjectState;
        const tail = [outcome, notification, allowed];
        const after = tail.reduce(reduce, checkpoint);
        expect(after).toEqual(run([...history, ...tail]));
        expect(after.requests[heldEditId]).toEqual(inferred.requests[heldEditId]);
        expect.soft(after.bridgeAliases?.[unheldId]?.closedAt).toBe(at(Math.min(7000, boundaryAt)));
        expect(openIds(after)).toEqual(joins ? [] : [noticeId]);
        expect(after.requests[HOLD]).toMatchObject({
          state: "answered_here",
          inputPreview: PREVIEW,
          openedAt: at(300),
          mergedRequestIds: joins ? [noticeId] : [],
        });
        if (!joins) expect(after.requests[noticeId]?.answerable).toBe(false);
      },
    );
  });

  it.each([
    { ending: "tool completion", expires: false, ms: 1000, joins: false },
    { ending: "tool completion", expires: false, ms: 2100, joins: true },
    { ending: "request expiry", expires: true, ms: 1000, joins: false },
    { ending: "request expiry", expires: true, ms: 2100, joins: true },
  ])(
    "checks a standalone unheld Edit wait on a notice at +$ms ms delivered after $ending",
    ({ expires, ms, joins }) => {
      const emit = eventStream();
      const editId = "bridge:request:unheld-edit";
      const edit = bridge(emit, { id: editId, sourceId: UNHELD, toolName: "Edit", ms: 100 });
      const bash = bridge(emit, { ms: 300 });
      const concurrent = run([edit, bash]);
      expect(openIds(concurrent)).toEqual([HOLD, editId]);
      const end = expires
        ? emit("request.expired", { requestId: editId }, { sourceId: ENGINE, occurredAt: at(2000) })
        : emit(
            "tool_call.finished",
            { toolCallId: "edit-completion", phase: "succeeded" },
            { ...LEAD, occurredAt: at(2000) },
          );
      const afterEdit = reduce(concurrent, end);
      expect(openIds(afterEdit)).toEqual([HOLD]);
      const closedEdit = afterEdit.requests[editId];
      expect(closedEdit?.state).toBe(expires ? "expired" : "answered_elsewhere");
      const observation = notice(emit, { ms });
      const noticeId = observation.payload.requestId;
      const withNotice = reduce(afterEdit, observation);
      const afterAllow = reduce(withNotice, allow(emit, HOLD, ENGINE, 2400));
      expect(afterAllow.requests[editId]).toEqual(closedEdit);
      expect({
        open: openIds(afterAllow),
        bash: afterAllow.requests[HOLD],
        notice: afterAllow.requests[noticeId],
      }).toMatchObject({
        open: joins ? [] : [noticeId],
        bash: { state: "answered_here", mergedRequestIds: joins ? [noticeId] : [] },
        notice: joins ? undefined : { state: "open", answerable: false },
      });
    },
  );

  it.each([
    { scenario: "without a terminal answer", terminal: false },
    { scenario: "with a delayed terminal answer", terminal: true },
  ])("keeps the Edit wait ended at the new prompt ($scenario)", ({ terminal }) => {
    const emit = eventStream();
    const editId = "bridge:request:unheld-edit";
    const history = [
      bridge(emit, { id: editId, sourceId: UNHELD, toolName: "Edit", prompt: "", ms: 100 }),
      ...claudeBoundary(emit, "UserPromptSubmit", 500),
      bridge(emit, { ms: 600 }),
      ...(terminal ? [terminalAllow(emit, editId, 900)] : []),
    ];
    const beforeNotice = run(history);
    expect(openIds(beforeNotice)).toEqual([HOLD]);
    const edit = beforeNotice.requests[editId];
    expect(edit).toMatchObject({ state: "answered_elsewhere", unheldEndedAt: at(500) });
    expect(edit?.resolvedAt).toBe(terminal ? at(900) : undefined);

    const observation = notice(emit, { ms: 700 });
    const tail = [observation, allow(emit, HOLD, ENGINE, 1000)];
    const checkpoint = JSON.parse(canonicalJson(beforeNotice)) as ProjectState;
    const after = tail.reduce(reduce, checkpoint);
    expect(after).toEqual(run([...history, ...tail]));
    expect(after.requests[editId]).toEqual(edit);
    expect(openIds(after)).toEqual([]);
    expect(after.requests[HOLD]).toMatchObject({
      state: "answered_here",
      mergedRequestIds: [observation.payload.requestId],
    });
  });

  it.each([
    { scenario: "during the expired wait", ms: 1000, joins: false },
    { scenario: "during the wait lost at startup", ms: 1000, bootFirst: true, joins: false },
    { scenario: "at the expiry timestamp", ms: 2000, joins: true },
    { scenario: "after the expired wait", ms: 2100, joins: true },
    { scenario: "different Edit prompt", ms: 1000, editPrompt: OTHER_PROMPT, joins: true },
  ])(
    "uses an expired held Edit as ambiguity evidence ($scenario)",
    ({ ms, bootFirst = false, editPrompt = PROMPT, joins }) => {
      const emit = eventStream();
      const editId = "bridge:request:held-edit";
      const edit = bridge(emit, { id: editId, toolName: "Edit", prompt: editPrompt, ms: 100 });
      const expireEdit = () =>
        emit("request.expired", { requestId: editId }, { sourceId: ENGINE, occurredAt: at(2000) });
      const bash = () => bridge(emit, { ms: bootFirst ? 2100 : 300 });
      const events = bootFirst ? [expireEdit(), bash()] : [bash(), expireEdit()];
      const beforeDelivery = run([edit, ...events]);
      expect(openIds(beforeDelivery)).toEqual([HOLD]);
      const expired = beforeDelivery.requests[editId];
      expect(expired?.state).toBe("expired");
      expect(expired?.resolvedAt).toBeUndefined();

      const observation = notice(emit, { ms });
      const noticeId = observation.payload.requestId;
      const withNotice = reduce(beforeDelivery, observation);
      const after = reduce(withNotice, allow(emit, HOLD, ENGINE, 2400));
      expect(after.requests[editId]).toEqual(expired);
      expect({
        open: openIds(after),
        bash: after.requests[HOLD],
        notice: after.requests[noticeId],
      }).toMatchObject({
        open: joins ? [] : [noticeId],
        bash: { state: "answered_here", mergedRequestIds: joins ? [noticeId] : [] },
        notice: joins ? undefined : { state: "open", answerable: false },
      });
    },
  );

  it("keeps a notice independent when its only compatible hold has expired", () => {
    const emit = eventStream();
    const editId = "bridge:request:held-edit";
    const edit = bridge(emit, { id: editId, toolName: "Edit", ms: 100 });
    const expiry = emit(
      "request.expired",
      { requestId: editId },
      { sourceId: ENGINE, occurredAt: at(2000) },
    );
    const before = run([edit, expiry]);
    const observation = notice(emit, { ms: 1000 });
    const noticeId = observation.payload.requestId;
    const after = reduce(before, observation);
    expect(openIds(after)).toEqual([noticeId]);
    expect(after.requests[noticeId]).toMatchObject({ state: "open", answerable: false });
    expect(after.requests[editId]).toEqual(before.requests[editId]);
    expect(after.requests[editId]?.state).toBe("expired");
    expect(after.requests[editId]?.resolvedAt).toBeUndefined();
  });

  describe.each([
    { provider: "Claude", agentId: LEAD.agentId, sourceId: TELEMETRY, phase: "succeeded" },
    {
      provider: "Codex",
      agentId: codexSessionAgentId(SESSION),
      sourceId: "codex",
      phase: "returned",
    },
  ] as const)("$provider folded unheld calls", ({ agentId, sourceId, phase }) => {
    it.each([
      { order: "older then newer", reverse: false, laterIsSpool: false },
      { order: "newer then older", reverse: true, laterIsSpool: true },
      {
        order: "ordinary telemetry then both bridges",
        reverse: false,
        laterIsSpool: true,
        withTelemetry: true,
      },
    ])(
      "keeps the newer call open on an intervening spooled completion ($order)",
      ({ reverse, laterIsSpool, withTelemetry = false }) => {
        const emit = eventStream();
        const subject = { agentId, sessionId: SESSION };
        const telemetryId = "telemetry:earlier-shell";
        const firstMs = reverse ? 3000 : 1000;
        const secondMs = reverse ? 1000 : 3000;
        const firstId = "bridge:request:first-arrival";
        const secondId = "bridge:request:second-arrival";
        const telemetry = withTelemetry
          ? [
              emit(
                "request.opened",
                { requestId: telemetryId, kind: "permission", toolName: "Bash" },
                { ...subject, sourceId, occurredAt: at(0) },
              ),
            ]
          : [];
        const first = bridge(emit, { id: firstId, sourceId: UNHELD, subject, ms: firstMs });
        const second = bridge(emit, { id: secondId, sourceId: UNHELD, subject, ms: secondMs });
        const before = run([...telemetry, first, second]);
        const expected = {
          state: "open",
          openedAt: at(withTelemetry ? 0 : 1000),
          answerable: false,
          mergedRequestIds: withTelemetry ? [telemetryId, secondId] : [secondId],
        };
        expect(openIds(before)).toEqual([firstId]);
        expect.soft(before.requests[firstId]).toMatchObject(expected);

        const completion = (ms: number, late: boolean) =>
          emit(
            "tool_call.finished",
            { toolCallId: `shell-${ms}`, phase },
            { ...subject, sourceId, occurredAt: at(ms), late },
          );
        const between = reduce(before, completion(2000, true));
        const firstWait = before.requests[firstId]?.openedAt;
        expect.soft(between.requests[firstId]).toMatchObject({ ...expected, openedAt: firstWait });

        const after = reduce(between, completion(4000, laterIsSpool));
        expect(openIds(after)).toEqual([]);
        expect(after.requests[firstId]).toMatchObject({
          ...expected,
          openedAt: firstWait,
          state: "answered_elsewhere",
        });
      },
    );
  });

  // M11.28: Claude Code asks for two reads side by side, and Codex for two commands.
  const together = ["AskUserQuestion", "ExitPlanMode", "Read", "Bash"];
  describe.each(together)("two %s waits at once", (toolName) => {
    const ask = (emit: Emit, id: string, inputPreview: string, ms: number) =>
      bridge(emit, { id, sourceId: UNHELD, toolName, inputPreview, ms });

    it("keeps each open until its own answer", () => {
      const emit = eventStream();
      const asked = run([
        ask(emit, "bridge:request:first", '{"question":"Which color?"}', 1000),
        ask(emit, "bridge:request:second", '{"question":"Which size?"}', 1200),
      ]);
      expect([...openIds(asked)].sort()).toEqual(["bridge:request:first", "bridge:request:second"]);

      const answered = reduce(asked, terminalAllow(emit, "bridge:request:first", 3000));
      expect(openIds(answered)).toEqual(["bridge:request:second"]);
      const done = reduce(answered, terminalAllow(emit, "bridge:request:second", 4000));
      expect(openIds(done)).toEqual([]);
    });

    it("still folds the same one reported twice", () => {
      const emit = eventStream();
      const preview = '{"question":"Which color?"}';
      const asked = run([
        ask(emit, "bridge:request:first", preview, 1000),
        ask(emit, "bridge:request:second", preview, 1200),
      ]);
      expect(openIds(asked)).toEqual(["bridge:request:first"]);
    });
  });

  describe("Codex bridge turn evidence", () => {
    const subject = { agentId: codexSessionAgentId(SESSION), sessionId: SESSION };
    const turn = "turn-one";
    const nextTurn = "turn-two";
    const unheldId = "bridge:request:unheld";
    const nextId = "bridge:request:next-turn";

    const answer = (emit: Emit, requestId: string, held: boolean) =>
      emit(
        "request.resolved",
        { requestId, resolution: held ? "answered_here" : "answered_elsewhere", decision: "allow" },
        { ...subject, sourceId: held ? ENGINE : BRIDGE, occurredAt: at(6400) },
      );

    it.each([
      { order: "telemetry first", bridgeFirst: false },
      { order: "bridge first", bridgeFirst: true },
    ])("keeps a Codex unheld call open until it is answered ($order)", ({ bridgeFirst }) => {
      const emit = eventStream();
      const input = { command: "printf 'codex question'" };
      const inputPreview = JSON.stringify(input);
      const openBridge = () =>
        bridge(emit, {
          id: unheldId,
          sourceId: UNHELD,
          subject,
          prompt: turn,
          ms: 2000,
          inputPreview,
        });
      const earlyBridge = bridgeFirst ? openBridge() : undefined;
      const [mapped] = mapCodexHook(
        {
          hook_event_name: "PermissionRequest",
          session_id: SESSION,
          turn_id: turn,
          tool_name: "Bash",
          tool_input: input,
        },
        { projectId: PROJECT, sourceEventId: "codex-shell", receivedAt: at(0), late: false },
      ).events;
      if (mapped?.type !== "request.opened") throw new Error("Expected a mapped Codex permission");
      const telemetry = storedEnvelopeSchemas["request.opened"].parse({
        ...emit(
          "request.opened",
          { requestId: mapped.payload.requestId, kind: "permission" },
          subject,
        ),
        ...mapped,
      });
      const unheld = earlyBridge ?? openBridge();
      const before = run(bridgeFirst ? [unheld, telemetry] : [telemetry, unheld]);
      expect(openIds(before)).toEqual([unheldId]);
      expect(before.requests[unheldId]).toMatchObject({
        answerable: false,
        openedAt: telemetry.occurredAt,
        inputPreview,
        mergedRequestIds: [telemetry.payload.requestId],
      });
      const older = emit(
        "tool_call.finished",
        { toolCallId: "older-shell", phase: "returned" },
        { ...subject, sourceId: mapped.sourceId, occurredAt: at(1000), late: true },
      );
      const fresh = {
        ...emit(
          "tool_call.finished",
          { toolCallId: "current-shell", phase: "returned" },
          { ...subject, sourceId: mapped.sourceId, occurredAt: at(3000) },
        ),
        sourceEventId: "codex-shell-end:tool_call.finished",
      };
      const afterOlder = reduce(before, older);
      expect.soft(afterOlder.requests[unheldId]).toEqual(before.requests[unheldId]);
      // It names a call, not the request it answers (#618).
      const afterFresh = reduce(afterOlder, fresh);
      expect.soft(afterFresh.requests[unheldId]).toEqual(before.requests[unheldId]);
      expect.soft(openIds(reduce(afterOlder, { ...fresh, late: true }))).toEqual([]);
      const answered = reduce(afterFresh, answer(emit, unheldId, false));
      expect(openIds(answered)).toEqual([]);
      expect(answered.requests[unheldId]).toMatchObject({
        state: "answered_elsewhere",
        openedAt: telemetry.occurredAt,
        inputPreview,
      });
    });

    it.each([
      { order: "unheld then held", earlierTurnFirst: true, laterTurnHeld: true },
      { order: "held then unheld", earlierTurnFirst: false, laterTurnHeld: true },
      { order: "two unheld, earlier turn first", earlierTurnFirst: true, laterTurnHeld: false },
      { order: "two unheld, later turn first", earlierTurnFirst: false, laterTurnHeld: false },
    ])(
      "keeps Codex bridge calls in different known turns separate ($order)",
      ({ earlierTurnFirst, laterTurnHeld }) => {
        const emit = eventStream();
        const earlierTurn = {
          id: unheldId,
          sourceId: UNHELD,
          prompt: turn,
          inputPreview: UNHELD_PREVIEW,
        };
        const laterTurn = { sourceId: laterTurnHeld ? BRIDGE : UNHELD, prompt: nextTurn, ms: 1000 };
        const before = run(
          (earlierTurnFirst ? [earlierTurn, laterTurn] : [laterTurn, earlierTurn]).map((fields) =>
            bridge(emit, { ...fields, subject }),
          ),
        );
        const after = reduce(before, answer(emit, HOLD, laterTurnHeld));
        expect({ before: openIds(before), after: openIds(after) }).toEqual({
          before: [HOLD, unheldId],
          after: [unheldId],
        });
        expect(after.requests[unheldId]).toMatchObject({
          state: "open",
          answerable: false,
          inputPreview: UNHELD_PREVIEW,
          mergedRequestIds: [],
        });
        expect(after.requests[HOLD]).toMatchObject({
          state: laterTurnHeld ? "answered_here" : "answered_elsewhere",
          answerable: laterTurnHeld,
          inputPreview: PREVIEW,
          mergedRequestIds: [],
        });
      },
    );

    it.each([
      { name: "same known turn", heldFirst: false, heldTurn: turn, unheldTurn: turn },
      { name: "unknown unheld turn", heldFirst: true, heldTurn: turn, unheldTurn: "" },
      { name: "unknown hold arrives last", heldFirst: false, heldTurn: "", unheldTurn: turn },
      { name: "unknown hold arrives first", heldFirst: true, heldTurn: "", unheldTurn: turn },
    ])(
      "preserves Codex same or unknown turn folding ($name)",
      ({ heldFirst, heldTurn, unheldTurn }) => {
        const emit = eventStream();
        const unheld = {
          id: unheldId,
          sourceId: UNHELD,
          prompt: unheldTurn,
          inputPreview: UNHELD_PREVIEW,
        };
        const held = { prompt: heldTurn };
        const folded = run(
          (heldFirst ? [held, unheld] : [unheld, held]).map((fields, index) =>
            bridge(emit, { ...fields, subject, ms: index * 1000 }),
          ),
        );
        expect(openIds(folded)).toEqual([HOLD]);
        expect(folded.requests[HOLD]).toMatchObject({
          answerable: true,
          inputPreview: PREVIEW,
          mergedRequestIds: [unheldId],
        });

        // Only the folded unheld alias records a turn when the hold's turn is absent.
        const beforeAnswer = heldTurn
          ? folded
          : reduce(
              folded,
              bridge(emit, { id: nextId, sourceId: UNHELD, subject, prompt: nextTurn, ms: 2000 }),
            );
        const afterAlias = reduce(beforeAnswer, answer(emit, unheldId, false));
        expect(afterAlias.requests).toEqual(beforeAnswer.requests);
        const after = reduce(afterAlias, answer(emit, HOLD, true));
        expect({ before: openIds(beforeAnswer), after: openIds(after) }).toEqual(
          heldTurn ? { before: [HOLD], after: [] } : { before: [nextId, HOLD], after: [nextId] },
        );
        expect(after.requests[HOLD]).toMatchObject({
          state: "answered_here",
          mergedRequestIds: [unheldId],
        });
      },
    );

    it("keeps a Claude-shaped nameless notice separate from a Codex hold", () => {
      const emit = eventStream();
      const held = bridge(emit, { subject, prompt: turn });
      const notification = storedEnvelopeSchemas["request.opened"].parse({
        ...notice(emit, { prompt: turn, ms: 1000 }),
        ...subject,
      });
      const noticeId = notification.payload.requestId;
      const before = run([held, notification]);
      const after = reduce(before, answer(emit, HOLD, true));
      expect(openIds(before)).toEqual([HOLD, noticeId]);
      expect(openIds(after)).toEqual([noticeId]);
      expect(after.requests[noticeId]).toMatchObject({ answerable: false });
      expect(after.requests[HOLD]?.mergedRequestIds).toEqual([]);
    });
  });

  it.each([
    { order: "telemetry first, blank preview", bridgeFirst: false },
    { order: "bridge first, blank preview", bridgeFirst: true },
    {
      order: "telemetry first, conflicting preview",
      bridgeFirst: false,
      command: "echo unrelated",
    },
    { order: "bridge first, conflicting preview", bridgeFirst: true, command: "echo unrelated" },
  ])(
    "keeps the unheld Codex question's bridge ID and preview ($order)",
    ({ bridgeFirst, command }) => {
      const emit = eventStream();
      const subject = { agentId: codexSessionAgentId(SESSION), sessionId: SESSION };
      const toolName = "AskUserQuestion";
      const requestId = "bridge:request:codex-question";
      const turnId = "turn-one";
      const questionInput = {
        questions: [
          {
            id: "profile",
            header: "Profile",
            question: "Use the profile with password=[REDACTED:sensitive-value]?",
            options: [
              { label: "Use profile", description: "Continue with this profile" },
              { label: "Skip", description: "Continue without this profile" },
            ],
          },
        ],
      };
      const inputPreview = JSON.stringify(questionInput);
      const bridgeQuestion = (ms: number) =>
        bridge(emit, {
          id: requestId,
          sourceId: UNHELD,
          toolName,
          prompt: turnId,
          subject,
          ms,
          inputPreview,
        });
      const earlyBridge = bridgeFirst ? bridgeQuestion(0) : undefined;
      const [mapped] = mapCodexHook(
        {
          hook_event_name: "PermissionRequest",
          session_id: SESSION,
          turn_id: turnId,
          tool_name: "collaborationAskUserQuestion",
          tool_input: { ...questionInput, ...(command === undefined ? {} : { command }) },
        },
        {
          projectId: PROJECT,
          sourceEventId: "codex-question",
          receivedAt: at(bridgeFirst ? 1000 : 0),
          late: false,
        },
      ).events;
      if (mapped?.type !== "request.opened") throw new Error("Expected a mapped Codex question");
      expect(mapped.payload.toolName).toBe(toolName);
      expect(mapped.payload.inputPreview).toBe(command);
      const { reason: text, ...payload } = mapped.payload;
      const storedPayload = { ...payload, ...(text === undefined ? {} : { reason: reason(text) }) };
      const telemetry = storedEnvelopeSchemas["request.opened"].parse({
        ...emit("request.opened", storedPayload, subject),
        ...mapped,
        payload: storedPayload,
      });
      const unheld = earlyBridge ?? bridgeQuestion(1000);
      const state = run(bridgeFirst ? [unheld, telemetry] : [telemetry, unheld]);

      expect(Object.values(state.requests)).toMatchObject([
        {
          id: requestId,
          ...subject,
          toolName,
          inputPreview,
          answerable: false,
          state: "open",
          openedAt: at(0),
          mergedRequestIds: [telemetry.payload.requestId],
        },
      ]);
    },
  );

  it.each([
    { id: "__proto__", promote: false },
    { id: "__proto__", promote: true },
    { id: "constructor", promote: false },
    { id: "toString", promote: false },
  ])("keeps canonical request ID $id an own key when promote is $promote", ({ id, promote }) => {
    const emit = eventStream();
    const alias = "bash-observation";
    const first = emit(
      "request.opened",
      { requestId: promote ? alias : id, kind: "permission", toolName: "Bash" },
      { ...LEAD, sourceId: TELEMETRY, occurredAt: at(0) },
    );
    const matching = promote
      ? bridge(emit, { id, ms: 1000 })
      : emit(
          "request.opened",
          { requestId: alias, kind: "permission", toolName: "Bash" },
          { ...LEAD, sourceId: TELEMETRY, occurredAt: at(1000) },
        );
    const state = run([first, matching]);
    expect
      .soft({
        ownKey: Object.hasOwn(state.requests, id),
        plainPrototype: Object.getPrototypeOf(state.requests) === Object.prototype,
      })
      .toEqual({ ownKey: true, plainPrototype: true });

    const roundTrip = JSON.parse(canonicalJson(state)) as ProjectState;
    expect(Object.keys(roundTrip.requests)).toEqual([id]);
    expect(roundTrip.requests[id]).toMatchObject({
      id,
      answerable: promote,
      mergedRequestIds: [alias],
    });
    const checkpoint = JSON.parse(canonicalJson(run([first]))) as ProjectState;
    expect(projectStateHash(reduce(checkpoint, matching))).toBe(projectStateHash(state));
    expect(projectStateHash(roundTrip)).toBe(projectStateHash(state));
  });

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
    const resolution = sourceId === BRIDGE ? allow(emit, alias) : terminalAllow(emit);
    const resolved = reduce(before, resolution);
    expect(openIds(resolved)).toEqual([]);
    expect(resolved.requests[HOLD]?.state).toBe(resolution.payload.resolution);
  });

  it.each([
    { order: "notice A first", noticeFirst: true },
    { order: "bridge first", noticeFirst: false },
  ])(
    "keeps a second prompt separate from a bridge without a prompt ID ($order)",
    ({ noticeFirst }) => {
      const emit = eventStream();
      const earlyNotice = noticeFirst ? notice(emit, { ms: -100 }) : undefined;
      const held = bridge(emit, { prompt: "" });
      const first = earlyNotice ?? notice(emit);
      const firstId = first.payload.requestId;
      const withFirst = run(noticeFirst ? [first, held] : [held, first]);
      expect(openIds(withFirst)).toEqual([HOLD]);
      expect(withFirst.requests[HOLD]?.mergedRequestIds).toEqual([firstId]);

      const second = notice(emit, { id: "notice-two", ms: 6200, prompt: "prompt-two" });
      const secondId = second.payload.requestId;
      const afterAllow = reduce(reduce(withFirst, second), allow(emit, firstId));
      expect(afterAllow.requests[HOLD]?.state).toBe("answered_here");
      expect(openIds(afterAllow)).toEqual([secondId]);
      expect(afterAllow.requests[HOLD]?.mergedRequestIds).toEqual([firstId]);
      expect(afterAllow.requests[secondId]?.answerable).toBe(false);
    },
  );

  it("requires the bridge's own prompt ID to absorb a notice after Allow", () => {
    const emit = eventStream();
    const held = bridge(emit, { prompt: "" });
    const first = notice(emit);
    const accepted = allow(emit);
    const delayed = notice(emit, { id: "notice-two", ms: 6200 });
    const state = run([held, first, accepted, delayed]);
    expect(openIds(state)).toEqual([delayed.payload.requestId]);
    expect(state.requests[HOLD]).toMatchObject({
      state: "answered_here",
      mergedRequestIds: [first.payload.requestId],
    });
    expect(state.requests[delayed.payload.requestId]?.answerable).toBe(false);
  });

  it.each([
    { name: "known then unknown", firstPrompt: PROMPT, secondPrompt: "", matchesBridge: false },
    { name: "unknown then known", firstPrompt: "", secondPrompt: PROMPT, matchesBridge: false },
    {
      name: "both report the same prompt",
      firstPrompt: PROMPT,
      secondPrompt: PROMPT,
      matchesBridge: true,
    },
    {
      name: "conflicting prompts, bridge matches the first",
      secondPrompt: OTHER_PROMPT,
      matchesBridge: false,
    },
    {
      name: "conflicting prompts, bridge matches the second",
      secondPrompt: OTHER_PROMPT,
      bridgePrompt: OTHER_PROMPT,
      matchesBridge: false,
    },
    {
      name: "conflicting prompts followed by another notice for the first prompt",
      secondPrompt: OTHER_PROMPT,
      thirdPrompt: PROMPT,
      matchesBridge: false,
    },
    {
      name: "conflicting prompts followed by another notice for the second prompt",
      secondPrompt: OTHER_PROMPT,
      thirdPrompt: OTHER_PROMPT,
      bridgePrompt: OTHER_PROMPT,
      matchesBridge: false,
    },
  ])(
    "correlates a folded notice group only with consistent prompt evidence ($name)",
    ({ firstPrompt = PROMPT, secondPrompt, thirdPrompt, bridgePrompt = PROMPT, matchesBridge }) => {
      const emit = eventStream();
      const first = notice(emit, { ms: 0, prompt: firstPrompt });
      const following = [notice(emit, { id: "notice-two", ms: 1000, prompt: secondPrompt })];
      if (thirdPrompt !== undefined) {
        following.push(notice(emit, { id: "notice-three", ms: 1500, prompt: thirdPrompt }));
      }
      const firstId = first.payload.requestId;
      const aliases = following.map((event) => event.payload.requestId);
      const folded = run([first, ...following]);
      expect(openIds(folded)).toEqual([firstId]);
      expect(folded.requests[firstId]).toMatchObject({
        answerable: false,
        mergedRequestIds: aliases,
      });

      const beforeAllow = reduce(folded, bridge(emit, { prompt: bridgePrompt, ms: 2000 }));
      const afterAllow = reduce(beforeAllow, allow(emit));
      expect({ before: openIds(beforeAllow), after: openIds(afterAllow) }).toEqual(
        matchesBridge
          ? { before: [HOLD], after: [] }
          : { before: [HOLD, firstId], after: [firstId] },
      );
      expect(afterAllow.requests[HOLD]).toMatchObject({
        state: "answered_here",
        mergedRequestIds: matchesBridge ? [...aliases, firstId] : [],
      });
      if (!matchesBridge) expect(afterAllow.requests[firstId]).toEqual(folded.requests[firstId]);
    },
  );

  describe.each([
    { mode: "held", sourceId: BRIDGE, answerable: true },
    { mode: "unheld", sourceId: UNHELD, answerable: false },
  ])("a $mode bridge arriving after a folded notice group", ({ sourceId, answerable }) => {
    it.each([
      { order: "earliest notice second", times: [1500, 500] },
      { order: "earliest notice third", times: [1500, 2200, 500] },
      { order: "earliest notices tie", times: [1500, 500, 500] },
      { order: "earliest notice first", times: [500, 1500, 2200] },
      { order: "bridge started before the notices", times: [1500, 500], bridgeAt: 250 },
    ])("displays the earliest wait ($order)", ({ times, bridgeAt = 2600 }) => {
      const emit = eventStream();
      const notifications = times.map((ms, index) => notice(emit, { id: `notice-${index}`, ms }));
      const [firstId, ...aliases] = notifications.map((event) => event.payload.requestId);
      const opening = bridge(emit, { sourceId, ms: bridgeAt });
      const merged = run([...notifications, opening]);
      const visible = merged.requests[HOLD];
      expect(openIds(merged)).toEqual([HOLD]);
      expect(visible).toMatchObject({
        id: HOLD,
        state: "open",
        answerable,
        mergedRequestIds: [...aliases, firstId],
        permissionCorrelation: { source: "bridge", promptId: PROMPT, openedAt: at(bridgeAt) },
      });

      const finish = (ms: number, late: boolean) =>
        emit(
          "tool_call.finished",
          { toolCallId: `bash-${ms}`, phase: "succeeded" },
          { ...LEAD, occurredAt: at(ms), late },
        );
      let beforeClose = merged;
      if (!answerable) {
        beforeClose = reduce(merged, finish(bridgeAt - 100, true));
        expect(beforeClose.requests[HOLD]).toEqual(visible);
      }
      const closed = reduce(
        beforeClose,
        answerable ? allow(emit, HOLD, ENGINE, 2800) : finish(2800, false),
      );
      expect(openIds(closed)).toEqual([]);
      expect(closed.requests[HOLD]?.state).toBe(
        answerable ? "answered_here" : "answered_elsewhere",
      );
      const earliest = at(Math.min(bridgeAt, ...times));
      expect({
        onArrival: visible?.openedAt,
        afterClose: closed.requests[HOLD]?.openedAt,
      }).toEqual({ onArrival: earliest, afterClose: earliest });
    });
  });

  describe.each([
    { order: "hold first, no bridge prompt", holdFirst: true, bridgePrompt: "" },
    { order: "hold between notices, no bridge prompt", holdFirst: false, bridgePrompt: "" },
    { order: "hold first, known bridge prompt", holdFirst: true, bridgePrompt: PROMPT },
    { order: "hold between notices, known bridge prompt", holdFirst: false, bridgePrompt: PROMPT },
  ])("$order", ({ holdFirst, bridgePrompt }) => {
    it.each([
      { evidence: "known then unknown", firstPrompt: PROMPT, secondPrompt: "", bothMatch: false },
      { evidence: "unknown then known", firstPrompt: "", secondPrompt: PROMPT, bothMatch: false },
      { evidence: "both unknown", firstPrompt: "", secondPrompt: "", bothMatch: false },
      { evidence: "same known prompt", firstPrompt: PROMPT, secondPrompt: PROMPT, bothMatch: true },
    ])(
      "uses both notices' prompt evidence before Allow ($evidence)",
      ({ firstPrompt, secondPrompt, bothMatch }) => {
        const emit = eventStream();
        const earlyHold = holdFirst ? bridge(emit, { prompt: bridgePrompt }) : undefined;
        const first = notice(emit, { prompt: firstPrompt, ms: holdFirst ? 1000 : 0 });
        const held = earlyHold ?? bridge(emit, { prompt: bridgePrompt, ms: 1000 });
        const firstId = first.payload.requestId;
        const afterFirst = run(holdFirst ? [held, first] : [first, held]);
        expect(openIds(afterFirst)).toEqual([HOLD]);
        expect(afterFirst.requests[HOLD]?.mergedRequestIds).toEqual([firstId]);

        const second = notice(emit, { id: "notice-two", prompt: secondPrompt, ms: 2000 });
        const secondId = second.payload.requestId;
        const beforeAllow = reduce(afterFirst, second);
        const afterAllow = reduce(beforeAllow, allow(emit));
        expect({ before: openIds(beforeAllow), after: openIds(afterAllow) }).toEqual(
          bothMatch
            ? { before: [HOLD], after: [] }
            : { before: [HOLD, secondId], after: [secondId] },
        );
        expect(afterAllow.requests[HOLD]).toMatchObject({
          state: "answered_here",
          mergedRequestIds: bothMatch ? [firstId, secondId] : [firstId],
        });
        if (!bothMatch) {
          expect(afterAllow.requests[secondId]).toMatchObject({
            answerable: false,
            sessionId: SESSION,
            state: "open",
            mergedRequestIds: [],
          });
          expect(afterAllow.requests[secondId]?.toolName).toBeUndefined();
          expect(afterAllow.requests[secondId]?.inputPreview).toBeUndefined();
        }
      },
    );
  });

  it("keeps folded notices independent when either of two holds could explain them", () => {
    const emit = eventStream();
    const held = bridge(emit, { prompt: "" });
    const other = bridge(emit, { id: "bridge:request:two", toolName: "Edit", ms: 1000 });
    const first = notice(emit, { ms: 2000 });
    const second = notice(emit, { id: "notice-two", prompt: "", ms: 3000 });
    const firstId = first.payload.requestId;
    const otherId = other.payload.requestId;
    const beforeAllow = run([held, other, first, second]);
    const afterAllow = reduce(beforeAllow, allow(emit));
    expect(openIds(beforeAllow)).toEqual([HOLD, otherId, firstId]);
    expect(openIds(afterAllow)).toEqual([otherId, firstId]);
    expect(afterAllow.requests[firstId]).toMatchObject({
      answerable: false,
      sessionId: SESSION,
      mergedRequestIds: [second.payload.requestId],
    });
    expect(afterAllow.requests[otherId]?.mergedRequestIds).toEqual([]);
  });

  it("keeps an unheld bridge request open on a spooled completion older than the bridge", () => {
    const emit = eventStream();
    const first = notice(emit, { ms: -100 });
    const unheld = bridge(emit, { sourceId: UNHELD });
    const olderCompletion = emit(
      "tool_call.finished",
      { toolCallId: "previous-shell", phase: "succeeded" },
      { ...LEAD, occurredAt: at(-50), late: true },
    );
    const beforeCompletion = run([first, unheld]);
    expect(openIds(beforeCompletion)).toEqual([HOLD]);
    expect(beforeCompletion.requests[HOLD]).toMatchObject({
      answerable: false,
      openedAt: first.occurredAt,
      mergedRequestIds: [first.payload.requestId],
    });
    const afterCompletion = reduce(beforeCompletion, olderCompletion);
    expect(openIds(afterCompletion)).toEqual([HOLD]);
    expect(afterCompletion.requests[HOLD]?.openedAt).toBe(first.occurredAt);
  });

  describe.each([BRIDGE, UNHELD])("named bridge from %s", (sourceId) => {
    it.each([
      { order: ["guess", "bridge"] },
      { order: ["bridge", "guess"] },
      { order: ["bridge", "notice", "guess"] },
    ] as const)("keeps a named teammate guess separate ($order)", ({ order }) => {
      const emit = eventStream();
      const guessId = "producer:guessed-teammate";
      const openings = {
        bridge: (ms: number) => bridge(emit, { sourceId, prompt: "", ms }),
        notice: (ms: number) => notice(emit, { prompt: "", ms }),
        guess: (ms: number) =>
          emit(
            "request.opened",
            {
              requestId: guessId,
              kind: "permission",
              toolName: "Bash",
              inputPreview: UNHELD_PREVIEW,
              heuristic: true,
              reason: reason("for: guessed teammate"),
            },
            { ...LEAD, sourceId: TELEMETRY, occurredAt: at(ms) },
          ),
      };
      const events = order.map((key, index) => openings[key](index * 1000));
      const noticeIds = events
        .filter((event) => event.payload.toolName === undefined)
        .map((event) => event.payload.requestId);
      const before = run(events);
      const after = reduce(before, terminalAllow(emit));
      expect({ before: openIds(before), after: openIds(after) }).toEqual({
        before: [HOLD, guessId],
        after: [guessId],
      });
      expect(before.requests[HOLD]).toMatchObject({
        answerable: sourceId === BRIDGE,
        inputPreview: PREVIEW,
        mergedRequestIds: noticeIds,
      });
      expect(before.requests[HOLD]?.heuristic).toBeUndefined();
      expect(after.requests[HOLD]).toMatchObject({
        state: "answered_elsewhere",
        inputPreview: PREVIEW,
        mergedRequestIds: noticeIds,
      });
      expect(after.requests[guessId]).toMatchObject({
        state: "open",
        answerable: false,
        heuristic: true,
        mergedRequestIds: [],
      });
      expect(after.requests[guessId]).toEqual(before.requests[guessId]);
    });
  });

  it.each([
    { order: "held then unheld, same known prompt", heldFirst: true, prompt: PROMPT },
    { order: "unheld then held, same known prompt", heldFirst: false, prompt: PROMPT },
    { order: "unheld then held, no prompt IDs", heldFirst: false, prompt: "" },
  ])(
    "keeps a notice independent when a held request already has a same-tool unheld alias ($order)",
    ({ heldFirst, prompt }) => {
      const emit = eventStream();
      const unheldFields = {
        id: "bridge:request:unheld",
        sourceId: UNHELD,
        prompt,
        inputPreview: UNHELD_PREVIEW,
      };
      const first = bridge(emit, heldFirst ? { prompt } : unheldFields);
      const second = bridge(emit, { ...(heldFirst ? unheldFields : { prompt }), ms: 1000 });
      const notification = notice(emit, { prompt });
      const noticeId = notification.payload.requestId;
      const before = run([first, second, notification]);
      expect(openIds(before)).toEqual([HOLD, noticeId]);
      expect(before.requests[HOLD]).toMatchObject({
        answerable: true,
        inputPreview: PREVIEW,
        mergedRequestIds: [unheldFields.id],
      });
      expect(before.requests[noticeId]?.answerable).toBe(false);

      const afterTerminal = reduce(before, terminalAllow(emit, unheldFields.id));
      expect(openIds(afterTerminal)).toEqual([HOLD, noticeId]);
      const afterAllow = reduce(afterTerminal, allow(emit));
      expect(openIds(afterAllow)).toEqual([noticeId]);
      expect(afterAllow.requests[HOLD]?.state).toBe("answered_here");
    },
  );

  it.each([
    { records: "folded", clock: "rolled back", noticeAt: 900, editPrompt: PROMPT },
    { records: "folded", clock: "forward", noticeAt: 1300, editPrompt: PROMPT },
    { records: "separate", clock: "rolled back", noticeAt: 900, editPrompt: OTHER_PROMPT },
    { records: "separate", clock: "forward", noticeAt: 1300, editPrompt: OTHER_PROMPT },
  ])(
    "keeps an ambiguous notice after Bash Allow with $records Edit waits and a $clock clock",
    ({ records, noticeAt, editPrompt }) => {
      const emit = eventStream();
      const unheldId = "bridge:request:unheld-edit";
      const heldId = "bridge:request:held-edit";
      const opens = [
        bridge(emit, { id: unheldId, sourceId: UNHELD, toolName: "Edit", ms: 1000 }),
        bridge(emit, { id: heldId, toolName: "Edit", prompt: editPrompt, ms: 1100 }),
        bridge(emit, { ms: 1200 }),
      ];
      const editIds = records === "folded" ? [heldId] : [heldId, unheldId];
      const waiting = run(opens);
      expect(openIds(waiting)).toEqual([...editIds, HOLD].sort());
      expect(waiting.requests[heldId]?.mergedRequestIds).toEqual(
        records === "folded" ? [unheldId] : [],
      );

      const observation = notice(emit, { ms: noticeAt });
      const noticeId = observation.payload.requestId;
      const bashAllow = allow(emit, HOLD, ENGINE, 1400);
      const beforeAllow = reduce(waiting, observation);
      const after = run([...opens, observation, bashAllow]);
      const checkpoint = JSON.parse(canonicalJson(waiting)) as ProjectState;
      const resumed = [observation, bashAllow].reduce(reduce, checkpoint);
      expect(projectStateHash(resumed)).toBe(projectStateHash(after));
      expect({
        beforeAllow: openIds(beforeAllow),
        open: openIds(after),
        notice: after.requests[noticeId],
        bash: after.requests[HOLD],
      }).toMatchObject({
        beforeAllow: [...editIds, HOLD, noticeId].sort(),
        open: [...editIds, noticeId].sort(),
        notice: { state: "open", answerable: false, openedAt: at(noticeAt) },
        bash: { state: "answered_here", mergedRequestIds: [] },
      });
    },
  );

  it.each([
    {
      name: "different prompt, held first",
      prompts: [OTHER_PROMPT, OTHER_PROMPT],
      joinsBash: true,
    },
    {
      name: "different prompt, unheld first",
      prompts: [OTHER_PROMPT, OTHER_PROMPT],
      heldIndex: 1,
      joinsBash: true,
    },
    {
      name: "different prompt, Edit resolved before delivery",
      prompts: [OTHER_PROMPT, OTHER_PROMPT, OTHER_PROMPT, OTHER_PROMPT],
      editResolved: true,
      joinsBash: true,
    },
    { name: "same prompt", prompts: [PROMPT, PROMPT], joinsBash: false },
    {
      name: "unknown held prompt",
      prompts: ["", OTHER_PROMPT, OTHER_PROMPT, OTHER_PROMPT],
      joinsBash: false,
    },
    ...[1, 2, 3].map((missing) => ({
      name: `unknown Edit alias ${missing} of 3`,
      prompts: Array.from({ length: 4 }, (_, index) => (index === missing ? "" : OTHER_PROMPT)),
      joinsBash: false,
    })),
    {
      name: "unknown alias, Edit resolved before delivery",
      prompts: [OTHER_PROMPT, ""],
      editResolved: true,
      joinsBash: false,
    },
  ])(
    "uses every folded Edit prompt when matching a Bash notice ($name)",
    ({ prompts, heldIndex = 0, editResolved = false, joinsBash }) => {
      const emit = eventStream();
      const editId = "bridge:request:edit";
      const edits = prompts.map((prompt, index) =>
        bridge(emit, {
          id: index === heldIndex ? editId : `bridge:request:edit-alias-${index}`,
          sourceId: index === heldIndex ? BRIDGE : UNHELD,
          toolName: "Edit",
          prompt,
          ms: index * 1000,
        }),
      );
      const bash = bridge(emit, { ms: 4000 });
      const resolutions = editResolved ? [terminalAllow(emit, editId, 5600)] : [];
      const notification = notice(emit, { ms: 5000 });
      const noticeId = notification.payload.requestId;
      const beforeNotice = run([...edits, bash, ...resolutions]);
      expect(beforeNotice.requests[editId]).toMatchObject({
        state: editResolved ? "answered_elsewhere" : "open",
        mergedRequestIds: edits
          .map((event) => event.payload.requestId)
          .filter((id) => id !== editId),
      });

      const beforeAllow = reduce(beforeNotice, notification);
      const afterAllow = reduce(beforeAllow, allow(emit));
      const editOpen = editResolved ? [] : [editId];
      expect({ before: openIds(beforeAllow), after: openIds(afterAllow) }).toEqual({
        before: [...editOpen, HOLD, ...(joinsBash ? [] : [noticeId])],
        after: [...editOpen, ...(joinsBash ? [] : [noticeId])],
      });
      expect(afterAllow.requests[editId]).toEqual(beforeNotice.requests[editId]);
      expect(afterAllow.requests[HOLD]).toMatchObject({
        state: "answered_here",
        mergedRequestIds: joinsBash ? [noticeId] : [],
      });
      if (!joinsBash) {
        expect(afterAllow.requests[noticeId]).toMatchObject({ state: "open", answerable: false });
      }
    },
  );

  it.each([
    { name: "notice arrives before the Edit answer", notifyFirst: true, ms: 2500 },
    { name: "earlier notice delivered after the Edit answer", heldFirst: true, ms: 2500 },
    { name: "notice occurs at the Edit answer", ms: 3000 },
    { name: "notice occurs after the Edit answer", heldFirst: true },
    { name: "an unheld alias has no prompt ID", editPrompt: OTHER_PROMPT, aliasPrompts: [""] },
    {
      name: "a second alias survives one terminal answer",
      aliasPrompts: [PROMPT, PROMPT],
      evidence: "terminal",
    },
    {
      name: "every Edit prompt conflicts with Bash",
      editPrompt: OTHER_PROMPT,
      aliasPrompts: [OTHER_PROMPT, OTHER_PROMPT],
      joinsBash: true,
    },
    {
      name: "authorized alias answer before held answer",
      evidence: "terminal",
      resolveFirst: true,
      joinsBash: true,
    },
    { name: "authorized alias answer after held answer", evidence: "terminal", joinsBash: true },
    { name: "owning agent reports completion", evidence: "completion", joinsBash: true },
    { name: "session reaches a boundary", evidence: "boundary", joinsBash: true },
    { name: "producer resolution and other agent completion", evidence: "untrusted" },
  ] as const)(
    "considers unheld Edit aliases when matching a Bash notice ($name)",
    ({
      notifyFirst = false,
      heldFirst = false,
      ms = 5000,
      editPrompt = PROMPT,
      aliasPrompts = [editPrompt],
      evidence = "none" as const,
      resolveFirst = false,
      joinsBash = false,
    }) => {
      const emit = eventStream();
      const editId = "bridge:request:edit";
      const aliasId = "bridge:request:edit-unheld-0";
      const heldEdit = { id: editId, prompt: editPrompt };
      const aliases = aliasPrompts.map((prompt, index) => ({
        id: `bridge:request:edit-unheld-${index}`,
        sourceId: UNHELD,
        prompt,
      }));
      const edits = (heldFirst ? [heldEdit, ...aliases] : [...aliases, heldEdit]).map(
        (fields, index) =>
          bridge(emit, {
            ...fields,
            toolName: "Edit",
            // The unheld ones share a mark only while their previews are the same (M11.28).
            inputPreview: JSON.stringify({ file_path: "example.txt" }),
            ms: index * 500,
          }),
      );
      const bash = bridge(emit, { ms: 2000 });
      const earlyNotice = notifyFirst ? notice(emit, { ms }) : undefined;
      const evidenceAt = resolveFirst ? 2800 : 3500;
      const evidenceEvents = {
        none: () => [],
        terminal: () => [terminalAllow(emit, aliasId, evidenceAt)],
        completion: () => [
          emit(
            "tool_call.finished",
            { toolCallId: "edit-completion", phase: "succeeded" },
            { ...LEAD, occurredAt: at(evidenceAt) },
          ),
        ],
        boundary: () => [
          emit("session.turn_ended", {}, { ...TEAMMATE, occurredAt: at(evidenceAt) }),
        ],
        untrusted: () => [
          emit(
            "request.resolved",
            { requestId: aliasId, resolution: "answered_elsewhere", decision: "allow" },
            { ...LEAD, sourceId: TELEMETRY, occurredAt: at(evidenceAt) },
          ),
          emit(
            "tool_call.finished",
            { toolCallId: "teammate-completion", phase: "succeeded" },
            { ...TEAMMATE, occurredAt: at(evidenceAt + 10) },
          ),
        ],
      };
      const beforeEditAnswer = run([
        ...edits,
        bash,
        ...(earlyNotice === undefined ? [] : [earlyNotice]),
        ...(resolveFirst ? evidenceEvents[evidence]() : []),
      ]);
      expect(beforeEditAnswer.requests[editId]).toMatchObject({
        state: "open",
        answerable: true,
      });
      expect(beforeEditAnswer.requests[editId]?.mergedRequestIds.toSorted()).toEqual(
        aliases.map(({ id }) => id).sort(),
      );
      const editAnswer = emit(
        "request.resolved",
        { requestId: editId, resolution: "answered_here", decision: "allow" },
        { ...LEAD, sourceId: ENGINE, occurredAt: at(3000) },
      );
      const answeredEdit = reduce(beforeEditAnswer, editAnswer);
      const afterEvidence = resolveFirst
        ? answeredEdit
        : evidenceEvents[evidence]().reduce(reduce, answeredEdit);
      const notification = earlyNotice ?? notice(emit, { ms });
      const beforeBashAnswer =
        earlyNotice === undefined ? reduce(afterEvidence, notification) : afterEvidence;
      const afterBashAnswer = reduce(beforeBashAnswer, allow(emit));
      const noticeId = notification.payload.requestId;
      expect(afterBashAnswer.requests[editId]?.state).toBe("answered_here");
      expect({
        before: beforeBashAnswer.requests[noticeId]?.state,
        after: afterBashAnswer.requests[noticeId]?.state,
      }).toEqual(
        joinsBash ? { before: undefined, after: undefined } : { before: "open", after: "open" },
      );
      expect(afterBashAnswer.requests[HOLD]).toMatchObject({
        state: "answered_here",
        mergedRequestIds: joinsBash ? [noticeId] : [],
      });
      if (!joinsBash) expect(afterBashAnswer.requests[noticeId]?.answerable).toBe(false);
    },
  );

  describe.each([
    { evidence: "no prompt IDs", prompt: "" },
    { evidence: "the same known prompt", prompt: PROMPT },
  ])("same-tool bridge calls with $evidence", ({ prompt }) => {
    it.each([
      { order: "ANB", heldFirst: false, noticeFirst: false },
      { order: "NAB", heldFirst: false, noticeFirst: true },
      { order: "BNA", heldFirst: true, noticeFirst: false },
      { order: "NBA", heldFirst: true, noticeFirst: true },
    ])(
      "keeps the notice with its first bridge and the other call independent ($order)",
      ({ heldFirst, noticeFirst }) => {
        const emit = eventStream();
        const unheldId = "bridge:request:unheld";
        const unheldFields = {
          id: unheldId,
          sourceId: UNHELD,
          prompt,
          inputPreview: UNHELD_PREVIEW,
        };
        const heldFields = { prompt };
        const earlyNotice = noticeFirst ? notice(emit, { prompt, ms: 0 }) : undefined;
        const first = bridge(emit, {
          ...(heldFirst ? heldFields : unheldFields),
          ms: noticeFirst ? 1000 : 0,
        });
        const notification = earlyNotice ?? notice(emit, { prompt, ms: 1000 });
        const noticeId = notification.payload.requestId;
        const firstId = first.payload.requestId;
        const attached = run(noticeFirst ? [notification, first] : [first, notification]);
        expect(openIds(attached)).toEqual([firstId]);
        expect(attached.requests[firstId]?.mergedRequestIds).toEqual([noticeId]);

        const second = bridge(emit, {
          ...(heldFirst ? unheldFields : heldFields),
          ms: 2000,
        });
        const beforeAllow = reduce(attached, second);
        const afterAllow = reduce(beforeAllow, allow(emit));
        expect({ before: openIds(beforeAllow), after: openIds(afterAllow) }).toEqual({
          before: [HOLD, unheldId],
          after: [unheldId],
        });
        expect(beforeAllow.requests[unheldId]).toMatchObject({
          sessionId: SESSION,
          state: "open",
          answerable: false,
          toolName: "Bash",
          inputPreview: UNHELD_PREVIEW,
          mergedRequestIds: heldFirst ? [] : [noticeId],
        });
        expect(afterAllow.requests[unheldId]).toEqual(beforeAllow.requests[unheldId]);
        expect(afterAllow.requests[HOLD]).toMatchObject({
          state: "answered_here",
          toolName: "Bash",
          inputPreview: PREVIEW,
          mergedRequestIds: heldFirst ? [noticeId] : [],
        });
      },
    );
  });

  it("keeps the unheld notice open until its own agent reports a tool completion", () => {
    const emit = eventStream();
    const unheldId = "bridge:request:unheld";
    const unheld = bridge(emit, {
      id: unheldId,
      sourceId: UNHELD,
      prompt: "",
      inputPreview: UNHELD_PREVIEW,
    });
    const notification = notice(emit, { prompt: "", ms: 1000 });
    const held = bridge(emit, { prompt: "", ms: 2000 });
    const afterAllow = run([unheld, notification, held, allow(emit)]);
    const otherCompletion = emit(
      "tool_call.finished",
      { toolCallId: "teammate-shell", phase: "succeeded" },
      { ...TEAMMATE, occurredAt: at(6500) },
    );
    const ownCompletion = emit(
      "tool_call.finished",
      { toolCallId: "lead-shell", phase: "succeeded" },
      { ...LEAD, occurredAt: at(6600) },
    );
    const afterOther = reduce(afterAllow, otherCompletion);
    const afterOwn = reduce(afterOther, ownCompletion);
    expect(openIds(afterAllow)).toEqual([unheldId]);
    expect(openIds(afterOther)).toEqual([unheldId]);
    expect(openIds(afterOwn)).toEqual([]);
    expect(afterOwn.requests[unheldId]).toMatchObject({
      state: "answered_elsewhere",
      answerable: false,
      mergedRequestIds: [notification.payload.requestId],
    });
    expect(afterOwn.requests[HOLD]?.state).toBe("answered_here");
  });

  it.each([
    { order: ["known", "held"] },
    { order: ["held", "known"] },
    { order: ["known", "unknown", "held"] },
    { order: ["unknown", "known", "held"] },
  ] as const)("keeps a conflicting bridge prompt out of a folded request ($order)", ({ order }) => {
    const emit = eventStream();
    const requests = {
      known: { id: "bridge:request:unheld-a", sourceId: UNHELD, prompt: PROMPT },
      unknown: { id: "bridge:request:unheld-unknown", sourceId: UNHELD, prompt: "" },
      held: { id: HOLD, sourceId: BRIDGE, prompt: "" },
    };
    const folded = run(
      order.map((key, index) => bridge(emit, { ...requests[key], ms: index * 1000 })),
    );
    const aliasIds = order
      .filter((key) => key !== "held")
      .map((key) => requests[key].id)
      .sort();
    expect(openIds(folded)).toEqual([HOLD]);
    expect(folded.requests[HOLD]?.answerable).toBe(true);
    expect(folded.requests[HOLD]?.mergedRequestIds.toSorted()).toEqual(aliasIds);

    const unheldB = "bridge:request:unheld-b";
    const conflicting = bridge(emit, {
      id: unheldB,
      sourceId: UNHELD,
      prompt: "prompt-two",
      ms: 6200,
    });
    const beforeAllow = reduce(folded, conflicting);
    const afterAlias = reduce(beforeAllow, terminalAllow(emit, requests.known.id));
    expect(afterAlias.requests).toEqual(beforeAllow.requests);
    const afterAllow = reduce(afterAlias, allow(emit));

    expect({ before: openIds(beforeAllow), after: openIds(afterAllow) }).toEqual({
      before: [HOLD, unheldB],
      after: [unheldB],
    });
    expect(beforeAllow.requests[unheldB]).toMatchObject({
      answerable: false,
      mergedRequestIds: [],
    });
    expect(afterAllow.requests[unheldB]).toEqual(beforeAllow.requests[unheldB]);
    expect(afterAllow.requests[HOLD]?.state).toBe("answered_here");
    expect(afterAllow.requests[HOLD]?.mergedRequestIds.toSorted()).toEqual(aliasIds);
  });

  it("keeps a notice delivered after Allow independent when only a bridge alias has its prompt", () => {
    const emit = eventStream();
    const unheld = bridge(emit, { id: "bridge:request:unheld-a", sourceId: UNHELD });
    const held = bridge(emit, { prompt: "", ms: 1000 });
    const accepted = allow(emit);
    const delayed = notice(emit);
    const state = run([unheld, held, accepted, delayed]);

    expect(openIds(state)).toEqual([delayed.payload.requestId]);
    expect(state.requests[HOLD]).toMatchObject({
      state: "answered_here",
      mergedRequestIds: [unheld.payload.requestId],
    });
    expect(state.requests[delayed.payload.requestId]?.answerable).toBe(false);
  });

  it.each([
    { name: "unheld first, prompt only on its notice", firstSource: UNHELD, firstPrompt: "" },
    { name: "held first, prompt only on its notice", firstSource: BRIDGE, firstPrompt: "" },
    {
      name: "unheld first, both bridges report a prompt",
      firstSource: UNHELD,
      firstPrompt: PROMPT,
    },
  ])(
    "keeps same-tool bridge requests for different prompts separate ($name)",
    ({ firstSource, firstPrompt }) => {
      const emit = eventStream();
      const unheldId = "bridge:request:unheld";
      const unheldFirst = firstSource === UNHELD;
      const firstId = unheldFirst ? unheldId : HOLD;
      const first = bridge(emit, { id: firstId, sourceId: firstSource, prompt: firstPrompt });
      const notification = notice(emit);
      const noticeId = notification.payload.requestId;
      const withNotice = run([first, notification]);
      expect(openIds(withNotice)).toEqual([firstId]);
      expect(withNotice.requests[firstId]?.mergedRequestIds).toEqual([noticeId]);

      const second = bridge(emit, {
        id: unheldFirst ? HOLD : unheldId,
        sourceId: unheldFirst ? BRIDGE : UNHELD,
        prompt: "prompt-two",
        ms: 6200,
      });
      const beforeAllow = reduce(withNotice, second);
      const afterAllow = reduce(beforeAllow, allow(emit));
      expect({ before: openIds(beforeAllow), after: openIds(afterAllow) }).toEqual({
        before: [HOLD, unheldId],
        after: [unheldId],
      });
      expect(beforeAllow.requests[unheldId]).toMatchObject({
        answerable: false,
        mergedRequestIds: unheldFirst ? [noticeId] : [],
      });
      expect(afterAllow.requests[unheldId]).toEqual(beforeAllow.requests[unheldId]);
      expect(afterAllow.requests[HOLD]).toMatchObject({
        state: "answered_here",
        mergedRequestIds: unheldFirst ? [] : [noticeId],
      });
    },
  );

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

  it.each([
    { order: ["B", "G", "N"] },
    { order: ["G", "B", "N"] },
    { order: ["B", "N", "G"] },
    { order: ["N", "B", "G"] },
  ] as const)(
    "keeps the mapped notice on its bridge and generic telemetry open ($order)",
    ({ order }) => {
      const emit = eventStream();
      const genericId = "generic-notice";
      const openings = {
        B: (ms: number) => bridge(emit, { prompt: "", ms }),
        G: (ms: number) =>
          emit(
            "request.opened",
            { requestId: genericId, kind: "permission" },
            { ...LEAD, occurredAt: at(ms) },
          ),
        N: (ms: number) => notice(emit, { prompt: "", ms }),
      };
      const events = order.map((key, index) => openings[key](index * 1000));
      const noticeId = "claude-code:request:notice-one";
      const before = run(events);
      const after = reduce(before, allow(emit));
      expect(openIds(before)).toEqual([HOLD, genericId]);
      expect(before.requests[HOLD]?.mergedRequestIds).toEqual([noticeId]);
      expect(openIds(after)).toEqual([genericId]);
      expect(after.requests[genericId]).toMatchObject({ answerable: false, mergedRequestIds: [] });
      expect(after.requests[HOLD]).toMatchObject({
        state: "answered_here",
        mergedRequestIds: [noticeId],
      });
    },
  );

  it.each([
    { order: "GNB", noticeFirst: false },
    { order: "NGB", noticeFirst: true },
  ])(
    "keeps grouped generic and mapped telemetry separate from a named hold ($order)",
    ({ noticeFirst }) => {
      const emit = eventStream();
      const genericId = "generic-notice";
      const earlyNotice = noticeFirst ? notice(emit, { prompt: "", ms: 0 }) : undefined;
      const generic = emit(
        "request.opened",
        { requestId: genericId, kind: "permission" },
        { ...LEAD, sourceId: TELEMETRY, occurredAt: at(noticeFirst ? 1000 : 0) },
      );
      const notification = earlyNotice ?? notice(emit, { prompt: "", ms: 1000 });
      const noticeId = notification.payload.requestId;
      const groupId = noticeFirst ? noticeId : genericId;
      const aliasId = noticeFirst ? genericId : noticeId;
      const grouped = run(noticeFirst ? [notification, generic] : [generic, notification]);
      expect(openIds(grouped)).toEqual([groupId]);
      expect(grouped.requests[groupId]).toMatchObject({
        sessionId: SESSION,
        answerable: false,
        mergedRequestIds: [aliasId],
      });

      const before = reduce(grouped, bridge(emit, { prompt: "", ms: 2000 }));
      const after = reduce(before, allow(emit));
      expect(openIds(before)).toEqual([HOLD, groupId]);
      expect(openIds(after)).toEqual([groupId]);
      expect(after.requests[groupId]).toEqual(grouped.requests[groupId]);
      expect(after.requests[HOLD]).toMatchObject({
        state: "answered_here",
        inputPreview: PREVIEW,
        mergedRequestIds: [],
      });
    },
  );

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

  it.each<{
    order: string;
    openings: readonly ("named" | "mapped" | "held")[];
    namedPrompt?: string;
  }>([
    { order: "named then notice then hold", openings: ["named", "mapped", "held"] },
    { order: "notice then named then hold", openings: ["mapped", "named", "held"] },
    { order: "named then hold then notice", openings: ["named", "held", "mapped"] },
    {
      order: "matching named prompt first",
      openings: ["named", "mapped", "held"],
      namedPrompt: PROMPT,
    },
    {
      order: "matching named prompt second",
      openings: ["mapped", "named", "held"],
      namedPrompt: PROMPT,
    },
    {
      order: "conflicting named prompt first",
      openings: ["named", "mapped", "held"],
      namedPrompt: OTHER_PROMPT,
    },
    {
      order: "conflicting named prompt second",
      openings: ["mapped", "named", "held"],
      namedPrompt: OTHER_PROMPT,
    },
  ])("joins compatible Bash observations by Allow ($order)", ({ openings, namedPrompt }) => {
    const emit = eventStream();
    const namedId = "telemetry:named-bash";
    const genericId = "telemetry:generic";
    const noticeId = "claude-code:request:notice-one";
    const conflicting = namedPrompt === OTHER_PROMPT;
    const openedAt = at(conflicting && openings[0] === "named" ? 200 : 100);
    const emitOpening = {
      named: (ms: number) =>
        storedEnvelopeSchemas["request.opened"].parse({
          ...emit(
            "request.opened",
            {
              requestId: namedId,
              kind: "permission",
              toolName: "Bash",
              ...(namedPrompt === undefined
                ? {}
                : { inputPreview: conflicting ? UNHELD_PREVIEW : PREVIEW }),
            },
            { ...LEAD, occurredAt: at(ms) },
          ),
          ...(namedPrompt === undefined ? {} : { correlationId: namedPrompt }),
        }),
      mapped: (ms: number) => notice(emit, { ms }),
      held: (ms: number) => bridge(emit, { ms }),
    };
    const events = openings.map((opening, index) => emitOpening[opening]((index + 1) * 100));
    const holdIndex = openings.indexOf("held");
    const observed = run(events.slice(0, holdIndex));
    expect(Object.values(observed.requests).some((request) => request.answerable)).toBe(false);

    const generic = emit(
      "request.opened",
      { requestId: genericId, kind: "permission" },
      { ...LEAD, occurredAt: at(400) },
    );
    const beforeAllow = [...events.slice(holdIndex), generic].reduce(reduce, observed);
    const afterAllow = reduce(beforeAllow, allow(emit, HOLD, ENGINE, 500));
    const otherIds = conflicting ? [genericId, namedId] : [genericId];
    expect(openIds(afterAllow)).toEqual(otherIds);
    expect(openIds(beforeAllow)).toEqual([HOLD, ...otherIds]);
    expect(beforeAllow.requests[HOLD]).toMatchObject({
      id: HOLD,
      state: "open",
      answerable: true,
      inputPreview: PREVIEW,
      openedAt,
    });
    expect(afterAllow.requests[HOLD]).toMatchObject({
      id: HOLD,
      state: "answered_here",
      inputPreview: PREVIEW,
      openedAt,
    });
    expect(afterAllow.requests[HOLD]?.mergedRequestIds.toSorted()).toEqual(
      conflicting ? [noticeId] : [noticeId, namedId],
    );
    expect(afterAllow.requests[noticeId]).toBeUndefined();
    expect(afterAllow.requests[namedId]).toEqual(
      conflicting ? observed.requests[namedId] : undefined,
    );
    expect(afterAllow.requests[genericId]).toMatchObject({
      id: genericId,
      state: "open",
      answerable: false,
      openedAt: at(400),
      mergedRequestIds: [],
    });
  });

  it("limits mapper-shaped producer observations to telemetry even beside a real hold", () => {
    const emit = eventStream();
    const namedId = "bridge:request:producer-observation";
    const named = emit(
      "request.opened",
      {
        requestId: namedId,
        kind: "permission",
        toolName: "Edit",
        inputPreview: JSON.stringify({ file_path: "example.txt" }),
      },
      { ...LEAD, sourceId: TELEMETRY, occurredAt: at(0) },
    );
    const observationId = "claude-code:request:producer-observation";
    const payload = { requestId: observationId, kind: "permission" } as const;
    const raw = inputEventSchemas["request.opened"].parse({
      ...LEAD,
      schemaVersion: 1,
      projectId: PROJECT,
      sourceId: TELEMETRY,
      sourceEventId: "producer-observation:request.opened",
      occurredAt: at(1000),
      correlationId: PROMPT,
      type: "request.opened",
      provenance: "live",
      payload,
    });
    expect(producerPolicyViolation(raw)).toBeUndefined();
    const observation = storedEnvelopeSchemas["request.opened"].parse({
      ...emit("request.opened", payload, LEAD),
      ...raw,
    });
    const observed = run([named, observation]);
    expect(openIds(observed)).toEqual([namedId, observationId]);
    expect(Object.values(observed.requests).map((request) => request.answerable)).toEqual([
      false,
      false,
    ]);

    const held = reduce(observed, bridge(emit, { ms: 2000 }));
    expect(openIds(held)).toEqual([HOLD, namedId]);
    expect(held.requests[HOLD]).toMatchObject({
      answerable: true,
      toolName: "Bash",
      inputPreview: PREVIEW,
      mergedRequestIds: [observationId],
    });
    expect(held.requests[namedId]).toEqual(observed.requests[namedId]);

    for (const requestId of [observationId, HOLD]) {
      expect(reduce(held, allow(emit, requestId, raw.sourceId)).requests).toEqual(held.requests);
    }
    expect(openIds(reduce(held, allow(emit)))).toEqual([namedId]);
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

  describe.each([
    { outcome: "city Allow", terminal: false },
    { outcome: "terminal answer", terminal: true },
  ])("after a promptless notice and a $outcome", ({ terminal }) => {
    it.each([
      {
        order: "bridge first, matching notice delivered before answer",
        noticeFirst: false,
        delayed: false,
      },
      {
        order: "bridge first, matching notice delivered after answer",
        noticeFirst: false,
        delayed: true,
      },
      {
        order: "notice first, matching notice delivered before answer",
        noticeFirst: true,
        delayed: false,
      },
      {
        order: "notice first, matching notice delivered after answer",
        noticeFirst: true,
        delayed: true,
      },
    ])("keeps the second notice independent ($order)", ({ noticeFirst, delayed }) => {
      const emit = eventStream();
      const early = noticeFirst ? notice(emit, { prompt: "", ms: -100 }) : undefined;
      const held = bridge(emit);
      const first = early ?? notice(emit, { prompt: "", ms: 1000 });
      const prior = run(noticeFirst ? [first, held] : [held, first]);
      expect(openIds(prior)).toEqual([HOLD]);
      expect(prior.requests[HOLD]?.mergedRequestIds).toEqual([first.payload.requestId]);

      const secondBefore = delayed ? undefined : notice(emit, { id: "notice-two", ms: 5000 });
      const resolution = terminal ? terminalAllow(emit) : allow(emit);
      const second = secondBefore ?? notice(emit, { id: "notice-two", ms: 5000 });
      const state = (delayed ? [resolution, second] : [second, resolution]).reduce(reduce, prior);
      const secondId = second.payload.requestId;
      expect(openIds(state)).toEqual([secondId]);
      expect(state.requests[secondId]).toMatchObject({ state: "open", answerable: false });
      expect(state.requests[HOLD]).toMatchObject({
        state: resolution.payload.resolution,
        mergedRequestIds: [first.payload.requestId],
      });
    });
  });

  it.each([
    { evidence: "no prior notice", joins: true },
    { evidence: "same known prompt on both notices", priorPrompt: PROMPT, joins: true },
    {
      evidence: "different known prompt on the second notice",
      priorPrompt: PROMPT,
      delayedPrompt: OTHER_PROMPT,
      joins: false,
    },
    {
      evidence: "no prompt on the second notice",
      priorPrompt: PROMPT,
      delayedPrompt: "",
      joins: false,
    },
  ])(
    "checks prompt evidence for a notice delivered after Allow ($evidence)",
    ({ priorPrompt, delayedPrompt = PROMPT, joins }) => {
      const emit = eventStream();
      const held = bridge(emit);
      const prior =
        priorPrompt === undefined ? [] : [notice(emit, { prompt: priorPrompt, ms: 1000 })];
      const allowed = allow(emit);
      const notification = notice(emit, { id: "notice-two", prompt: delayedPrompt, ms: 5000 });
      const noticeId = notification.payload.requestId;
      const state = run([held, ...prior, allowed, notification]);
      const aliases = prior.map((event) => event.payload.requestId);
      expect(openIds(state)).toEqual(joins ? [] : [noticeId]);
      expect(Object.keys(state.requests)).toEqual(joins ? [HOLD] : [HOLD, noticeId]);
      expect(state.requests[HOLD]).toMatchObject({
        state: "answered_here",
        openedAt: held.occurredAt,
        mergedRequestIds: joins ? [...aliases, noticeId] : aliases,
      });
      if (!joins) expect(state.requests[noticeId]?.answerable).toBe(false);
    },
  );

  it("retains a recent bridge answer when an earlier notice started its displayed wait", () => {
    const emit = eventStream();
    const older: StoredEnvelope[] = [];
    const subject = { agentId: "claude-code:other-session", sessionId: "other-session" };
    for (let index = 1; index <= RETAIN_CLOSED_REQUESTS; index += 1) {
      const requestId = `older-request-${index}`;
      const ms = index * 100;
      older.push(
        emit(
          "request.opened",
          { requestId, kind: "input" },
          { ...subject, sourceId: TELEMETRY, occurredAt: at(ms) },
        ),
        emit(
          "request.expired",
          { requestId },
          { ...subject, sourceId: ENGINE, occurredAt: at(ms + 10) },
        ),
      );
    }
    const held = bridge(emit, { ms: 6000 });
    const earlier = notice(emit, { ms: 0 });
    const allowed = allow(emit);
    const delayed = notice(emit, { id: "notice-two", ms: 6200 });
    const beforeAllow = run([...older, held, earlier]);
    expect(Object.keys(beforeAllow.requests)).toHaveLength(RETAIN_CLOSED_REQUESTS + 1);
    expect(beforeAllow.retired.requests).toBe(0);
    expect(openIds(beforeAllow)).toEqual([HOLD]);
    expect(beforeAllow.requests[HOLD]).toMatchObject({
      openedAt: earlier.occurredAt,
      mergedRequestIds: [earlier.payload.requestId],
    });

    const afterAllow = reduce(beforeAllow, allowed);
    expect(Object.keys(afterAllow.requests)).toHaveLength(RETAIN_CLOSED_REQUESTS);
    expect(afterAllow.retired.requests).toBe(1);
    expect.soft(afterAllow.requests[HOLD]).toMatchObject({
      state: "answered_here",
      openedAt: earlier.occurredAt,
      resolvedAt: allowed.occurredAt,
    });

    const afterDelivery = reduce(afterAllow, delayed);
    expect(openIds(afterDelivery)).toEqual([]);
    expect(Object.keys(afterDelivery.requests)).toHaveLength(RETAIN_CLOSED_REQUESTS);
    expect(afterDelivery.requests[HOLD]?.mergedRequestIds).toEqual([
      earlier.payload.requestId,
      delayed.payload.requestId,
    ]);
  });

  describe("retention with pending unheld aliases", () => {
    const foldedEdit = (emit: Emit, id: string, aliasId: string, prompt: string, ms: number) => [
      bridge(emit, { id: aliasId, sourceId: UNHELD, toolName: "Edit", prompt, ms }),
      bridge(emit, { id, toolName: "Edit", prompt, ms: ms + 20 }),
      allow(emit, id, ENGINE, ms + 40),
    ];
    const closedIds = (state: RequestsState) =>
      Object.values(state.requests)
        .filter((request) => request.state !== "open")
        .map((request) => request.id)
        .sort();

    it.each<{
      hook: ClaudeBoundary;
      scenario: string;
      ms: number;
      late?: boolean;
      pending?: boolean;
      closedAt?: string;
      subject?: typeof LEAD;
      foldIntoHeld?: boolean;
    }>([
      ...CLAUDE_BOUNDARIES.flatMap((hook) => [
        { hook, scenario: "clock rollback", ms: 400 },
        { hook, scenario: "later live boundary", ms: 800, closedAt: at(800) },
        { hook, scenario: "earlier spooled boundary", ms: 400, late: true, pending: true },
        { hook, scenario: "later spooled boundary", ms: 900, late: true, closedAt: at(900) },
      ]),
      {
        hook: "StopFailure",
        scenario: "lead failure while teammate waits",
        ms: 800,
        subject: TEAMMATE,
        pending: true,
      },
      ...[
        { scenario: "rollback", ms: 400 },
        { scenario: "same instant", ms: 500 },
        { scenario: "earlier spool", ms: 400, late: true, pending: true },
        { scenario: "later spool", ms: 900, late: true, closedAt: at(900) },
      ].map((row) => ({
        ...row,
        hook: "UserPromptSubmit" as const,
        scenario: `held Edit owner, ${row.scenario}`,
        foldIntoHeld: true,
      })),
    ])(
      "projects folded waits after mapped $hook ($scenario)",
      ({
        hook,
        ms,
        late = false,
        pending = false,
        closedAt,
        subject = LEAD,
        foldIntoHeld = false,
      }) => {
        const emit = eventStream();
        const editId = "bridge:request:held-edit";
        const aliasId = "bridge:request:folded-unheld";
        const aliasMs = foldIntoHeld ? 500 : 515;
        const base = foldIntoHeld ? [] : [bridge(emit, { sourceId: UNHELD, subject, ms: 500 })];
        const alias = bridge(emit, {
          id: aliasId,
          sourceId: UNHELD,
          toolName: foldIntoHeld ? "Edit" : "Bash",
          subject,
          ms: aliasMs,
        });
        const held = bridge(emit, { id: editId, toolName: "Edit", ms: 530 });
        const before = run([...base, alias, held]);
        const ownerId = foldIntoHeld ? editId : HOLD;
        expect(openIds(before)).toEqual(foldIntoHeld ? [editId] : [editId, HOLD]);
        expect(before.requests[ownerId]?.mergedRequestIds).toEqual([aliasId]);
        expect(before.bridgeAliases?.[aliasId]).toMatchObject({ openedAt: at(aliasMs) });
        expect(before.bridgeAliases?.[aliasId]?.closedAt).toBeUndefined();

        const after = claudeBoundary(emit, hook, ms, late).reduce(reduce, before);
        expect(openIds(after)).toEqual(pending && !foldIntoHeld ? [editId, HOLD] : [editId]);
        expect(after.requests[editId]).toEqual(before.requests[editId]);
        if (!pending && closedAt === undefined) {
          expect(after.bridgeAliases?.[aliasId]).toBeUndefined();
          expect(after.closedBridgeAliases ?? []).toEqual([]);
        } else {
          expect(after.bridgeAliases?.[aliasId]).toEqual({
            ...before.bridgeAliases?.[aliasId],
            ...(closedAt === undefined ? {} : { closedAt }),
          });
        }

        // An expiry can only end a wait still present in the checkpoint.
        const checkpoint = JSON.parse(canonicalJson(after)) as ProjectState;
        const expiry = emit(
          "request.expired",
          { requestId: aliasId },
          { sourceId: ENGINE, occurredAt: at(1200) },
        );
        const afterExpiry = reduce(checkpoint, expiry);
        expect(afterExpiry.bridgeAliases?.[aliasId]?.closedAt).toBe(pending ? at(1200) : closedAt);
        if (!pending) expect(afterExpiry).toEqual({ ...checkpoint, head: expiry.ingestSequence });
        expect(afterExpiry.requests[editId]).toEqual(before.requests[editId]);
      },
    );

    it.each<{
      scenario: string;
      hook?: ClaudeBoundary;
      ms: number;
      prompt?: string;
      allowFirst: boolean;
      ambiguous: boolean;
    }>([
      { scenario: "notice before Bash Allow", ms: 600, allowFirst: false, ambiguous: true },
      { scenario: "notice after Bash Allow", ms: 600, allowFirst: true, ambiguous: true },
      { scenario: "notice at the Edit close", ms: 900, allowFirst: true, ambiguous: false },
      {
        scenario: "notice and Bash in another prompt",
        ms: 600,
        prompt: "prompt-three",
        allowFirst: true,
        ambiguous: false,
      },
      ...CLAUDE_BOUNDARIES.slice(1).map((hook) => ({
        scenario: hook,
        hook,
        ms: 600,
        allowFirst: true,
        ambiguous: true,
      })),
    ])(
      "preserves an exact folded Edit close across a clock rollback ($scenario)",
      ({ ms, prompt = PROMPT, allowFirst, ambiguous, hook = "UserPromptSubmit" }) => {
        const emit = eventStream();
        const editId = "bridge:request:held-edit";
        const aliasId = "bridge:request:unheld-edit";
        const edits = foldedEdit(emit, editId, aliasId, PROMPT, 100);
        const bash = bridge(emit, { ms: 300, prompt });
        const exactClose = terminalAllow(emit, aliasId, 900);
        const closed = run([...edits, bash, exactClose]);
        expect(closed.bridgeAliases?.[aliasId]).toMatchObject({
          openedAt: at(100),
          closedAt: at(900),
        });
        const afterPrompt = claudeBoundary(emit, hook, 400).reduce(reduce, closed);
        if (ambiguous) {
          expect
            .soft(afterPrompt.bridgeAliases?.[aliasId])
            .toEqual(closed.bridgeAliases?.[aliasId]);
        }
        expect(openIds(afterPrompt)).toEqual([HOLD]);
        expect(afterPrompt.requests[HOLD]).toEqual(closed.requests[HOLD]);

        const allowed = () => allow(emit, HOLD, ENGINE, 1100);
        const delayed = () => notice(emit, { ms, prompt });
        const events = allowFirst ? [allowed(), delayed()] : [delayed(), allowed()];
        const after = events.reduce(reduce, afterPrompt);
        const noticeId = "claude-code:request:notice-one";
        expect(openIds(after)).toEqual(ambiguous ? [noticeId] : []);
        expect(after.requests[HOLD]).toMatchObject({
          state: "answered_here",
          mergedRequestIds: ambiguous ? [] : [noticeId],
        });
        if (ambiguous) {
          expect(after.requests[noticeId]).toMatchObject({
            answerable: false,
            openedAt: at(ms),
            state: "open",
          });
        }
      },
    );

    it.each([
      { order: "earlier notice first", times: [500, 1500], staysOpen: true },
      { order: "in-wait notice first", times: [1500, 500], staysOpen: true },
      { order: "middle notice during the wait", times: [500, 1500, 2300], staysOpen: true },
      { order: "all notices before the wait", times: [500, 800], staysOpen: false },
      { order: "all notices after the wait", times: [2100, 2300], staysOpen: false },
      { order: "notices on either side of the wait", times: [500, 2300], staysOpen: false },
      {
        order: "conflicting prompts within the group",
        times: [500, 1500],
        secondPrompt: OTHER_PROMPT,
        staysOpen: true,
      },
      {
        order: "group prompt differs from Edit",
        times: [500, 1500],
        groupPrompt: OTHER_PROMPT,
        staysOpen: false,
      },
      { order: "attached alias wait", times: [500, 1500], pair: "attached", staysOpen: true },
      { order: "retired alias wait", times: [500, 1500], pair: "retired", staysOpen: true },
    ] as const)(
      "uses every folded notice's occurrence time ($order)",
      ({ times, secondPrompt, groupPrompt = PROMPT, pair = "standalone" as const, staysOpen }) => {
        const emit = eventStream();
        const aliasId = "bridge:request:unheld-edit";
        const editId = "bridge:request:held-edit";
        const edits =
          pair === "standalone"
            ? [bridge(emit, { id: aliasId, sourceId: UNHELD, toolName: "Edit", ms: 1000 })]
            : foldedEdit(emit, editId, aliasId, PROMPT, 1000);
        const fillers =
          pair === "retired"
            ? Array.from({ length: RETAIN_CLOSED_REQUESTS }, (_, index) => {
                const id = `unrelated-${index}`;
                const ms = 1100 + index * 10;
                return [bridge(emit, { id, prompt: id, ms }), allow(emit, id, ENGINE, ms + 5)];
              }).flat()
            : [];
        const expired = emit(
          "request.expired",
          { requestId: aliasId },
          { sourceId: ENGINE, occurredAt: at(2000) },
        );
        const closed = run([...edits, ...fillers, expired]);
        expect(openIds(closed)).toEqual([]);
        if (pair === "attached") expect(closed.requests[editId]?.state).toBe("answered_here");
        if (pair === "retired") expect(closed.retired.requests).toBe(1);

        const notices = times.map((ms, index) =>
          notice(emit, {
            id: `folded-notice-${ms}`,
            ms,
            prompt: index === 1 ? (secondPrompt ?? groupPrompt) : groupPrompt,
          }),
        );
        const ids = notices.map((event) => event.payload.requestId);
        const [groupId, ...aliases] = ids;
        if (groupId === undefined) throw new Error("Expected a folded notice group");
        const folded = notices.reduce(reduce, closed);
        expect(openIds(folded)).toEqual([groupId]);
        expect(folded.requests[groupId]).toMatchObject({
          answerable: false,
          mergedRequestIds: aliases,
        });

        const bash = bridge(emit, { prompt: groupPrompt, ms: 2600 });
        const allowed = allow(emit, HOLD, ENGINE, 2800);
        const checkpoint = JSON.parse(canonicalJson(folded)) as ProjectState;
        const after = [bash, allowed].reduce(reduce, checkpoint);
        expect(projectStateHash(after)).toBe(
          projectStateHash(run([...edits, ...fillers, expired, ...notices, bash, allowed])),
        );
        expect({
          open: openIds(after),
          bash: after.requests[HOLD],
          group: after.requests[groupId],
        }).toMatchObject({
          open: staysOpen ? [groupId] : [],
          bash: {
            state: "answered_here",
            mergedRequestIds: staysOpen ? [] : [...aliases, groupId],
          },
          group: staysOpen
            ? { state: "open", answerable: false, mergedRequestIds: aliases }
            : undefined,
        });
      },
    );

    it.each([0, 7, 8, 57])(
      "caps closed alias history by close time even when ingested in reverse order (wait %i)",
      (chosen) => {
        const emit = eventStream();
        const indexes = Array.from({ length: 58 }, (_, index) => index);
        const aliasId = (index: number) => `alias-${index}`;
        const prompt = (index: number) => `prompt-${index}`;
        const opens = indexes.flatMap((index) => {
          const id = `held-edit-${index}`;
          const ms = index * 100;
          const fields = { toolName: "Edit", prompt: prompt(index) };
          return [
            bridge(emit, { ...fields, id: aliasId(index), sourceId: UNHELD, ms }),
            bridge(emit, { ...fields, id, ms: ms + 10 }),
            allow(emit, id, ENGINE, ms + 20),
          ];
        });
        const bash = bridge(emit, { prompt: prompt(chosen), ms: 6000 });
        const waiting = run([...opens, bash]);
        expect(waiting.retired.requests).toBe(8);
        expect(Object.keys(waiting.bridgeAliases ?? {}).sort()).toEqual(
          indexes.map(aliasId).sort(),
        );

        const resolutions = indexes.map((index) =>
          terminalAllow(emit, aliasId(index), 7000 - index),
        );
        const earlierClosures = resolutions.slice(0, -1);
        const last = resolutions.at(-1);
        if (last === undefined) throw new Error("Expected a final alias resolution");
        const pending = earlierClosures.reduce(reduce, waiting);
        expect(
          Object.entries(pending.bridgeAliases ?? {})
            .filter(([, alias]) => alias.closedAt === undefined)
            .map(([id]) => id),
        ).toEqual([aliasId(57)]);

        const observation = notice(emit, { prompt: prompt(chosen), ms: 6100 });
        const allowed = allow(emit, HOLD, ENGINE, 7100);
        const checkpoint = JSON.parse(canonicalJson(pending)) as ProjectState;
        const closed = reduce(checkpoint, last);
        expect(Object.keys(closed.bridgeAliases ?? {}).sort()).toEqual(
          indexes.slice(8, 50).map(aliasId).sort(),
        );
        expect(closed.closedBridgeAliases?.map((alias) => alias.promptId).sort()).toEqual(
          indexes.slice(0, 8).map(prompt).sort(),
        );
        const after = [observation, allowed].reduce(reduce, closed);
        expect(projectStateHash(after)).toBe(
          projectStateHash(run([...opens, bash, ...resolutions, observation, allowed])),
        );
        const noticeId = observation.payload.requestId;
        const vetoed = chosen !== 57;
        expect(openIds(after)).toEqual(vetoed ? [noticeId] : []);
        expect(after.requests[HOLD]).toMatchObject({
          state: "answered_here",
          mergedRequestIds: vetoed ? [] : [noticeId],
        });
        if (vetoed) expect(after.requests[noticeId]?.answerable).toBe(false);
      },
    );

    it.each([
      { evidence: "alias still pending", joins: false },
      { evidence: "conflicting prompt", bashPrompt: OTHER_PROMPT, joins: true },
      { evidence: "authorized terminal answer", release: "terminal", joins: true },
      { evidence: "owning agent completes a tool call", release: "completion", joins: true },
      { evidence: "session boundary", release: "boundary", joins: true },
    ] as const)(
      "keeps a pending alias relevant after its closed bridge is retired ($evidence)",
      ({ bashPrompt = PROMPT, release = "none" as const, joins }) => {
        const emit = eventStream();
        const editId = "__proto__";
        const aliasId = "constructor";
        const first = foldedEdit(emit, editId, aliasId, PROMPT, 0);
        const beforeFilling = run(first);
        expect(Object.hasOwn(beforeFilling.requests, editId)).toBe(true);
        expect(beforeFilling.requests[editId]?.mergedRequestIds).toEqual([aliasId]);

        const newest = Array.from(
          { length: RETAIN_CLOSED_REQUESTS },
          (_, index) => `newer-${index}`,
        );
        const history = [
          ...first,
          ...newest.flatMap((id, index) => {
            const ms = 1000 + index * 100;
            return [bridge(emit, { id, prompt: id, ms }), allow(emit, id, ENGINE, ms + 40)];
          }),
        ];
        const retained = run(history);
        expect
          .soft({
            closed: closedIds(retained),
            keptOldEdit: Object.hasOwn(retained.requests, editId),
            retired: retained.retired.requests,
          })
          .toEqual({ closed: newest.toSorted(), keptOldEdit: false, retired: 1 });

        const ms = 1000 + RETAIN_CLOSED_REQUESTS * 100;
        const releases = {
          none: () => [],
          terminal: () => [terminalAllow(emit, aliasId, ms)],
          completion: () => [
            emit(
              "tool_call.finished",
              { toolCallId: "edit-completion", phase: "succeeded" },
              { ...LEAD, occurredAt: at(ms) },
            ),
          ],
          boundary: () => [emit("session.turn_ended", {}, { ...TEAMMATE, occurredAt: at(ms) })],
        };
        const terminalEvidence = releases[release]();
        const bash = bridge(emit, { prompt: bashPrompt, ms: ms + 100 });
        const notification = notice(emit, { prompt: bashPrompt, ms: ms + 200 });
        const noticeId = notification.payload.requestId;
        const allowed = allow(emit, HOLD, ENGINE, ms + 300);
        const remaining = [...terminalEvidence, bash, notification, allowed];
        const checkpoint = JSON.parse(canonicalJson(retained)) as ProjectState;
        const after = remaining.reduce(reduce, checkpoint);
        expect(projectStateHash(after)).toBe(projectStateHash(run([...history, ...remaining])));
        expect(after.requests[noticeId]?.state).toBe(joins ? undefined : "open");
        expect(after.requests[HOLD]).toMatchObject({
          state: "answered_here",
          mergedRequestIds: joins ? [noticeId] : [],
        });
        if (!joins) expect(after.requests[noticeId]?.answerable).toBe(false);
      },
    );

    it.each([
      { ending: "completion", noticeTiming: "during wait", duringWait: true },
      { ending: "terminal answer", noticeTiming: "during wait", duringWait: true },
      { ending: "expiry", noticeTiming: "during wait", duringWait: true },
      { ending: "completion", noticeTiming: "after wait", duringWait: false },
      { ending: "terminal answer", noticeTiming: "after wait", duringWait: false },
      { ending: "expiry", noticeTiming: "after wait", duringWait: false },
      {
        ending: "completion",
        noticeTiming: "during wait with a conflicting prompt",
        duringWait: true,
        bashPrompt: OTHER_PROMPT,
      },
    ] as const)(
      "checks an out-of-order notice delivered after a retired alias ends by $ending ($noticeTiming)",
      ({ ending, duringWait, bashPrompt = PROMPT }) => {
        const emit = eventStream();
        const editId = "bridge:request:held-edit";
        const aliasId = "bridge:request:unheld-edit";
        const history = [
          ...foldedEdit(emit, editId, aliasId, PROMPT, 0),
          ...Array.from({ length: RETAIN_CLOSED_REQUESTS + 2 }, (_, index) => {
            const id = `unrelated-${index}`;
            const ms = 1000 + index * 100;
            return [bridge(emit, { id, prompt: id, ms }), allow(emit, id, ENGINE, ms + 40)];
          }).flat(),
        ];
        const retained = run(history);
        expect(retained.requests[editId]).toBeUndefined();
        expect(retained.retired.requests).toBe(3);
        expect(closedIds(retained)).toHaveLength(RETAIN_CLOSED_REQUESTS);

        const bashAt = 1000 + (RETAIN_CLOSED_REQUESTS + 2) * 100;
        const endAt = bashAt + 200;
        const bash = bridge(emit, { prompt: bashPrompt, ms: bashAt });
        const endings = {
          completion: () =>
            emit(
              "tool_call.finished",
              { toolCallId: "edit-completion", phase: "succeeded" },
              { ...LEAD, occurredAt: at(endAt) },
            ),
          "terminal answer": () => terminalAllow(emit, aliasId, endAt),
          expiry: () =>
            emit(
              "request.expired",
              { requestId: aliasId },
              { sourceId: ENGINE, occurredAt: at(endAt) },
            ),
        };
        const end = endings[ending]();
        const beforeDelivery = reduce(reduce(retained, bash), end);
        expect(openIds(beforeDelivery)).toEqual([HOLD]);

        const observation = notice(emit, {
          prompt: bashPrompt,
          ms: duringWait ? bashAt + 100 : endAt + 100,
        });
        const noticeId = observation.payload.requestId;
        const allowed = allow(emit, HOLD, ENGINE, endAt + 200);
        const checkpoint = JSON.parse(canonicalJson(beforeDelivery)) as ProjectState;
        const after = [observation, allowed].reduce(reduce, checkpoint);
        expect(projectStateHash(after)).toBe(
          projectStateHash(run([...history, bash, end, observation, allowed])),
        );
        const ambiguous = duringWait && bashPrompt === PROMPT;
        expect({
          open: openIds(after),
          bash: after.requests[HOLD],
          notice: after.requests[noticeId],
        }).toMatchObject({
          open: ambiguous ? [noticeId] : [],
          bash: { state: "answered_here", mergedRequestIds: ambiguous ? [] : [noticeId] },
          notice: ambiguous ? { state: "open", answerable: false } : undefined,
        });
      },
    );

    it("keeps exactly the newest capped closed records when all have open aliases", () => {
      const emit = eventStream();
      const closed = Array.from(
        { length: RETAIN_CLOSED_REQUESTS + 8 },
        (_, index) => `folded-edit-${index}`,
      );
      const state = run(
        closed.flatMap((id, index) => foldedEdit(emit, id, `alias-${id}`, id, index * 100)),
      );
      const retained = closedIds(state);
      expect({ closed: retained.length, retired: state.retired.requests }).toEqual({
        closed: RETAIN_CLOSED_REQUESTS,
        retired: 8,
      });
      expect(retained).toEqual(closed.slice(-RETAIN_CLOSED_REQUESTS).sort());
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
