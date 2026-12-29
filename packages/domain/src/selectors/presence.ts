import type { AgentKind } from "@taskville/protocol";
import type { PendingRequest } from "../reducer/attention/types.ts";
import { WORKING } from "../reducer/entities/sessions.ts";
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
    | Readonly<
        Record<
          string,
          {
            agentId: string;
            endedAt?: string;
            lastTurnEventAt?: string;
            livePromptAt?: string;
          }
        >
      >
    | undefined;
  activity?: Readonly<Record<string, { openSessionCount: number } | undefined>> | undefined;
}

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
      Pick<
        ProjectState["agents"][string],
        "finishedAt" | "lastTurn" | "lastTurnAt" | "lastTurnSessionId"
      > & { kind?: AgentKind }
    >
  >;
  activity?:
    | Readonly<
        Record<
          string,
          | Pick<
              ProjectState["activity"][string],
              "openSessionCount" | "activity" | "since" | "sessionId"
            >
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

interface Running {
  /** When the agent's latest running tool started. */
  startedAt: string | undefined;
  /** The agent's own sessions with a running tool. */
  sessions: Set<string>;
}

/** Each agent with a running tool. */
function runningIndex({ toolCalls, sessions }: WorkInput): Map<string, Running> {
  const running = new Map<string, Running>();
  for (const call of Object.values(toolCalls ?? {})) {
    if (call.phase !== "running") continue;
    // A late start can arrive after its session ended. A helper's calls name its parent's session.
    const session = call.sessionId === undefined ? undefined : sessions?.[call.sessionId];
    if (session?.agentId === call.agentId && session.endedAt !== undefined) continue;
    const held = running.get(call.agentId) ?? { startedAt: undefined, sessions: new Set() };
    if (held.startedAt === undefined || isLater(call.startedAt, held.startedAt)) {
      held.startedAt = call.startedAt;
    }
    if (session?.agentId === call.agentId && call.sessionId !== undefined) {
      held.sessions.add(call.sessionId);
    }
    running.set(call.agentId, held);
  }
  return running;
}

/**
 * Each agent in a turn that a prompt began and nothing has ended (M11.59). Only a prompt reported
 * live counts: an imported conversation is nobody at work.
 */
function promptedIndex({ sessions }: ClosureInput): Set<string> {
  const prompted = new Set<string>();
  for (const session of Object.values(sessions ?? {})) {
    const { livePromptAt, lastTurnEventAt } = session;
    if (session.endedAt !== undefined || livePromptAt === undefined) continue;
    if (isLater(lastTurnEventAt, livePromptAt)) continue;
    prompted.add(session.agentId);
  }
  return prompted;
}

/** Whether `work` started after `at`. An unknown time never counts as later. */
const isLater = (work: string | undefined, at: string | undefined): boolean =>
  at !== undefined && work !== undefined && compareTimestamps(work, at) > 0;

/**
 * Whether a running tool ends a wait recorded at `at` in session `from`: one that started later,
 * or one in another session of the agent, which that wait says nothing about.
 */
const endsWait = (
  running: Running | undefined,
  at: string | undefined,
  from: string | undefined,
): boolean =>
  running !== undefined &&
  (isLater(running.startedAt, at) ||
    (from !== undefined && [...running.sessions].some((id) => id !== from)));

/** `endsWait` for many agents, with one pass over the tool calls. */
export function endsWaitIndex(
  state: WorkInput,
): (agentId: string, at: string | undefined, from: string | undefined) => boolean {
  const running = runningIndex(state);
  return (agentId, at, from) => endsWait(running.get(agentId), at, from);
}

/**
 * `presence` and `isClosed` for many agents, with one pass over the sessions, requests and tool
 * calls. In order: an open request, closed, the latest turn result, waiting or idle, observed
 * work, unknown. Work is a working activity, a running tool or a turn a prompt began that nothing
 * has ended; nothing else implies it. A tool
 * that started after a turn result, or after the agent went idle or waiting, supersedes it. A
 * newer working activity supersedes only a failed turn. A wait in one session does not hide a tool
 * running in another.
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
  const prompted = promptedIndex(state);
  return {
    isClosed: closed,
    presence(agentId) {
      if (asking.has(agentId)) return "needs_you";
      const agent = state.agents[agentId];
      if (agent === undefined || closed(agentId)) return "closed";

      const entry = state.activity?.[agentId];
      const atWork = entry !== undefined && WORKING.has(entry.activity);
      const tools = running.get(agentId);

      // A tool start clears a normal end but not a failure, so newer work of any kind clears that.
      const failed = agent.lastTurn === "failed";
      const superseded = failed
        ? isLater(tools?.startedAt, agent.lastTurnAt) ||
          (atWork && isLater(entry.since, agent.lastTurnAt))
        : endsWait(tools, agent.lastTurnAt, agent.lastTurnSessionId);
      if (agent.lastTurn !== undefined && !superseded) {
        if (failed) return "failed";
        // A teammate's ended turn means idle, waiting on its lead (M2.13).
        return agent.lastTurn === "ended" && agent.kind === "teammate" ? "idle" : "waiting";
      }
      if (
        (entry?.activity === "idle" || entry?.activity === "waiting") &&
        !endsWait(tools, entry.since, entry.sessionId)
      ) {
        return entry.activity;
      }
      return tools !== undefined || atWork || prompted.has(agentId) ? "working" : "unknown";
    },
  };
}

export const presence = (state: PresenceInput, agentId: string): Presence =>
  presenceIndex(state).presence(agentId);
