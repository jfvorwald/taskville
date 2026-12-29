import type { Activity } from "@taskville/protocol";
import { getOwn, omit, optional, put } from "./maps.ts";
import { compareTimestamps, epochMillis, laterTimestamp } from "./time.ts";
import type {
  ActivityEntry,
  AgentActivity,
  DomainEvent,
  EntitiesState,
  Session,
  TestResultEvidence,
} from "./types.ts";

// Sessions and activity. An agent may have several open sessions; its primary activity is that
// of the most recently started open one (data-model.md). A session belongs to the agent that
// first reported it, and no other agent's events change it: in-process teammates share the
// lead's session_id (S-2), so their activity is the teammate's own, not the lead's session's.

/** The activities that are work, as opposed to idle, waiting or unknown. */
export const WORKING: ReadonlySet<Activity> = new Set<Activity>([
  "implementing",
  "testing",
  "reviewing",
  "researching",
  "documenting",
  "dispatching",
  "handing_off",
]);

const unknownActivity = (since: string): ActivityEntry => ({
  activity: "unknown",
  heuristic: false,
  since,
});

/** The session if `agentId` owns it; otherwise undefined. */
function ownSession(s: EntitiesState, agentId: string, sessionId: string): Session | undefined {
  const session = getOwn(s.sessions, sessionId);
  return session?.agentId === agentId ? session : undefined;
}

/** The ID of an agent running inside another agent's session (`<runtime>:<session>:<agent>`). */
const NESTED_AGENT = /^(?:claude-code|codex):[^:]+:[^:]+$/;

/**
 * Whether `agentId` may own a session it names first (M2.13). A subagent never does, nor does
 * an agent that runs inside another agent's session (in-process teammates, helpers, and
 * subagents whose registration has not arrived), since the session they name is their lead's.
 * A split-pane teammate has its own session and keeps it.
 */
function mayOwnSession(s: EntitiesState, agentId: string): boolean {
  if (getOwn(s.agents, agentId)?.kind === "subagent") return false;
  return !NESTED_AGENT.test(agentId);
}

/**
 * The session, created as open (with no start time) if this is the first we hear of it and the
 * agent may own it.
 */
function ensureSession(
  s: EntitiesState,
  e: DomainEvent,
  agentId: string,
  sessionId: string,
): EntitiesState {
  if (Object.hasOwn(s.sessions, sessionId) || !mayOwnSession(s, agentId)) return s;
  const session: Session = {
    id: sessionId,
    agentId,
    sourceId: e.sourceId,
    provenance: e.provenance,
    firstSeenAt: e.occurredAt,
    startSeq: e.ingestSequence,
    activity: unknownActivity(e.occurredAt),
  };
  return { ...s, sessions: put(s.sessions, sessionId, session) };
}

export function applySessionStarted(
  s: EntitiesState,
  e: DomainEvent & { type: "session.started" },
  agentId: string,
  sessionId: string,
): EntitiesState {
  const existing = getOwn(s.sessions, sessionId);
  if (existing !== undefined && existing.agentId !== agentId) return s;
  if (existing === undefined && !mayOwnSession(s, agentId)) return s;
  const workingDirectory = optional("workingDirectory", e.payload.workingDirectory);
  // A start older than the recorded end arrived late (async hooks race, S-2): it fills in the
  // start time but does not reopen the session.
  const reopens =
    existing === undefined ||
    (existing.endedAt !== undefined && compareTimestamps(e.occurredAt, existing.endedAt) > 0);
  let session: Session;
  if (reopens) {
    // New, or reopened after it ended: it becomes the most recently started session. What the
    // new run already reported before this start stays.
    const isNewer = (at: string | undefined) =>
      at !== undefined && compareTimestamps(at, e.occurredAt) > 0;
    session = {
      ...(existing === undefined
        ? {}
        : {
            ...omit(existing, [
              "endedAt",
              ...(isNewer(existing.lastLiveWorkAt) ? [] : (["lastLiveWorkAt"] as const)),
              ...(isNewer(existing.livePromptAt) ? [] : (["livePromptAt"] as const)),
              // The earlier run's prompt says nothing about this one.
              ...(isNewer(existing.promptAt) ? [] : (["promptLine"] as const)),
            ]),
            reopenedAt: e.occurredAt,
          }),
      id: sessionId,
      agentId,
      sourceId: existing?.sourceId ?? e.sourceId,
      provenance: existing?.provenance ?? e.provenance,
      firstSeenAt: existing?.firstSeenAt ?? e.occurredAt,
      startedAt: e.occurredAt,
      startSeq: e.ingestSequence,
      ...workingDirectory,
      activity:
        existing !== undefined && isNewer(existing.activity.since)
          ? existing.activity
          : unknownActivity(e.occurredAt),
    };
  } else {
    // Already open, or a late start for an ended session: fill in what was missing.
    const again =
      existing.endedAt === undefined &&
      existing.startedAt !== undefined &&
      compareTimestamps(e.occurredAt, existing.startedAt) > 0;
    session = {
      ...existing,
      ...(again
        ? { lastStartAt: laterTimestamp(existing.lastStartAt ?? e.occurredAt, e.occurredAt) }
        : {}),
      startedAt: existing.startedAt ?? e.occurredAt,
      ...workingDirectory,
    };
  }
  return { ...s, sessions: put(s.sessions, sessionId, withTitle(session, e)) };
}

/** Whether `e` happened before `at`. */
const isBefore = (e: DomainEvent, at: string | undefined): boolean =>
  at !== undefined && compareTimestamps(e.occurredAt, at) < 0;

/**
 * Whether `e`, dated before `at`, may in fact be newer: the shim dates a spooled hook to the whole
 * second. `spooled` is the event's own `late`, not the one an earlier run's event is given.
 */
function mayBeNewer(e: DomainEvent, at: string, spooled: boolean): boolean {
  const second = (timestamp: string) => Math.floor(epochMillis(timestamp) / 1000);
  const precise = /\.\d*[1-9]/.test(e.occurredAt);
  return spooled && !precise && second(e.occurredAt) === second(at);
}

/** A start names the session or unnames it, unless a later start already has. */
function withTitle(session: Session, e: DomainEvent & { type: "session.started" }): Session {
  if (isBefore(e, session.titleAt)) return session;
  return {
    ...omit(session, ["title"]),
    titleAt: e.occurredAt,
    ...optional("title", e.payload.title),
  };
}

/**
 * A submission replaces the session's prompt line, or clears it when it brings none. One older
 * than the newest submission or than the session's current run changes nothing. A late one that
 * a later turn event has overtaken leaves no line: its words may be from the turn before. Nor
 * does a spooled one from the same second as the newest: either could be the current one.
 */
export function applyPromptLine(
  s: EntitiesState,
  e: DomainEvent & { type: "session.prompt_submitted" },
  agentId: string,
  sessionId: string,
  spooled: boolean,
): EntitiesState {
  const session = ownSession(s, agentId, sessionId);
  if (session === undefined) return s;
  if (session.promptAt !== undefined && isBefore(e, session.promptAt)) {
    if (!mayBeNewer(e, session.promptAt, spooled)) return s;
    return { ...s, sessions: put(s.sessions, sessionId, omit(session, ["promptLine"])) };
  }
  if (isBefore(e, session.reopenedAt)) return s;
  const overtaken = e.late && isBefore(e, session.lastTurnEventAt);
  const next: Session = {
    ...omit(session, ["promptLine"]),
    promptAt: e.occurredAt,
    ...optional("promptLine", overtaken ? undefined : e.payload.promptLine),
  };
  return { ...s, sessions: put(s.sessions, sessionId, next) };
}

/**
 * When the session of `e` started again, if `e` belongs to its run before that; otherwise
 * undefined. Such an event is history, however it arrives. It covers the session's own agent and
 * its unregistered helpers. A registered helper can work on across its parent's restart.
 */
export function earlierRunEndedAt(s: EntitiesState, e: DomainEvent): string | undefined {
  if (e.agentId === undefined || e.sessionId === undefined) return undefined;
  const session = getOwn(s.sessions, e.sessionId);
  if (session?.reopenedAt === undefined) return undefined;
  if (compareTimestamps(e.occurredAt, session.reopenedAt) >= 0) return undefined;
  const covered = session.agentId === e.agentId || getOwn(s.agents, e.agentId)?.registered !== true;
  return covered ? session.reopenedAt : undefined;
}

/** Whether `e` ends a run from before the session's latest start, and arrived after that start. */
export function endsEarlierRun(s: EntitiesState, e: DomainEvent): boolean {
  if (e.type !== "session.ended" || e.sessionId === undefined) return false;
  const startAt = getOwn(s.sessions, e.sessionId)?.lastStartAt;
  return startAt !== undefined && compareTimestamps(e.occurredAt, startAt) < 0;
}

/** Whether the agent has an open session other than `sessionId`. */
export const hasOtherOpenSession = (
  s: EntitiesState,
  agentId: string,
  sessionId: string,
): boolean =>
  Object.values(s.sessions).some(
    (o) => o.agentId === agentId && o.id !== sessionId && o.endedAt === undefined,
  );

/** The hook sources. A transcript or another importer is not evidence of live work. */
const LIVE_RUNTIMES: ReadonlySet<string> = new Set(["claude-code", "codex"]);

/** Records a live start of work in the agent's own session (`Session.lastLiveWorkAt`). */
export const markLiveWork = (s: EntitiesState, e: DomainEvent, agentId: string): EntitiesState =>
  markLive(s, e, agentId, "lastLiveWorkAt");

/** Records a prompt reported live in the agent's own session (`Session.livePromptAt`). */
export const markLivePrompt = (s: EntitiesState, e: DomainEvent, agentId: string): EntitiesState =>
  markLive(s, e, agentId, "livePromptAt");

function markLive(
  s: EntitiesState,
  e: DomainEvent,
  agentId: string,
  key: "lastLiveWorkAt" | "livePromptAt",
): EntitiesState {
  if (e.late || e.provenance !== "live" || !LIVE_RUNTIMES.has(e.sourceId)) return s;
  if (e.sessionId === undefined) return s;
  // A tool can be reported before the session's own start.
  const ensured = ensureSession(s, e, agentId, e.sessionId);
  const session = ownSession(ensured, agentId, e.sessionId);
  if (session === undefined) return s;
  const turnAt = session.lastTurnEventAt;
  if (turnAt !== undefined && compareTimestamps(e.occurredAt, turnAt) < 0) return s;
  const before = session[key];
  const at = before === undefined ? e.occurredAt : laterTimestamp(before, e.occurredAt);
  return {
    ...ensured,
    sessions: put(ensured.sessions, session.id, { ...session, [key]: at }),
  };
}

/** A turn event ends the work before it. Work that started after it stays. */
export function clearLiveWork(
  s: EntitiesState,
  e: DomainEvent,
  agentId: string,
  sessionId: string,
): EntitiesState {
  const session = ownSession(s, agentId, sessionId);
  if (session === undefined) return s;
  const work = session.lastLiveWorkAt;
  const over = work !== undefined && compareTimestamps(work, e.occurredAt) <= 0;
  const next: Session = {
    ...(over ? omit(session, ["lastLiveWorkAt"]) : session),
    lastTurnEventAt: laterTimestamp(session.lastTurnEventAt ?? e.occurredAt, e.occurredAt),
  };
  return { ...s, sessions: put(s.sessions, sessionId, next) };
}

export function applySessionEnded(
  s: EntitiesState,
  e: DomainEvent,
  agentId: string,
  sessionId: string,
  spooled: boolean,
): EntitiesState {
  const ensured = ensureSession(s, e, agentId, sessionId);
  const session = ownSession(ensured, agentId, sessionId);
  if (session === undefined || session.endedAt !== undefined) return ensured;
  // An end from before the latest start is an earlier run's, reported after the resume. That
  // start could not tell whether the run was new, so the earlier run's prompt goes now.
  if (endsEarlierRun(ensured, e)) {
    const promptAt = session.promptAt ?? e.occurredAt;
    if (isBefore(e, promptAt) && !mayBeNewer(e, promptAt, spooled)) return ensured;
    const next: Session = {
      ...omit(session, ["promptLine"]),
      promptAt: laterTimestamp(promptAt, e.occurredAt),
    };
    return { ...ensured, sessions: put(ensured.sessions, sessionId, next) };
  }
  // A late end older than the session's activity is history: the session has moved on (M7.15).
  if (e.late && compareTimestamps(e.occurredAt, session.activity.since) < 0) return ensured;
  return {
    ...ensured,
    sessions: put(ensured.sessions, sessionId, { ...session, endedAt: e.occurredAt }),
  };
}

/** Any other session event: proves the session exists, so record it if new. */
export const applySessionSeen = ensureSession;

/**
 * The agent's most recently started open session, by start time (`startedAt`, or `firstSeenAt`
 * for a session whose start was never reported), then by the order it was opened, then by ID.
 * Start time, not arrival order, because a start can arrive after other events (S-2).
 */
function primarySession(s: EntitiesState, agentId: string): Session | undefined {
  let primary: Session | undefined;
  for (const session of Object.values(s.sessions)) {
    if (session.agentId !== agentId || session.endedAt !== undefined) continue;
    if (primary === undefined || startsAfter(session, primary)) primary = session;
  }
  return primary;
}

function startsAfter(a: Session, b: Session): boolean {
  const byTime = compareTimestamps(a.startedAt ?? a.firstSeenAt, b.startedAt ?? b.firstSeenAt);
  if (byTime !== 0) return byTime > 0;
  if (a.startSeq !== b.startSeq) return a.startSeq > b.startSeq;
  return a.id > b.id;
}

/**
 * Sets an activity for `agentId`. A named session the agent owns gets it; a named session no one
 * has reported yet is recorded as the agent's. A session named by an event but owned by another
 * agent is never written; the activity goes to the agent itself. With no session named, it goes
 * to the agent's primary session, or, with no open session, to the agent.
 */
export function setActivity(
  s: EntitiesState,
  e: DomainEvent,
  agentId: string,
  sessionId: string | undefined,
  entry: ActivityEntry,
): EntitiesState {
  let state = s;
  let target: Session | undefined;
  if (sessionId === undefined) {
    target = primarySession(state, agentId);
  } else {
    state = ensureSession(state, e, agentId, sessionId);
    target = ownSession(state, agentId, sessionId);
  }
  // A late (replayed) entry older than the activity it would replace must not regress it.
  const held = target !== undefined ? target.activity : getOwn(state.activity, agentId);
  if (e.late && held !== undefined && compareTimestamps(e.occurredAt, held.since) < 0) return state;
  if (target !== undefined) {
    return { ...state, sessions: put(state.sessions, target.id, { ...target, activity: entry }) };
  }
  const current = getOwn(state.activity, agentId);
  if (current === undefined) return state;
  return { ...state, activity: put(state.activity, agentId, { ...viewBase(current), ...entry }) };
}

/**
 * An event that proves the agent is mid-turn (a prompt, a tool call) takes its session out of
 * idle, to unknown, until a classified activity arrives. Any activity other than idle is kept.
 */
export function leaveIdle(
  s: EntitiesState,
  e: DomainEvent,
  agentId: string,
  sessionId: string | undefined,
): EntitiesState {
  const target =
    sessionId === undefined ? primarySession(s, agentId) : ownSession(s, agentId, sessionId);
  if (target === undefined || target.activity.activity !== "idle") return s;
  return setActivity(s, e, agentId, target.id, unknownActivity(e.occurredAt));
}

export function setLatestEvidence(
  s: EntitiesState,
  agentId: string,
  latestEvidence: TestResultEvidence,
): EntitiesState {
  const current = getOwn(s.activity, agentId);
  if (current === undefined) return s;
  return { ...s, activity: put(s.activity, agentId, { ...current, latestEvidence }) };
}

/** The fields of an AgentActivity that do not come from an activity entry. */
const viewBase = (current: AgentActivity) => ({
  agentId: current.agentId,
  ...optional("latestEvidence", current.latestEvidence),
  openSessionCount: current.openSessionCount,
});

/**
 * Recomputes an agent's primary activity from its sessions. When the last open session ends,
 * the agent becomes idle as of that event; with no session at all, the agent-level entry stays.
 */
export function refreshActivity(s: EntitiesState, e: DomainEvent, agentId: string): EntitiesState {
  const current = getOwn(s.activity, agentId);
  if (current === undefined) return s;
  let openSessionCount = 0;
  for (const session of Object.values(s.sessions)) {
    if (session.agentId === agentId && session.endedAt === undefined) openSessionCount += 1;
  }
  const primary = primarySession(s, agentId);
  const base = { ...viewBase(current), openSessionCount };
  let next: AgentActivity;
  if (primary !== undefined) {
    next = { ...base, sessionId: primary.id, ...primary.activity };
  } else if (current.sessionId !== undefined) {
    next = { ...base, activity: "idle", heuristic: false, since: e.occurredAt };
  } else {
    next = { ...current, openSessionCount };
  }
  return { ...s, activity: put(s.activity, agentId, next) };
}
