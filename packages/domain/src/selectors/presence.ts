import type { Activity } from "@taskville/protocol";
import type { PendingRequest } from "../reducer/attention/types.ts";
import { compareTimestamps } from "../reducer/entities/time.ts";
import type { ProjectState } from "../reducer/index.ts";

// What one agent is doing, and whether it is still here (M11.06). The CLI status, the city and
// the header read this, so they agree. Derived on read, never stored.

export type Presence =
  | "working"
  | "needs_you"
  | "waiting"
  | "idle"
  | "failed"
  | "unknown"
  | "closed";

/** The slice of ProjectState that says whether an agent has left. */
export interface ClosureInput {
  agents: Readonly<Record<string, { finishedAt?: string }>>;
  sessions?:
    | Readonly<Record<string, { agentId: string; startedAt?: string; endedAt?: string }>>
    | undefined;
  activity?: Readonly<Record<string, { openSessionCount: number } | undefined>> | undefined;
}

const WORKING: ReadonlySet<Activity> = new Set<Activity>([
  "implementing",
  "testing",
  "reviewing",
  "researching",
  "documenting",
  "dispatching",
  "handing_off",
]);

/** The slice of ProjectState `presence` reads. Without `requests`, no agent reads `needs_you`. */
export interface PresenceInput {
  agents: Readonly<
    Record<
      string,
      Pick<ProjectState["agents"][string], "finishedAt" | "kind" | "lastTurn" | "lastTurnAt">
    >
  >;
  sessions?: ClosureInput["sessions"];
  activity?:
    | Readonly<
        Record<
          string,
          | Pick<ProjectState["activity"][string], "openSessionCount" | "activity" | "since">
          | undefined
        >
      >
    | undefined;
  toolCalls?:
    | Readonly<
        Record<
          string,
          Pick<ProjectState["toolCalls"][string], "agentId" | "sessionId" | "phase" | "startedAt">
        >
      >
    | undefined;
  requests?: ProjectState["requests"];
}

// A late request is stored as expired; the `late` check also guards hand-built state.
export const isOpenRequest = (request: PendingRequest): boolean =>
  request.state === "open" && !request.late;

/**
 * `isClosed` for many agents, with one pass over the sessions. An agent has left when it
 * finished, or it owns sessions and all of them have ended. A helper owns none, so its parent's
 * session ending does not close it. An agent no longer in the state is closed too. A closed agent
 * has no body and is in no count, though a request it left open still needs an answer.
 */
export function closureIndex(state: ClosureInput): (agentId: string) => boolean {
  const owners = new Set<string>();
  for (const session of Object.values(state.sessions ?? {})) owners.add(session.agentId);
  return (agentId) => {
    if (!Object.hasOwn(state.agents, agentId)) return true;
    if (state.agents[agentId]?.finishedAt !== undefined) return true;
    if ((state.activity?.[agentId]?.openSessionCount ?? 0) > 0) return false;
    return owners.has(agentId);
  };
}

export const isClosed = (state: ClosureInput, agentId: string): boolean =>
  closureIndex(state)(agentId);

/**
 * Whether something at `at` belongs to an earlier run of the agent, before every session it has
 * open started. A session that starts again does not take up its old turn result or running call.
 * Never true for a helper, which owns no session, or when a start was not reported.
 */
export function earlierRunIndex(
  state: ClosureInput,
): (agentId: string, at: string | undefined) => boolean {
  const starts = new Map<string, string | undefined>();
  for (const { agentId, startedAt, endedAt } of Object.values(state.sessions ?? {})) {
    if (endedAt !== undefined) continue;
    const held = starts.get(agentId);
    const earliest =
      !starts.has(agentId) ||
      startedAt === undefined ||
      (held !== undefined && compareTimestamps(startedAt, held) < 0);
    if (earliest) starts.set(agentId, startedAt);
  }
  return (agentId, at) => {
    const start = starts.get(agentId);
    return at !== undefined && start !== undefined && compareTimestamps(at, start) < 0;
  };
}

/**
 * `presence` and `isClosed` for many agents, with one pass over the sessions, requests and tool
 * calls. In order: an open request, closed, the latest turn result, waiting or idle, observed
 * work, unknown. Work is a working activity or a running tool; nothing else implies it. A tool
 * that started after a turn result, or after the agent went idle or waiting, supersedes it.
 */
export function presenceIndex(state: PresenceInput): {
  presence(agentId: string): Presence;
  isClosed(agentId: string): boolean;
} {
  const closed = closureIndex(state);
  const earlierRun = earlierRunIndex(state);
  const asking = new Set<string>();
  for (const request of Object.values(state.requests ?? {})) {
    if (isOpenRequest(request)) asking.add(request.agentId);
  }
  // A call made in a session the agent owns belongs to that session's current run.
  const leftOver = (call: { agentId: string; sessionId?: string; startedAt?: string }) => {
    const session = call.sessionId === undefined ? undefined : state.sessions?.[call.sessionId];
    if (session?.agentId !== call.agentId) return earlierRun(call.agentId, call.startedAt);
    if (session.endedAt !== undefined) return true;
    return (
      call.startedAt !== undefined &&
      session.startedAt !== undefined &&
      compareTimestamps(call.startedAt, session.startedAt) < 0
    );
  };
  // Each agent with a running tool, and when its latest one started.
  const running = new Map<string, string | undefined>();
  for (const call of Object.values(state.toolCalls ?? {})) {
    if (call.phase !== "running" || leftOver(call)) continue;
    const held = running.get(call.agentId);
    const later =
      call.startedAt !== undefined &&
      (held === undefined || compareTimestamps(call.startedAt, held) > 0);
    if (later || !running.has(call.agentId)) running.set(call.agentId, call.startedAt);
  }

  return {
    isClosed: closed,
    presence(agentId) {
      if (asking.has(agentId)) return "needs_you";
      const agent = state.agents[agentId];
      if (agent === undefined || closed(agentId)) return "closed";

      const started = running.get(agentId);
      const supersedes = (at: string | undefined) =>
        at !== undefined && started !== undefined && compareTimestamps(started, at) > 0;

      if (
        agent.lastTurn !== undefined &&
        !earlierRun(agentId, agent.lastTurnAt) &&
        !supersedes(agent.lastTurnAt)
      ) {
        if (agent.lastTurn === "failed") return "failed";
        // A teammate's ended turn means idle, waiting on its lead (M2.13).
        return agent.lastTurn === "ended" && agent.kind === "teammate" ? "idle" : "waiting";
      }
      const entry = state.activity?.[agentId];
      if (
        (entry?.activity === "idle" || entry?.activity === "waiting") &&
        !supersedes(entry.since)
      ) {
        return entry.activity;
      }
      return running.has(agentId) || (entry !== undefined && WORKING.has(entry.activity))
        ? "working"
        : "unknown";
    },
  };
}

export const presence = (state: PresenceInput, agentId: string): Presence =>
  presenceIndex(state).presence(agentId);
