import type {
  CommandStatus,
  CommandType,
  RequestKind,
  RequestState,
  StoredReason,
} from "@taskville/protocol";

/**
 * A request for the user's attention (permission, elicitation, or input), projected from
 * `request.*` events (data-model.md "Requests and commands").
 */
export interface PendingRequest {
  id: string;
  agentId: string;
  sessionId?: string;
  kind: RequestKind;
  toolName?: string;
  inputPreview?: string;
  reason?: StoredReason;
  /**
   * True when the source guessed which agent the request belongs to (decision #120), for
   * example a split-pane teammate's prompt shown on its lead. Absent otherwise.
   */
  heuristic?: true;
  /** True only for a request held by the permission bridge (`taskville:bridge`). */
  answerable: boolean;
  /** A live named permission reported by the engine's unheld bridge source. */
  unheldBridge?: true;
  openedAt: string;
  /** When the engine gave up, or lost, the hold of a request that waits on (M11.58). */
  holdEndedAt?: string;
  /**
   * When the engine was first started over this request: nothing says whether it still waits, so
   * the agent possibly needs you until it shows that it went on.
   */
  restartedAt?: string;
  /** Exact occurrence time of an explicit live resolution recorded by the engine. */
  resolvedAt?: string;
  /** End of an unheld wait inferred from completion or recorded by expiry. */
  unheldEndedAt?: string;
  /** Expiry time of a held Claude bridge wait, used only to check for ambiguity. */
  heldExpiredAt?: string;
  /** First known mapped notice prompt, used to reject conflicts while open. */
  noticePromptId?: string;
  /** Known named Claude telemetry prompt, or null when grouped observations disagree. */
  namedTelemetryPromptId?: string | null;
  /** A mapped notice was attached to a bridge, even if the notice had no prompt ID. */
  hasMergedNotice?: true;
  /** A known hold and the competing unheld waits that need an exact outcome. */
  deferredNoticeMatch?: { heldId: string; unheldIds: string[]; receivedAt: string };
  /** Lead notices can become independent when a teammate's earlier wait arrives later. */
  leadNotices?: { openedAtWithoutNotices: string; requests: PendingRequest[] };
  /** Original source evidence for a named bridge request or mapped Claude notice. */
  permissionCorrelation?: {
    source: "notice" | "bridge";
    projectId: string;
    /** Prompt or turn ID reported by the bridge itself. Required for a resolved notice match. */
    promptId?: string;
    /** The source event's time, before combining it with another request's wait. */
    openedAt: string;
    /** Sequence of the bridge opening or the latest notice in a folded group. */
    ingestSequence?: number;
    /** Occurrence times of other mapped notices folded under the same known prompt. */
    foldedNoticeTimes?: string[];
  };
  expiresAt?: string;
  state: RequestState;
  /** Opened by a late (spooled) event: recorded as `expired`, never `needs_you`. */
  late: boolean;
  /**
   * IDs of the requests merged into this record by "one prompt, one red state", in event order.
   * `request.resolved` and `request.expired` can close this record through a telemetry alias.
   */
  mergedRequestIds: string[];
  /** Bridge aliases describe separate tool calls and cannot resolve the canonical request. */
  mergedBridgeRequestIds?: string[];
  /** A bridge alias's known prompt, used only to veto conflicting open merges. */
  mergedBridgePromptId?: string;
}

/** The recorded scope and wait of an unheld bridge alias. */
export interface BridgeAlias {
  projectId: string;
  agentId: string;
  sessionId: string;
  openedAt: string;
  /** Opening order disambiguates pending waits across clock rollback. */
  ingestSequence?: number;
  promptId?: string;
  closedAt?: string;
  /** The displayed request was retired while this alias was still waiting. */
  retired?: true;
}

/** A retired alias interval used only to keep a delayed notice ambiguous. */
export type ClosedBridgeAlias = Omit<BridgeAlias, "closedAt" | "retired" | "ingestSequence"> & {
  closedAt: string;
};

/** A command relayed to a source, projected from `command.*` events. */
export interface Command {
  id: string;
  type: CommandType;
  requestId: string;
  payload: Record<string, unknown>;
  status: CommandStatus;
  idempotencyKey: string;
  updatedAt: string;
  /** The engine's reason, set only by `command.failed`. */
  reason?: StoredReason;
}

/** The state slice owned by the requests sub-reducer. */
export interface RequestsState {
  requests: Record<string, PendingRequest>;
  commands: Record<string, Command>;
  /** Alias lifetimes are independent of the displayed request's outcome. */
  bridgeAliases?: Readonly<Record<string, BridgeAlias>>;
  /** Bounded history independent of the IDs used for waiting aliases. */
  closedBridgeAliases?: readonly ClosedBridgeAlias[];
}
