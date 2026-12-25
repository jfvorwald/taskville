import type { StoredEnvelopeOf } from "@taskville/protocol";
import { clearLastTurn, updateAgent } from "./agents.ts";
import { appendUnique, getOwn, optional, put, removeKeys } from "./maps.ts";
import { earlierRunEndedAt, startsNewRun } from "./sessions.ts";
import { compareTimestamps } from "./time.ts";
import type { DomainEvent, EntitiesState, ToolCall } from "./types.ts";

// Tool calls, bounded for SC-006: the projection keeps each agent's open calls (at most
// MAX_OPEN_TOOL_CALLS_PER_AGENT, oldest dropped first) plus its latest finished call. Dropped
// calls stay in the event log for the feed (M5); the counters on the agent carry the rest.
//
// A call is counted when its start is seen, never at its finish, so a finish for a call that
// was dropped from the projection cannot count it twice. A finish that arrives before its start
// is recorded as is, and the start fills in its name, paths, and start time when it comes.
// Known limit of the bounded projection: once a call is dropped, a second start for the same
// toolCallId (under a new source event ID) cannot be told from a new call and is counted again.
// Decision ticket #138 (D1) holds the alternative, a bounded per-agent ring of counted IDs.

/**
 * Open calls kept per agent. A PreToolUse with no PostToolUse is real (S-2: internal helper
 * agents), so open calls must be capped too, not only finished ones.
 */
export const MAX_OPEN_TOOL_CALLS_PER_AGENT = 32;

/**
 * `stale` (staleForAgent, M7.15): a late event older than anything seen for the agent. Its call is
 * still recorded and counted, but it does not clear the agent's turn. `closedAt` is when the
 * session started again, for a call from its earlier run: that call can no longer be running.
 */
export function applyToolCallStarted(
  s: EntitiesState,
  e: StoredEnvelopeOf<"tool_call.started">,
  agentId: string,
  stale = false,
  closedAt?: string,
): EntitiesState {
  const p = e.payload;
  const existing = getOwn(s.toolCalls, p.toolCallId);
  if (existing?.startedAt !== undefined) return s; // repeated start: already recorded
  if (existing !== undefined && existing.agentId !== agentId) return s; // another agent's call
  const call: ToolCall =
    existing === undefined
      ? {
          id: p.toolCallId,
          agentId,
          ...optional("sessionId", e.sessionId),
          toolName: p.toolName,
          phase: closedAt === undefined ? "running" : "unfinished",
          filePaths: p.filePaths ?? [],
          ...optional("summary", p.summary),
          evidenceIds: appendUnique([], e.evidenceIds),
          startedAt: e.occurredAt,
          ...optional("finishedAt", closedAt),
          startSeq: e.ingestSequence,
        }
      : {
          // Its finish arrived first: fill in what the start reports, keep the outcome.
          ...existing,
          ...optional("sessionId", existing.sessionId ?? e.sessionId),
          toolName: p.toolName,
          filePaths: existing.filePaths.length > 0 ? existing.filePaths : (p.filePaths ?? []),
          ...optional("summary", existing.summary ?? p.summary),
          evidenceIds: appendUnique(e.evidenceIds, existing.evidenceIds),
          startedAt: e.occurredAt,
        };
  const owner = call.agentId;
  // One finished call is kept per agent, and an earlier run's call never replaces it.
  const superseded =
    existing === undefined &&
    closedAt !== undefined &&
    Object.values(s.toolCalls).some((c) => c.agentId === owner && c.phase !== "running");
  const withCall = superseded ? s : { ...s, toolCalls: put(s.toolCalls, call.id, call) };
  const counted = updateAgent(withCall, owner, (agent) => {
    const next = { ...agent, toolCallCount: agent.toolCallCount + 1 };
    return stale ? next : clearLastTurn(next, "tool");
  });
  return call.phase === "running" ? capOpenCalls(counted, owner) : counted;
}

/**
 * `stale` (staleForAgent, M7.15): a late finish older than anything seen for the agent does not
 * move its failure streak or clear its turn. A late finish older than the agent's kept finished
 * call does not replace it; the call leaves the projection as finished (it stays in the log).
 */
export function applyToolCallFinished(
  s: EntitiesState,
  e: StoredEnvelopeOf<"tool_call.finished">,
  agentId: string,
  stale = false,
): EntitiesState {
  const p = e.payload;
  const existing = getOwn(s.toolCalls, p.toolCallId);
  // A repeated finish is ignored; a recorded result replaces `unfinished` (M2.13).
  if (existing !== undefined && existing.phase !== "running" && existing.phase !== "unfinished") {
    return s;
  }
  if (existing !== undefined && existing.agentId !== agentId) return s; // another agent's call
  const summary = p.summary ?? existing?.summary;
  const finished: ToolCall =
    existing === undefined
      ? {
          // The start was never seen: record what the finish says and invent nothing else.
          id: p.toolCallId,
          agentId,
          ...optional("sessionId", e.sessionId),
          phase: p.phase,
          filePaths: [],
          ...optional("summary", summary),
          evidenceIds: appendUnique([], e.evidenceIds),
          finishedAt: e.occurredAt,
          ...optional("durationMs", p.durationMs),
          startSeq: e.ingestSequence,
        }
      : {
          ...existing,
          phase: p.phase,
          ...optional("summary", summary),
          evidenceIds: appendUnique(existing.evidenceIds, e.evidenceIds),
          finishedAt: e.occurredAt,
          ...optional("durationMs", p.durationMs),
        };
  const owner = finished.agentId;

  // Keep only this call as the owner's latest finished call, unless a late result is older.
  const toolCalls =
    newerKeptFinish(s, e, owner, finished.id) !== undefined
      ? removeKeys(s.toolCalls, new Set([finished.id]))
      : put(
          removeKeys(
            s.toolCalls,
            new Set(
              Object.values(s.toolCalls)
                .filter((c) => c.agentId === owner && c.phase !== "running" && c.id !== finished.id)
                .map((c) => c.id),
            ),
          ),
          finished.id,
          finished,
        );
  if (stale) return { ...s, toolCalls };
  // One finished call is kept per agent, so it tells when the previous result came.
  const previous = Object.values(s.toolCalls).find(
    (c) => c.agentId === owner && c.phase !== "running" && c.id !== finished.id,
  )?.finishedAt;
  const newRun = startsNewRun(s, e, owner, previous);
  return updateAgent({ ...s, toolCalls }, owner, (agent) => {
    const counted = {
      ...agent,
      // A returned call reports no outcome: it neither extends nor resets the streak.
      consecutiveToolFailures:
        p.phase === "failed"
          ? (newRun ? 0 : agent.consecutiveToolFailures) + 1
          : p.phase === "returned"
            ? agent.consecutiveToolFailures
            : 0,
    };
    return clearLastTurn(counted, p.phase === "succeeded" ? "tool_succeeded" : "tool");
  });
}

/**
 * The running calls a boundary event closes, in `s` as it stands before the event, oldest start
 * first (see `closeUnfinishedCalls` for the rule). The feed reuses this so it shows every closed
 * call as `unfinished`, where the bounded projection keeps only the latest per agent (M5.15).
 */
export function callsClosedAtBoundary(
  s: EntitiesState,
  e: DomainEvent,
  agentId: string,
): ToolCall[] {
  const sessionId = e.type === "agent.finished" ? undefined : e.sessionId;
  const ownsSession = sessionId !== undefined && getOwn(s.sessions, sessionId)?.agentId === agentId;
  const late = e.late || e.type === "session.started" || earlierRunEndedAt(s, e) !== undefined;
  const closes = (c: ToolCall): boolean => {
    if (c.phase !== "running") return false;
    // A late boundary cannot close a call that started after it (M7.15). Nor can a session's new
    // start, which can arrive after the first calls of the run it begins, or a boundary of the run
    // before that.
    if (late && c.startedAt !== undefined && compareTimestamps(c.startedAt, e.occurredAt) > 0) {
      return false;
    }
    if (e.type === "session.ended" && sessionId !== undefined && c.sessionId === sessionId) {
      return true;
    }
    const inScope =
      sessionId === undefined || c.sessionId === undefined || c.sessionId === sessionId;
    if (c.agentId === agentId) return inScope;
    if (!ownsSession || c.sessionId !== sessionId) return false;
    return getOwn(s.agents, c.agentId)?.registered !== true;
  };
  return Object.values(s.toolCalls)
    .filter(closes)
    .sort((a, b) => (laterStart(a, b) ? 1 : -1));
}

/**
 * Closes running calls that will never get a `tool_call.finished` (data-model.md "Unfinished
 * tool calls", M2.13). `e` is a boundary event of agent `agentId`:
 * - its own running calls in the event's session (all of them for `agent.finished`, or for an
 *   event with no session) close;
 * - when the agent owns the event's session, running calls there of unregistered agents
 *   (internal helpers, S-2) close too;
 * - `session.ended` closes every running call in the session. `session.started` is a boundary
 *   only when the session starts again after an end.
 * Closed calls become `unfinished` at the event's time. No counter or turn changes. For each
 * affected agent only the latest started of its closed calls is kept as its finished call, unless
 * `e` is late or a new start and the agent already keeps a call that finished after it (M7.15):
 * then that call stays and the closed ones leave the projection.
 */
export function closeUnfinishedCalls(
  s: EntitiesState,
  e: DomainEvent,
  agentId: string,
): EntitiesState {
  const closing = callsClosedAtBoundary(s, e, agentId);
  if (closing.length === 0) return s;

  // Per agent, keep the latest started closed call as its one finished call.
  const kept = new Map<string, ToolCall>();
  for (const call of closing) {
    const best = kept.get(call.agentId);
    if (best === undefined || laterStart(call, best)) kept.set(call.agentId, call);
  }
  const drop = new Set<string>();
  for (const owner of [...kept.keys()]) {
    if (newerKeptFinish(s, e, owner) === undefined) continue;
    kept.delete(owner);
    for (const c of closing) if (c.agentId === owner) drop.add(c.id);
  }
  for (const c of Object.values(s.toolCalls)) {
    const keep = kept.get(c.agentId);
    if (keep === undefined || c.id === keep.id) continue;
    if (c.phase !== "running" || closing.includes(c)) drop.add(c.id);
  }
  let toolCalls = removeKeys(s.toolCalls, drop);
  for (const call of kept.values()) {
    toolCalls = put(toolCalls, call.id, { ...call, phase: "unfinished", finishedAt: e.occurredAt });
  }
  return { ...s, toolCalls };
}

/**
 * For a late event (M7.15) or a session's new start, which can arrive after the first results of
 * its run: the agent's kept finished call when it finished after `e`, so an older result must not
 * replace it. Other live events always replace it (ARCHITECTURE.md 7.3).
 */
function newerKeptFinish(
  s: EntitiesState,
  e: DomainEvent,
  agentId: string,
  exceptId?: string,
): ToolCall | undefined {
  if (!e.late && e.type !== "session.started") return undefined;
  return Object.values(s.toolCalls).find(
    (c) =>
      c.agentId === agentId &&
      c.phase !== "running" &&
      c.id !== exceptId &&
      c.finishedAt !== undefined &&
      compareTimestamps(c.finishedAt, e.occurredAt) > 0,
  );
}

const laterStart = (a: ToolCall, b: ToolCall): boolean =>
  a.startSeq !== b.startSeq ? a.startSeq > b.startSeq : a.id > b.id;

function capOpenCalls(s: EntitiesState, agentId: string): EntitiesState {
  const open = Object.values(s.toolCalls).filter(
    (c) => c.agentId === agentId && c.phase === "running",
  );
  if (open.length <= MAX_OPEN_TOOL_CALLS_PER_AGENT) return s;
  open.sort((a, b) => a.startSeq - b.startSeq || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const drop = new Set(open.slice(0, open.length - MAX_OPEN_TOOL_CALLS_PER_AGENT).map((c) => c.id));
  return { ...s, toolCalls: removeKeys(s.toolCalls, drop) };
}
