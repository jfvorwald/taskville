import type {
  Activity,
  AgentKind,
  Connection,
  LastTurn,
  Provenance,
  StoredEnvelope,
  TaskStatus,
  ToolCallPhase,
} from "@taskville/protocol";
import type { IdMap } from "./maps.ts";

// Entity state (data-model.md "Domain state"). Every value is JSON: no Map, no Date, no
// undefined-valued properties, so canonicalJson hashes it and the engine stores it as is.
// Timestamps are the source's `occurredAt` text; the reducer never reads a clock.

/** The events the reducer applies: stored envelopes, after masking and truncation. */
export type DomainEvent = StoredEnvelope;

export interface Agent {
  readonly id: string;
  /** Source of the first registration; for an unregistered agent, of the first event seen. */
  readonly sourceId: string;
  /** With `sourceId`, the agent's identity. Absent until `agent.registered`. Never changes. */
  readonly sourceAgentId?: string;
  readonly displayName?: string;
  readonly role?: string;
  /** `unknown` until registered, or when the source sent a kind Taskville does not know. */
  readonly kind: AgentKind;
  /** The source's own kind value, kept when `kind` is `unknown`. */
  readonly sourceValue?: string;
  /** Only for `subagent` (or `unknown`): set by a registration, never guessed. */
  readonly parentAgentId?: string;
  /** Only for `lead` and `teammate` (or `unknown`). */
  readonly teamId?: string;
  readonly registered: boolean;
  /**
   * A name and kind guessed by a heuristic registration (decision #120), kept as a suggestion
   * (constitution IV). Never merged into the recorded fields above, never a link; the next
   * recorded registration clears it.
   */
  readonly heuristic?: { readonly displayName: string; readonly kind: AgentKind };
  /** Ingest sequence of the first registration; orders team members. */
  readonly registeredSeq?: number;
  readonly connection: Connection;
  /** Earliest and latest `occurredAt` of any event naming this agent, by instant. */
  readonly firstSeenAt: string;
  readonly lastSeenAt: string;
  readonly finishedAt?: string;
  /** The `agent.finished` summary, capped at REASON_MAX_CHARS. Absent when missing or empty. */
  readonly resultSummary?: string;
  /** Tool calls whose start was seen. A finish whose start never arrives is not counted. */
  readonly toolCallCount: number;
  readonly consecutiveToolFailures: number;
  /** The agent's latest turn event, until a prompt or tool call clears it. */
  readonly lastTurn?: LastTurn;
  readonly lastTurnAt?: string;
  /** The session that reported `lastTurn`. */
  readonly lastTurnSessionId?: string;
}

export interface Team {
  readonly id: string;
  readonly leadAgentId: string;
  readonly name?: string;
  /** Agents whose `teamId` is this team, ordered by first registration. */
  readonly memberAgentIds: readonly string[];
  readonly startedAt: string;
  readonly endedAt?: string;
}

export interface ActivityEntry {
  readonly activity: Activity;
  readonly sourceValue?: string;
  readonly heuristic: boolean;
  readonly since: string;
  readonly taskId?: string;
}

export interface Session {
  readonly id: string;
  /** The agent that first reported this session. Other agents never change it. */
  readonly agentId: string;
  readonly sourceId: string;
  readonly provenance: Provenance;
  readonly firstSeenAt: string;
  /** Set by `session.started`; absent for a session first heard of from another event. */
  readonly startedAt?: string;
  /** Ingest sequence at which the session was opened; breaks start-time ties for primary. */
  readonly startSeq: number;
  readonly endedAt?: string;
  /** When it last started again after an end. Anything older belongs to an earlier run. */
  readonly reopenedAt?: string;
  /** The latest start reported while it was already open, as a quick resume can be. */
  readonly lastStartAt?: string;
  /** The owner's latest turn event or end. Work from before it is not current. */
  readonly lastTurnEventAt?: string;
  /**
   * When Claude Code or Codex last reported live that the owner started work here: a tool, or an
   * activity that is work. Absent after a turn event or a new start, until work starts again.
   */
  readonly lastLiveWorkAt?: string;
  /**
   * The latest prompt Claude Code or Codex reported live (M11.59). Its turn is open while no later
   * `lastTurnEventAt` follows it. It is no evidence for the silence warning.
   */
  readonly livePromptAt?: string;
  readonly workingDirectory?: string;
  /**
   * The name the user gave the session, at most one masked line (M11.10). Local context: the
   * engine leaves it out for every reader that is not a paired session.
   */
  readonly title?: string;
  /** When the latest start that decided `title` happened, with a title or without. */
  readonly titleAt?: string;
  /**
   * The masked first line of the latest prompt, if the user opted in (M11.10). Local context,
   * left out as `title` is. It is the user's words, never a task assignment or a command.
   */
  readonly promptLine?: string;
  /**
   * When the latest prompt was submitted, with a line or without, or the later end of an earlier
   * run that was reported after a resume. An older prompt changes nothing.
   */
  readonly promptAt?: string;
  readonly activity: ActivityEntry;
}

/**
 * A ToolCall's phase. `unfinished` is domain only (never an input value): no result was recorded
 * before a later boundary closed the call (data-model.md "Unfinished tool calls", M2.13).
 */
export type ToolCallState = ToolCallPhase | "unfinished";

export interface ToolCall {
  readonly id: string;
  readonly agentId: string;
  readonly sessionId?: string;
  /** Absent only for a finish whose start was never seen. */
  readonly toolName?: string;
  readonly phase: ToolCallState;
  readonly filePaths: readonly string[];
  readonly summary?: string;
  /** The source's guess from a shell call's command. Absent when it recorded none. */
  readonly testRun?: boolean;
  readonly evidenceIds: readonly string[];
  /** Absent only for a finish whose start was never seen. */
  readonly startedAt?: string;
  readonly finishedAt?: string;
  readonly durationMs?: number;
  /** Ingest sequence at which the call was first seen (start or finish); orders eviction. */
  readonly startSeq: number;
}

export interface TransitionWarning {
  readonly from: TaskStatus;
  readonly to: TaskStatus;
  readonly at: string;
}

export interface Task {
  readonly id: string;
  /** Absent until `task.created` arrives, if another task event came first. */
  readonly title?: string;
  readonly status: TaskStatus;
  /** Actor of the latest completed status event, if recorded. Never an assignment. */
  readonly completedByAgentId?: string;
  /** The source's own status value, kept when `status` is `unknown`. */
  readonly sourceValue?: string;
  /** Ordered by assignment time. */
  readonly assignedAgentIds: readonly string[];
  readonly relatedTaskIds: readonly string[];
  readonly createdAt?: string;
  readonly updatedAt: string;
  /** The latest transition outside the state graph, if any. Applied, but flagged. */
  readonly transitionWarning?: TransitionWarning;
}

export interface TestResultEvidence {
  readonly kind: "test_result";
  readonly eventId: string;
  readonly at: string;
  readonly passed: number;
  readonly failed: number;
  readonly skipped: number;
}

/**
 * An agent's primary activity: that of its most recently started open session, or, when it has
 * no open session, of the agent itself (`sessionId` absent).
 */
export interface AgentActivity extends ActivityEntry {
  readonly agentId: string;
  readonly sessionId?: string;
  readonly latestEvidence?: TestResultEvidence;
  readonly openSessionCount: number;
}

export interface EntitiesState {
  readonly agents: IdMap<Agent>;
  readonly teams: IdMap<Team>;
  readonly sessions: IdMap<Session>;
  /** Bounded (SC-006): open calls, at most MAX_OPEN_TOOL_CALLS_PER_AGENT per agent, plus each
   * agent's latest finished call. Older calls stay in the event log. */
  readonly toolCalls: IdMap<ToolCall>;
  readonly tasks: IdMap<Task>;
  readonly activity: IdMap<AgentActivity>;
}
