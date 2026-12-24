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
  sessions?: Readonly<Record<string, { agentId: string; endedAt?: string }>> | undefined;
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

/** The slice of ProjectState that says which tools are running. */
export interface WorkInput {
  sessions?: ClosureInput["sessions"];
  toolCalls?:
    | Readonly<
        Record<
          string,
          Pick<ProjectState["toolCalls"][string], "agentId" | "sessionId" | "phase" | "startedAt">
        >
      >
    | undefined;
}

/** The slice of ProjectState `presence` reads. Without `requests`, no agent reads `needs_you`. */
export interface PresenceInput extends WorkInput {
  agents: Readonly<
    Record<
      string,
      Pick<ProjectState["agents"][string], "finishedAt" | "kind" | "lastTurn" | "lastTurnAt">
    >
  >;
  activity?:
    | Readonly<
        Record<
          string,
          | Pick<ProjectState["activity"][string], "openSessionCount" | "activity" | "since">
          | undefined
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

/** Each agent with a running tool, and when its latest one started. */
function runningIndex({ toolCalls, sessions }: WorkInput): Map<string, string | undefined> {
  const running = new Map<string, string | undefined>();
  for (const call of Object.values(toolCalls ?? {})) {
    if (call.phase !== "running") continue;
    // A late start can arrive after its session ended. A helper's calls name its parent's session.
    const session = call.sessionId === undefined ? undefined : sessions?.[call.sessionId];
    if (session?.agentId === call.agentId && session.endedAt !== undefined) continue;
    const held = running.get(call.agentId);
    const later =
      call.startedAt !== undefined &&
      (held === undefined || compareTimestamps(call.startedAt, held) > 0);
    if (later || !running.has(call.agentId)) running.set(call.agentId, call.startedAt);
  }
  return running;
}

/** Whether `work` started after `at`. An unknown time never counts as later. */
const isLater = (work: string | undefined, at: string | undefined): boolean =>
  at !== undefined && work !== undefined && compareTimestamps(work, at) > 0;

/** Whether an agent's running tool started after `at`, which ends a wait recorded then. */
export function laterToolIndex(
  state: WorkInput,
): (agentId: string, at: string | undefined) => boolean {
  const running = runningIndex(state);
  return (agentId, at) => isLater(running.get(agentId), at);
}

/**
 * `presence` and `isClosed` for many agents, with one pass over the sessions, requests and tool
 * calls. In order: an open request, closed, the latest turn result, waiting or idle, observed
 * work, unknown. Work is a working activity or a running tool; nothing else implies it. A tool
 * that started after a turn result, or after the agent went idle or waiting, supersedes it. A
 * newer working activity supersedes only a failed turn.
 */
export function presenceIndex(state: PresenceInput): {
  presence(agentId: string): Presence;
  isClosed(agentId: string): boolean;
} {
  const closed = closureIndex(state);
  const asking = new Set<string>();
  for (const request of Object.values(state.requests ?? {})) {
    if (isOpenRequest(request)) asking.add(request.agentId);
  }
  const running = runningIndex(state);
  return {
    isClosed: closed,
    presence(agentId) {
      if (asking.has(agentId)) return "needs_you";
      const agent = state.agents[agentId];
      if (agent === undefined || closed(agentId)) return "closed";

      const entry = state.activity?.[agentId];
      const atWork = entry !== undefined && WORKING.has(entry.activity);
      const started = running.get(agentId);
      const supersedes = (at: string | undefined, work = started) => isLater(work, at);

      // A tool start clears a normal end but not a failure, so newer work of any kind clears that.
      const failed = agent.lastTurn === "failed";
      const recovered = failed && atWork && supersedes(agent.lastTurnAt, entry.since);
      if (agent.lastTurn !== undefined && !recovered && !supersedes(agent.lastTurnAt)) {
        if (failed) return "failed";
        // A teammate's ended turn means idle, waiting on its lead (M2.13).
        return agent.lastTurn === "ended" && agent.kind === "teammate" ? "idle" : "waiting";
      }
      if (
        (entry?.activity === "idle" || entry?.activity === "waiting") &&
        !supersedes(entry.since)
      ) {
        return entry.activity;
      }
      return running.has(agentId) || atWork ? "working" : "unknown";
    },
  };
}

export const presence = (state: PresenceInput, agentId: string): Presence =>
  presenceIndex(state).presence(agentId);
