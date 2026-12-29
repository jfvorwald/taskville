import { REASON_MAX_CHARS } from "@taskville/protocol";
import {
  applyRegistration,
  applyTeamEnded,
  applyTeamStarted,
  clearLastTurn,
  setLastTurn,
  staleForAgent,
  touchAgent,
  updateAgent,
  withoutTurn,
} from "./agents.ts";
import { getOwn } from "./maps.ts";
import {
  applyPromptLine,
  applySessionEnded,
  applySessionSeen,
  applySessionStarted,
  clearLiveWork,
  earlierRunEndedAt,
  endsEarlierRun,
  hasOtherOpenSession,
  leaveIdle,
  markLivePrompt,
  markLiveWork,
  refreshActivity,
  setActivity,
  setLatestEvidence,
  WORKING,
} from "./sessions.ts";
import {
  applyTaskAssigned,
  applyTaskCreated,
  applyTaskHandoff,
  applyTaskStatusChanged,
} from "./tasks.ts";
import { compareTimestamps } from "./time.ts";
import { applyToolCallFinished, applyToolCallStarted, closeUnfinishedCalls } from "./tool-calls.ts";
import type { DomainEvent, EntitiesState } from "./types.ts";

export { applyRegistration } from "./agents.ts";
export { earlierRunEndedAt } from "./sessions.ts";
export { compareTimestamps, laterTimestamp } from "./time.ts";
export { callsClosedAtBoundary, MAX_OPEN_TOOL_CALLS_PER_AGENT } from "./tool-calls.ts";
export type * from "./types.ts";

// The entities slice: agents, teams, sessions, tasks, activity, and tool calls (ARCHITECTURE.md
// section 6, data-model.md). Pure: time comes only from `occurredAt`, and nothing reads a clock,
// randomness, or I/O. Request, command, and attention events are another slice's (M1.08); here
// they only mark their agent as seen.

export const initialEntities = (): EntitiesState => ({
  agents: {},
  teams: {},
  sessions: {},
  toolCalls: {},
  tasks: {},
  activity: {},
});

/** Applies one event to the entity keys of `state`, leaving every other key as it was. */
export function reduceEntities<S extends EntitiesState>(state: S, event: DomainEvent): S {
  const before: EntitiesState = {
    agents: state.agents,
    teams: state.teams,
    sessions: state.sessions,
    toolCalls: state.toolCalls,
    tasks: state.tasks,
    activity: state.activity,
  };
  const after = applyEvent(before, event);
  return after === before ? state : { ...state, ...after };
}

function applyEvent(s0: EntitiesState, event: DomainEvent): EntitiesState {
  // An event of a session's earlier run gets the rules for late events, even when it arrives live.
  const closedAt = earlierRunEndedAt(s0, event);
  const earlier = closedAt !== undefined || endsEarlierRun(s0, event);
  const e: DomainEvent = earlier && !event.late ? { ...event, late: true } : event;
  const agentId = e.agentId;
  // Judged before this event widens the agent's seen times (M7.15).
  const stale = closedAt !== undefined || (agentId !== undefined && staleForAgent(s0, e, agentId));
  // Registration decides for itself whether the event counts (an identity conflict does not).
  let s = agentId === undefined || e.type === "agent.registered" ? s0 : touchAgent(s0, e, agentId);

  switch (e.type) {
    case "agent.registered":
      if (agentId === undefined) return s;
      return refreshActivity(applyRegistration(s, e, agentId), e, agentId);
    case "agent.connected":
    case "agent.disconnected": {
      if (agentId === undefined) return s;
      const connection = e.type === "agent.connected" ? "connected" : "disconnected";
      return updateAgent(s, agentId, (a) =>
        a.connection === connection ? a : { ...a, connection },
      );
    }
    case "agent.finished":
      if (agentId === undefined) return s;
      s = updateAgent(s, agentId, (a) => {
        const finished = { ...a, finishedAt: e.occurredAt };
        const summary = e.payload.summary;
        if (summary === undefined || summary.trim() === "") return finished;
        return { ...finished, resultSummary: [...summary].slice(0, REASON_MAX_CHARS).join("") };
      });
      return closeUnfinishedCalls(s, e, agentId);
    case "team.started":
      return applyTeamStarted(s, e);
    case "team.ended":
      return applyTeamEnded(s, e);
    case "session.started":
    case "session.ended":
    case "session.prompt_submitted":
    case "session.turn_ended":
    case "session.turn_failed":
    case "session.idle_prompt": {
      const sessionId = e.sessionId;
      if (agentId === undefined || sessionId === undefined) return s;
      if (e.type === "session.started") {
        s = applySessionStarted(s, e, agentId, sessionId);
        s = leaveEarlierRun(s0, s, e, agentId, sessionId, stale);
      } else if (e.type === "session.ended")
        s = applySessionEnded(s, e, agentId, sessionId, event.late);
      else s = applySessionSeen(s, e, agentId, sessionId);
      if (e.type === "session.prompt_submitted")
        s = applyPromptLine(s, e, agentId, sessionId, event.late);
      if (!stale) {
        s = updateAgent(s, agentId, (a) => turnEffect(a, e.type, e.occurredAt, sessionId));
      }
      if (e.type !== "session.started") s = clearLiveWork(s, e, agentId, sessionId);
      if (CLOSES_UNFINISHED.has(e.type)) s = closeUnfinishedCalls(s, e, agentId);
      if (e.type === "session.prompt_submitted" && !stale) {
        s = leaveIdle(s, e, agentId, sessionId);
        s = markLivePrompt(s, e, agentId);
      }
      return refreshActivity(s, e, agentId);
    }
    case "task.created":
    case "task.assigned":
    case "task.status_changed":
    case "task.handoff": {
      const taskId = e.taskId;
      if (taskId === undefined) return s;
      if (e.type === "task.created") return applyTaskCreated(s, e, taskId);
      if (e.type === "task.assigned") return applyTaskAssigned(s, e, taskId);
      if (e.type === "task.status_changed") return applyTaskStatusChanged(s, e, taskId);
      s = applyTaskHandoff(s, e, taskId);
      // The sender acted, so it counts as seen; the recipient did not, so it is not touched.
      const from = e.payload.fromAgentId;
      if (from !== agentId) s = touchAgent(s, e, from);
      // The envelope's session is the sender's only if the sender is the envelope's agent.
      s = setActivity(s, e, from, from === agentId ? e.sessionId : undefined, {
        activity: "handing_off",
        heuristic: false,
        since: e.occurredAt,
        taskId,
      });
      return refreshActivity(s, e, from);
    }
    case "activity.started":
    case "activity.ended": {
      if (agentId === undefined) return s;
      const entry =
        e.type === "activity.started"
          ? {
              activity: e.payload.activity,
              ...(e.payload.sourceValue === undefined || e.payload.activity !== "unknown"
                ? {}
                : { sourceValue: e.payload.sourceValue }),
              heuristic: e.payload.heuristic ?? false,
              since: e.occurredAt,
              ...(e.taskId === undefined ? {} : { taskId: e.taskId }),
            }
          : { activity: "idle" as const, heuristic: false, since: e.occurredAt };
      s = setActivity(s, e, agentId, e.sessionId, entry);
      if (WORKING.has(entry.activity) && !stale) s = markLiveWork(s, e, agentId);
      return refreshActivity(s, e, agentId);
    }
    case "tool_call.started":
      if (agentId === undefined) return s;
      s = applyToolCallStarted(s, e, agentId, stale, closedAt);
      if (stale) return s;
      s = markLiveWork(s, e, agentId);
      return refreshActivity(leaveIdle(s, e, agentId, e.sessionId), e, agentId);
    case "tool_call.finished":
      return agentId === undefined ? s : applyToolCallFinished(s, e, agentId, stale);
    case "test.result":
      if (agentId === undefined) return s;
      return setLatestEvidence(s, agentId, {
        kind: "test_result",
        eventId: e.eventId,
        at: e.occurredAt,
        passed: e.payload.passed,
        failed: e.payload.failed,
        skipped: e.payload.skipped,
      });
    default:
      // project.*, request.*, command.*, git.*: no entity effect beyond marking the agent seen.
      return s;
  }
}

/** Session events that end a turn, so a call still running then never got its result. */
const CLOSES_UNFINISHED: ReadonlySet<string> = new Set([
  "session.turn_ended",
  "session.turn_failed",
  "session.prompt_submitted",
  "session.ended",
]);

/**
 * When a session starts again, its earlier run is over: the turn result it left, the failures it
 * counted and any call still running from it no longer describe the agent. A turn result of
 * another session stays, and so does anything newer than this start.
 */
function leaveEarlierRun(
  before: EntitiesState,
  s: EntitiesState,
  e: DomainEvent,
  agentId: string,
  sessionId: string,
  stale: boolean,
): EntitiesState {
  const session = getOwn(s.sessions, sessionId);
  const reopened =
    getOwn(before.sessions, sessionId)?.endedAt !== undefined &&
    session?.agentId === agentId &&
    session.endedAt === undefined;
  if (!reopened) return s;
  const resetsStreak = !stale && !hasOtherOpenSession(s, agentId, sessionId);
  const next = updateAgent(s, agentId, (a) => {
    const old =
      a.lastTurnSessionId === sessionId &&
      a.lastTurnAt !== undefined &&
      compareTimestamps(a.lastTurnAt, e.occurredAt) <= 0;
    const agent = old ? withoutTurn(a) : a;
    if (!resetsStreak) return agent;
    // The new run's first failure can be reported before this start.
    const failures = Object.values(s.toolCalls).filter(
      (c) =>
        c.agentId === agentId &&
        c.phase === "failed" &&
        c.finishedAt !== undefined &&
        compareTimestamps(c.finishedAt, e.occurredAt) > 0,
    ).length;
    return failures < agent.consecutiveToolFailures
      ? { ...agent, consecutiveToolFailures: failures }
      : agent;
  });
  return closeUnfinishedCalls(next, e, agentId);
}

function turnEffect<A extends Parameters<typeof clearLastTurn>[0]>(
  agent: A,
  type: DomainEvent["type"],
  at: string,
  sessionId: string,
) {
  switch (type) {
    case "session.turn_ended":
      return setLastTurn(agent, "ended", at, sessionId);
    case "session.turn_failed":
      return setLastTurn(agent, "failed", at, sessionId);
    case "session.idle_prompt":
      return setLastTurn(agent, "idle_prompt", at, sessionId);
    case "session.prompt_submitted":
      return clearLastTurn(agent, "prompt");
    default:
      return agent;
  }
}
