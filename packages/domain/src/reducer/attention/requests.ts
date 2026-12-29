import {
  type CommandStatus,
  RESERVED_SOURCE_PREFIX,
  type RequestState,
  type StoredEnvelope,
  type StoredEnvelopeOf,
} from "@taskville/protocol";
import { appendUnique, getOwn, put, removeKeys } from "../entities/maps.ts";
import { compareTimestamps, earlierTimestamp, laterTimestamp } from "../entities/time.ts";
import { BRIDGE_SOURCE_ID, isEngineSource } from "./sources.ts";
import type {
  BridgeAlias,
  ClosedBridgeAlias,
  Command,
  PendingRequest,
  RequestsState,
} from "./types.ts";

const UNHELD_BRIDGE_SOURCE_ID = `${RESERVED_SOURCE_PREFIX}bridge-unheld`;

export function initialRequestsState(): RequestsState {
  return { requests: {}, commands: {} };
}

/**
 * Applies one stored envelope to the requests slice. Returns the same object when the event has
 * no effect on requests or commands, and never mutates its inputs.
 */
export function reduceRequests(before: RequestsState, event: StoredEnvelope): RequestsState {
  const state = WENT_ON.has(event.type) ? closeRestarted(before, event) : before;
  switch (event.type) {
    case "request.opened":
      return opened(state, event);
    case "request.resolved":
    case "request.expired":
      return isEngineSource(event.sourceId) ? close(state, event) : state;
    case "tool_call.finished":
    case "session.turn_ended":
    case "session.turn_failed":
    case "session.prompt_submitted":
    case "session.ended":
      return event.sessionId === undefined ? state : closeSession(state, event);
    case "command.requested":
      return isEngineSource(event.sourceId) ? commandRequested(state, event) : state;
    case "command.delivered":
    case "command.succeeded":
    case "command.expired":
    case "command.unsupported":
    case "command.failed":
      return isEngineSource(event.sourceId) ? commandMoved(state, event) : state;
    default:
      return state;
  }
}

// --- requests ---------------------------------------------------------------------------------

function opened(state: RequestsState, event: StoredEnvelopeOf<"request.opened">): RequestsState {
  const { payload, agentId, sessionId } = event;
  // The protocol requires agentId on request.opened; the check only narrows the type.
  if (agentId === undefined) return state;
  if (
    findRequest(state.requests, payload.requestId) !== undefined ||
    getOwn(state.bridgeAliases ?? {}, payload.requestId) !== undefined
  )
    return state;

  const late = event.late;
  const correlation = permissionCorrelation(event);
  const unheldBridge =
    event.sourceId === UNHELD_BRIDGE_SOURCE_ID &&
    event.provenance === "live" &&
    !late &&
    payload.kind === "permission" &&
    payload.toolName !== undefined &&
    payload.heuristic !== true &&
    sessionId !== undefined;
  const request: PendingRequest = {
    id: payload.requestId,
    agentId,
    ...(sessionId === undefined ? {} : { sessionId }),
    kind: payload.kind,
    ...(payload.toolName === undefined ? {} : { toolName: payload.toolName }),
    ...(payload.inputPreview === undefined ? {} : { inputPreview: payload.inputPreview }),
    ...(payload.reason === undefined ? {} : { reason: payload.reason }),
    ...(payload.heuristic === true ? { heuristic: true as const } : {}),
    answerable: !late && event.sourceId === BRIDGE_SOURCE_ID,
    ...(unheldBridge ? { unheldBridge: true } : {}),
    openedAt: event.occurredAt,
    ...(correlation === undefined ? {} : { permissionCorrelation: correlation }),
    ...(correlation?.source === "notice" && event.correlationId !== undefined
      ? { noticePromptId: event.correlationId }
      : {}),
    ...(correlation === undefined &&
    !late &&
    event.provenance === "live" &&
    payload.kind === "permission" &&
    payload.toolName !== undefined &&
    payload.heuristic !== true &&
    sessionId !== undefined &&
    isClaudeSessionAgent(agentId, sessionId) &&
    event.correlationId !== undefined
      ? { namedTelemetryPromptId: event.correlationId }
      : {}),
    ...(payload.expiresAt === undefined ? {} : { expiresAt: payload.expiresAt }),
    state: late ? "expired" : "open",
    late,
    mergedRequestIds: [],
  };

  if (correlation?.source === "bridge" && isClaudeChildAgent(agentId, sessionId)) {
    state = splitLeadNotices(state, request);
  }
  const permissionTarget =
    correlation === undefined ? undefined : noticeMergeTarget(state, request);
  const target = permissionTarget ?? (late ? undefined : mergeTarget(state.requests, request));
  const deferredNoticeMatch =
    permissionTarget === undefined ? deferNoticeMatch(state, request, event.receivedAt) : undefined;
  const observation =
    deferredNoticeMatch === undefined ? request : { ...request, deferredNoticeMatch };
  if (target === undefined) {
    return { ...state, requests: put(state.requests, request.id, observation) };
  }

  return mergeOpenedRequest(state, observation, target, permissionTarget !== undefined);
}

function mergeOpenedRequest(
  state: RequestsState,
  request: PendingRequest,
  target: PendingRequest,
  mergeNotice: boolean,
): RequestsState {
  const correlation = request.permissionCorrelation;
  // A bridge arriving after both observations can absorb the notice and the named record.
  const namedObservation =
    mergeNotice && correlation?.source === "bridge"
      ? mergeTarget(state.requests, request, target)
      : undefined;

  // Keep a held request canonical. An unheld bridge can replace ordinary telemetry, while the
  // legacy worker merge keeps its heuristic label.
  const unheldOverTelemetry =
    request.unheldBridge === true && !isBridgeRequest(target) && target.heuristic !== true;
  const workerOverGeneric = request.heuristic === true && target.heuristic !== true;
  const promote =
    (mergeNotice && correlation?.source === "bridge") ||
    unheldOverTelemetry ||
    (!wasHeld(target) && (request.answerable || workerOverGeneric));
  const canonical = promote ? request : target;
  const alias = promote ? target : request;
  const aliasCorrelation = alias.permissionCorrelation;
  const useEarliestWait =
    mergeNotice ||
    (canonical.unheldBridge && alias.heuristic !== true) ||
    (canonical.permissionCorrelation?.source === "bridge" &&
      canonical.agentId.startsWith("claude-code:") &&
      !isBridgeRequest(alias) &&
      alias.heuristic !== true);
  let openedAt = useEarliestWait
    ? earlierTimestamp(target.openedAt, request.openedAt)
    : target.openedAt;
  if (mergeNotice) {
    openedAt = earliestNoticeTime(alias, openedAt);
  }
  if (namedObservation !== undefined)
    openedAt = earlierTimestamp(openedAt, namedObservation.openedAt);

  // A folded group can match a bridge only if every member is a mapped notice with the same
  // known prompt. Losing correlation here makes the group ineligible after subsequent folds too.
  const {
    permissionCorrelation: canonicalCorrelation,
    deferredNoticeMatch: canonicalDeferred,
    ...base
  } = canonical;
  let mergedCorrelation =
    canonicalCorrelation?.source === "bridge" ? canonicalCorrelation : undefined;
  let deferredNoticeMatch: PendingRequest["deferredNoticeMatch"];
  if (
    canonicalCorrelation?.source === "notice" &&
    aliasCorrelation?.source === "notice" &&
    canonicalCorrelation.projectId === aliasCorrelation.projectId &&
    canonical.noticePromptId !== undefined &&
    canonical.noticePromptId === alias.noticePromptId
  ) {
    const sequence = aliasCorrelation.ingestSequence;
    mergedCorrelation = {
      ...canonicalCorrelation,
      ...(sequence === undefined
        ? {}
        : { ingestSequence: Math.max(canonicalCorrelation.ingestSequence ?? sequence, sequence) }),
      foldedNoticeTimes: appendUnique(canonicalCorrelation.foldedNoticeTimes ?? [], [
        aliasCorrelation.openedAt,
        ...(aliasCorrelation.foldedNoticeTimes ?? []),
      ]),
    };
    const aliasDeferred = alias.deferredNoticeMatch;
    if (canonicalDeferred !== undefined && canonicalDeferred.heldId === aliasDeferred?.heldId) {
      deferredNoticeMatch = {
        heldId: canonicalDeferred.heldId,
        unheldIds: appendUnique(canonicalDeferred.unheldIds, aliasDeferred.unheldIds),
        receivedAt: laterTimestamp(canonicalDeferred.receivedAt, aliasDeferred.receivedAt),
      };
    }
  }
  const noticePromptId = canonical.noticePromptId ?? alias.noticePromptId;
  const namedTelemetryPromptId = combineNamedTelemetryPrompts(
    canonical.namedTelemetryPromptId,
    (namedObservation ?? alias).namedTelemetryPromptId,
  );
  const hasMergedNotice = mergeNotice || canonical.hasMergedNotice || alias.hasMergedNotice;
  const mergedBridgePromptId =
    canonical.mergedBridgePromptId ?? aliasCorrelation?.promptId ?? alias.mergedBridgePromptId;
  const bridgeAliasIds = isBridgeRequest(alias)
    ? [...(target.mergedBridgeRequestIds ?? []), alias.id]
    : target.mergedBridgeRequestIds;
  let leadNotices = canonical.leadNotices;
  if (mergeNotice && isClaudeLead(canonical)) {
    const bridgeOpenedAt = leadNotices?.openedAtWithoutNotices ?? canonical.openedAt;
    leadNotices = {
      openedAtWithoutNotices:
        namedObservation === undefined
          ? bridgeOpenedAt
          : earlierTimestamp(bridgeOpenedAt, namedObservation.openedAt),
      requests: [...(leadNotices?.requests ?? []), overWith(alias, canonical)],
    };
  } else if (leadNotices !== undefined && useEarliestWait) {
    leadNotices = {
      ...leadNotices,
      openedAtWithoutNotices: earlierTimestamp(leadNotices.openedAtWithoutNotices, alias.openedAt),
    };
  }
  const merged: PendingRequest = {
    ...base,
    ...(mergedCorrelation === undefined ? {} : { permissionCorrelation: mergedCorrelation }),
    ...(deferredNoticeMatch === undefined ? {} : { deferredNoticeMatch }),
    ...(noticePromptId === undefined ? {} : { noticePromptId }),
    ...(namedTelemetryPromptId === undefined ? {} : { namedTelemetryPromptId }),
    ...(hasMergedNotice ? { hasMergedNotice: true } : {}),
    ...(leadNotices === undefined ? {} : { leadNotices }),
    ...(mergedBridgePromptId === undefined ? {} : { mergedBridgePromptId }),
    openedAt,
    mergedRequestIds: [
      ...target.mergedRequestIds,
      ...(promote ? [] : alias.mergedRequestIds),
      alias.id,
      ...(namedObservation === undefined
        ? []
        : [...namedObservation.mergedRequestIds, namedObservation.id]),
    ],
    ...(bridgeAliasIds === undefined ? {} : { mergedBridgeRequestIds: bridgeAliasIds }),
  };
  const requests = { ...state.requests, [merged.id]: merged };
  if (promote) delete requests[target.id];
  if (namedObservation !== undefined) delete requests[namedObservation.id];
  if (
    alias.unheldBridge &&
    aliasCorrelation?.source === "bridge" &&
    alias.sessionId !== undefined
  ) {
    const { projectId, openedAt, ingestSequence, promptId } = aliasCorrelation;
    const bridgeAliases = put(state.bridgeAliases ?? {}, alias.id, {
      projectId,
      agentId: alias.agentId,
      sessionId: alias.sessionId,
      openedAt,
      ...(ingestSequence === undefined ? {} : { ingestSequence }),
      ...(promptId === undefined ? {} : { promptId }),
    });
    return { ...state, requests, bridgeAliases };
  }
  return { ...state, requests };
}

/**
 * A notice that joins a kept wait which is over is over with it (M11.58), so that taking the two
 * apart later cannot bring back a wait of the lead's.
 */
function overWith(notice: PendingRequest, wait: PendingRequest): PendingRequest {
  const { state, restartedAt, resolvedAt, unheldEndedAt } = wait;
  if (restartedAt === undefined || state === "open") return notice;
  return {
    ...notice,
    state,
    restartedAt,
    ...(resolvedAt === undefined ? {} : { resolvedAt }),
    ...(unheldEndedAt === undefined ? {} : { unheldEndedAt }),
  };
}

function permissionCorrelation(
  event: StoredEnvelopeOf<"request.opened">,
): PendingRequest["permissionCorrelation"] {
  const { agentId, sessionId, payload, sourceId, sourceEventId } = event;
  if (
    event.late ||
    event.provenance !== "live" ||
    payload.kind !== "permission" ||
    payload.heuristic === true ||
    sessionId === undefined
  )
    return undefined;

  const claudeAgent = agentId !== undefined && isClaudeSessionAgent(agentId, sessionId);
  const evidence = {
    projectId: event.projectId,
    openedAt: event.occurredAt,
    ingestSequence: event.ingestSequence,
  };
  if (
    (sourceId === BRIDGE_SOURCE_ID || sourceId === UNHELD_BRIDGE_SOURCE_ID) &&
    payload.toolName !== undefined &&
    (claudeAgent || agentId === `codex:${sessionId}` || agentId?.startsWith(`codex:${sessionId}:`))
  ) {
    return {
      ...evidence,
      source: "bridge",
      ...(event.correlationId === undefined ? {} : { promptId: event.correlationId }),
    };
  }

  // The core Claude mapper emits this ID pair for permission_prompt. The crew mapper
  // uses a :worker request ID and marks its attribution heuristic.
  const { requestId } = payload;
  const prefix = "claude-code:request:";
  if (
    claudeAgent &&
    sourceId === "claude-code" &&
    payload.toolName === undefined &&
    payload.inputPreview === undefined &&
    payload.expiresAt === undefined &&
    requestId.startsWith(prefix) &&
    requestId.length > prefix.length &&
    `${requestId.slice(prefix.length)}:request.opened` === sourceEventId
  )
    return { ...evidence, source: "notice" };
  return undefined;
}

function isClaudeSessionAgent(agentId: string, sessionId: string): boolean {
  return agentId === `claude-code:${sessionId}` || isClaudeChildAgent(agentId, sessionId);
}

function isClaudeLead(request: PendingRequest): boolean {
  return request.sessionId !== undefined && request.agentId === `claude-code:${request.sessionId}`;
}

function isClaudeChildAgent(agentId: string, sessionId: string | undefined): boolean {
  return sessionId !== undefined && agentId.startsWith(`claude-code:${sessionId}:`);
}

/** Whether the bridge holds, or held, a hook's response for this request. */
function wasHeld(request: PendingRequest): boolean {
  return request.answerable || request.holdEndedAt !== undefined;
}

function isBridgeRequest(request: PendingRequest): boolean {
  return wasHeld(request) || request.unheldBridge === true;
}

function promptIdForMerge(request: PendingRequest): string | undefined {
  return (
    request.permissionCorrelation?.promptId ??
    request.mergedBridgePromptId ??
    request.noticePromptId
  );
}

function promptsConflict(a: string | undefined, b: string | undefined): boolean {
  return a !== undefined && b !== undefined && a !== b;
}

function combineNamedTelemetryPrompts(
  a: PendingRequest["namedTelemetryPromptId"],
  b: PendingRequest["namedTelemetryPromptId"],
): PendingRequest["namedTelemetryPromptId"] {
  if (a === undefined) return b;
  return b === undefined || a === b ? a : null;
}

/** Named telemetry can veto a bridge merge. It does not establish a post-answer match. */
function namedTelemetryConflicts(
  a: PendingRequest,
  b: PendingRequest,
  noticePromptId?: string,
): boolean {
  const prompt = combineNamedTelemetryPrompts(a.namedTelemetryPromptId, b.namedTelemetryPromptId);
  return (
    prompt === null ||
    promptsConflict(prompt, promptIdForMerge(a)) ||
    promptsConflict(prompt, promptIdForMerge(b)) ||
    promptsConflict(prompt, noticePromptId)
  );
}

/** A teammate wait can veto a match to the lead because the mapper defaults to the lead. */
function teammateCanExplain(notice: PendingRequest, agentId: string): boolean {
  return isClaudeLead(notice) && isClaudeChildAgent(agentId, notice.sessionId);
}

/** The project, agent and prompt evidence for a bridge that could explain a notice. */
function compatibleBridge(
  notice: PendingRequest,
  bridge: PendingRequest,
  incomingBridge = false,
): boolean {
  const observation = notice.permissionCorrelation;
  const hold = bridge.permissionCorrelation;
  const sameAgent = bridge.agentId === notice.agentId;
  if (
    observation?.source !== "notice" ||
    hold?.source !== "bridge" ||
    hold.projectId !== observation.projectId ||
    bridge.sessionId !== notice.sessionId ||
    (!sameAgent && !teammateCanExplain(notice, bridge.agentId))
  )
    return false;

  const folded = bridge.mergedBridgeRequestIds !== undefined;
  // Kept over a restart (M11.58), it goes only by the prompt its hook named: one taken from a
  // notice folded into it says nothing of a later notice.
  const promptId =
    sameAgent && !folded && bridge.state === "open" && bridge.restartedAt === undefined
      ? promptIdForMerge(bridge)
      : hold.promptId;
  if (promptsConflict(promptId, notice.noticePromptId)) return false;
  // A kept request is a guess (M11.58). A notice joins it only where both name the same prompt:
  // otherwise it is a wait of its own, and a certain one.
  if (
    bridge.restartedAt !== undefined &&
    (promptId === undefined || notice.noticePromptId === undefined)
  )
    return false;
  if (bridge.state === "open") {
    return (
      (!sameAgent || folded || !namedTelemetryConflicts(bridge, notice)) &&
      (incomingBridge || openWaitCanExplain(observation, hold))
    );
  }
  const { resolvedAt, unheldEndedAt, heldExpiredAt } = bridge;
  const closedAt =
    resolvedAt !== undefined && unheldEndedAt !== undefined
      ? earlierTimestamp(resolvedAt, unheldEndedAt)
      : (resolvedAt ?? unheldEndedAt ?? heldExpiredAt);
  return closedAt !== undefined && noticeOverlapsWait(observation, hold.openedAt, closedAt);
}

/** A hidden alias can veto a match even after its displayed request has been retired. */
function compatibleAlias(notice: PendingRequest, alias: BridgeAlias): boolean {
  const observation = notice.permissionCorrelation;
  if (observation?.source !== "notice") return false;
  return (
    alias.projectId === observation.projectId &&
    alias.sessionId === notice.sessionId &&
    !promptsConflict(alias.promptId, notice.noticePromptId) &&
    (alias.agentId === notice.agentId || teammateCanExplain(notice, alias.agentId)) &&
    (alias.closedAt === undefined
      ? openWaitCanExplain(observation, alias)
      : noticeOverlapsWait(observation, alias.openedAt, alias.closedAt))
  );
}

/** A wait already open when a notice arrives can explain it across clock rollback. */
function openWaitCanExplain(
  observation: NonNullable<PendingRequest["permissionCorrelation"]>,
  wait: { openedAt: string; ingestSequence?: number },
): boolean {
  return (
    (wait.ingestSequence !== undefined &&
      observation.ingestSequence !== undefined &&
      wait.ingestSequence < observation.ingestSequence) ||
    noticeOverlapsWait(observation, wait.openedAt)
  );
}

function noticeOverlapsWait(
  observation: NonNullable<PendingRequest["permissionCorrelation"]>,
  openedAt: string,
  closedAt?: string,
): boolean {
  return (
    duringWait(observation.openedAt, openedAt, closedAt) ||
    (observation.foldedNoticeTimes?.some((at) => duringWait(at, openedAt, closedAt)) ?? false)
  );
}

function duringWait(at: string, openedAt: string, closedAt?: string): boolean {
  return (
    compareTimestamps(at, openedAt) >= 0 &&
    (closedAt === undefined || compareTimestamps(at, closedAt) < 0)
  );
}

function bridgeAliases(state: RequestsState): BridgeAlias[] {
  return [...Object.values(state.bridgeAliases ?? {}), ...(state.closedBridgeAliases ?? [])];
}

/** Keep the original hold and its blockers until exact outcomes eliminate the ambiguity. */
function deferNoticeMatch(
  state: RequestsState,
  notice: PendingRequest,
  receivedAt: string,
): PendingRequest["deferredNoticeMatch"] {
  const observation = notice.permissionCorrelation;
  if (
    observation?.source !== "notice" ||
    notice.noticePromptId === undefined ||
    compareTimestamps(observation.openedAt, receivedAt) > 0
  )
    return undefined;
  const matches = Object.values(state.requests).filter((bridge) =>
    compatibleBridge(notice, bridge),
  );
  const held = matches.find(
    (bridge) =>
      wasHeld(bridge) &&
      canMergeNotice(notice, bridge) &&
      bridge.permissionCorrelation !== undefined &&
      bridge.permissionCorrelation.promptId === notice.noticePromptId &&
      duringWait(observation.openedAt, bridge.permissionCorrelation.openedAt),
  );
  if (
    held === undefined ||
    state.closedBridgeAliases?.some((alias) => compatibleAlias(notice, alias))
  )
    return undefined;

  const unheldIds: string[] = [];
  for (const bridge of matches) {
    if (bridge === held) continue;
    const openedAt = bridge.permissionCorrelation?.openedAt;
    if (
      !bridge.unheldBridge ||
      bridge.resolvedAt !== undefined ||
      bridge.state === "expired" ||
      openedAt === undefined ||
      !duringWait(observation.openedAt, openedAt)
    )
      return undefined;
    unheldIds.push(bridge.id);
  }
  for (const [id, alias] of Object.entries(state.bridgeAliases ?? {})) {
    if (!compatibleAlias(notice, alias)) continue;
    if (!duringWait(observation.openedAt, alias.openedAt)) return undefined;
    unheldIds.push(id);
  }
  return unheldIds.length === 0
    ? undefined
    : { heldId: held.id, unheldIds: unheldIds.sort(), receivedAt };
}

function canMergeNotice(notice: PendingRequest, bridge: PendingRequest): boolean {
  if (bridge.agentId !== notice.agentId || bridge.mergedBridgeRequestIds !== undefined)
    return false;
  const promptId = notice.noticePromptId;
  // A bridge can make a match ambiguous even if it cannot absorb another notice.
  // One kept over a restart goes by the prompt its hook named (M11.58), whatever the notice it has
  // taken in named.
  const named =
    bridge.restartedAt === undefined
      ? bridge.noticePromptId
      : bridge.permissionCorrelation?.promptId;
  if (bridge.hasMergedNotice && (promptId === undefined || promptId !== named)) return false;
  // A kept request ends by inference (M11.58), which records its time as an end of the wait.
  const ended =
    bridge.resolvedAt !== undefined ||
    (bridge.restartedAt !== undefined && bridge.unheldEndedAt !== undefined);
  return (
    bridge.state === "open" ||
    (ended && promptId !== undefined && promptId === bridge.permissionCorrelation?.promptId)
  );
}

/** A nameless notice needs one compatible record. A resolved match also needs a known prompt. */
function noticeMergeTarget(
  state: RequestsState,
  incoming: PendingRequest,
): PendingRequest | undefined {
  if (incoming.permissionCorrelation?.source === "notice") {
    if (bridgeAliases(state).some((alias) => compatibleAlias(incoming, alias))) return undefined;
    const matches = Object.values(state.requests).filter((bridge) =>
      compatibleBridge(incoming, bridge),
    );
    const match = matches.length === 1 ? matches[0] : undefined;
    // A teammate can contribute ambiguity, but only the recorded agent can be matched.
    return match !== undefined && canMergeNotice(incoming, match) ? match : undefined;
  }

  const candidates = Object.values(state.requests);
  const matches = candidates.filter(
    (notice) =>
      notice.state === "open" &&
      // A wait kept over a restart is not handed to the next request.
      notice.restartedAt === undefined &&
      notice.agentId === incoming.agentId &&
      compatibleBridge(notice, incoming, true),
  );
  const match = matches.length === 1 ? matches[0] : undefined;
  return match !== undefined &&
    !bridgeAliases(state).some((alias) => compatibleAlias(match, alias)) &&
    !candidates.some((bridge) => compatibleBridge(match, bridge))
    ? match
    : undefined;
}

/** Restore notices that might belong to a newly observed teammate, with their original IDs. */
function splitLeadNotices(state: RequestsState, teammate: PendingRequest): RequestsState {
  let requests: Record<string, PendingRequest> | undefined;
  for (const lead of Object.values(state.requests)) {
    const { leadNotices } = lead;
    if (leadNotices === undefined) continue;
    const split = leadNotices.requests.filter((notice) => compatibleBridge(notice, teammate));
    if (split.length === 0) continue;
    const { leadNotices: _notices, hasMergedNotice, noticePromptId, ...bridge } = lead;
    const ids = new Set(split.flatMap((notice) => [...notice.mergedRequestIds, notice.id]));
    const retained = leadNotices.requests.filter((notice) => !ids.has(notice.id));
    requests ??= { ...state.requests };
    // A notice taken out of a wait kept over a restart is as much a guess as that wait was.
    const { restartedAt } = lead;
    for (const notice of split)
      requests[notice.id] = restartedAt === undefined ? notice : { ...notice, restartedAt };
    requests[lead.id] = {
      ...bridge,
      openedAt: retained.reduce(
        (time, notice) => earliestNoticeTime(notice, time),
        leadNotices.openedAtWithoutNotices,
      ),
      mergedRequestIds: lead.mergedRequestIds.filter((id) => !ids.has(id)),
      ...(retained.length === 0
        ? {}
        : { leadNotices: { ...leadNotices, requests: retained }, hasMergedNotice, noticePromptId }),
    };
  }
  return requests === undefined ? state : { ...state, requests };
}

/** Preserve outcomes addressed to an observation independently of the bridge decision. */
function closeLeadNotices(
  request: PendingRequest,
  matches: (notice: PendingRequest) => boolean,
  state: RequestState,
  resolvedAt?: string,
): PendingRequest {
  const { leadNotices } = request;
  if (leadNotices === undefined) return request;
  let changed = false;
  const requests = leadNotices.requests.map((notice) => {
    if (notice.state !== "open" || !matches(notice)) return notice;
    changed = true;
    return { ...notice, state, ...(resolvedAt === undefined ? {} : { resolvedAt }) };
  });
  return changed ? { ...request, leadNotices: { ...leadNotices, requests } } : request;
}

function earliestNoticeTime(notice: PendingRequest, from: string): string {
  return (notice.permissionCorrelation?.foldedNoticeTimes ?? []).reduce(
    earlierTimestamp,
    earlierTimestamp(notice.openedAt, from),
  );
}

/** Two requests of one agent for different things, each waiting for its own answer in the session. */
function askDifferentThings(a: PendingRequest, b: PendingRequest): boolean {
  return a.unheldBridge === true && b.unheldBridge === true && a.inputPreview !== b.inputPreview;
}

/**
 * "One prompt, one red state": an open permission request with the same session, agent, and tool
 * name (both absent counts as the same). A request without a session never merges, two
 * held requests stay separate, as do two heuristic worker prompts from different teammates and
 * two unheld requests for different things.
 * Among several candidates the earliest opened wins, then the smallest ID, independent of key
 * order. A bridge that also joins a nameless notice takes only a unique ordinary named record.
 */
function mergeTarget(
  requests: Record<string, PendingRequest>,
  incoming: PendingRequest,
  notice?: PendingRequest,
): PendingRequest | undefined {
  if (incoming.kind !== "permission" || incoming.sessionId === undefined) return undefined;
  let best: PendingRequest | undefined;
  for (const candidate of Object.values(requests)) {
    if (
      candidate.state !== "open" ||
      // Nor to this one: the agent may well have gone on.
      candidate.restartedAt !== undefined ||
      candidate.kind !== "permission" ||
      candidate.sessionId !== incoming.sessionId ||
      candidate.agentId !== incoming.agentId ||
      candidate.toolName !== incoming.toolName ||
      (notice !== undefined && (isBridgeRequest(candidate) || candidate.heuristic === true)) ||
      (wasHeld(candidate) && incoming.answerable) ||
      (candidate.hasMergedNotice && isBridgeRequest(incoming)) ||
      ((incoming.toolName !== undefined ||
        isBridgeRequest(candidate) ||
        isBridgeRequest(incoming)) &&
        promptsConflict(promptIdForMerge(candidate), promptIdForMerge(incoming))) ||
      ((isBridgeRequest(candidate) || isBridgeRequest(incoming)) &&
        namedTelemetryConflicts(candidate, incoming, notice?.noticePromptId)) ||
      (incoming.toolName !== undefined &&
        ((candidate.heuristic === true && isBridgeRequest(incoming)) ||
          (incoming.heuristic === true && isBridgeRequest(candidate)))) ||
      // Two worker prompts (#120) are two teammates' prompts, never one.
      (candidate.heuristic === true && incoming.heuristic === true) ||
      askDifferentThings(candidate, incoming)
    ) {
      continue;
    }
    if (notice !== undefined && best !== undefined) return undefined;
    if (best === undefined || earlier(candidate, best)) best = candidate;
  }
  return best;
}

/** Earlier by exact instant (#143: Date.parse is only millisecond-precise), then by ID. */
function earlier(a: PendingRequest, b: PendingRequest): boolean {
  const byTime = compareTimestamps(a.openedAt, b.openedAt);
  return byTime !== 0 ? byTime < 0 : a.id < b.id;
}

/** The record for a request ID, whether it is the record's own ID or one merged into it. */
function findRequest(
  requests: Record<string, PendingRequest>,
  requestId: string,
): PendingRequest | undefined {
  if (Object.hasOwn(requests, requestId)) return requests[requestId];
  return Object.values(requests).find((r) => r.mergedRequestIds.includes(requestId));
}

export function closedBridgeAliasEvidence(alias: BridgeAlias, closedAt: string): ClosedBridgeAlias {
  const { projectId, agentId, sessionId, openedAt, promptId } = alias;
  return {
    projectId,
    agentId,
    sessionId,
    openedAt,
    closedAt,
    ...(promptId === undefined ? {} : { promptId }),
  };
}

function isMatchedTerminalAllow(
  event: StoredEnvelopeOf<"request.resolved" | "request.expired">,
  wait: { projectId: string; agentId: string; sessionId?: string },
): boolean {
  return (
    event.type === "request.resolved" &&
    event.sourceId === BRIDGE_SOURCE_ID &&
    event.payload.resolution === "answered_elsewhere" &&
    event.payload.decision === "allow" &&
    event.projectId === wait.projectId &&
    event.sessionId === wait.sessionId &&
    event.agentId === wait.agentId
  );
}

/**
 * An expiry that ends the hold and not the need (M11.58): the request stays open, to be answered
 * in the terminal. `possibly` is the engine's word at a start, where nothing says whether the
 * request was answered while the engine was away.
 */
function endHold(
  state: RequestsState,
  event: StoredEnvelopeOf<"request.expired">,
  stillWaits: "yes" | "possibly",
): RequestsState {
  const request = getOwn(state.requests, event.payload.requestId);
  if (request === undefined || request.state !== "open") return state;
  const possibly = stillWaits === "possibly";
  if (possibly ? request.restartedAt !== undefined : !request.answerable) return state;
  return {
    ...state,
    requests: put<PendingRequest>(state.requests, request.id, {
      ...request,
      answerable: false,
      ...(request.answerable ? { holdEndedAt: event.occurredAt } : {}),
      ...(possibly ? { restartedAt: event.occurredAt } : {}),
    }),
  };
}

/** Closes an open request and preserves the first outcome and explicit resolution time. */
function close(
  state: RequestsState,
  event: StoredEnvelopeOf<"request.resolved" | "request.expired">,
): RequestsState {
  if (event.type === "request.expired" && event.payload.stillWaits !== undefined)
    return endHold(state, event, event.payload.stillWaits);
  const { requestId } = event.payload;
  const closedAt = !event.late && event.provenance === "live" ? event.occurredAt : undefined;
  const aliases = state.bridgeAliases ?? {};
  const alias = getOwn(aliases, requestId);
  if (alias !== undefined) {
    if (
      closedAt === undefined ||
      event.projectId !== alias.projectId ||
      (event.sessionId !== undefined && event.sessionId !== alias.sessionId) ||
      (event.agentId !== undefined && event.agentId !== alias.agentId)
    )
      return state;
    const matchedTerminalAllow = isMatchedTerminalAllow(event, alias);
    // Both outcomes end the wait across a clock rollback. Retention drops empty intervals.
    const endedAt =
      event.type === "request.expired" || (matchedTerminalAllow && alias.closedAt === undefined)
        ? laterTimestamp(closedAt, alias.openedAt)
        : closedAt;
    let next = state;
    if (duringWait(endedAt, alias.openedAt, alias.closedAt)) {
      next = alias.retired
        ? {
            ...state,
            bridgeAliases: removeKeys(aliases, new Set([requestId])),
            closedBridgeAliases: [
              ...(state.closedBridgeAliases ?? []),
              closedBridgeAliasEvidence(alias, endedAt),
            ],
          }
        : { ...state, bridgeAliases: put(aliases, requestId, { ...alias, closedAt: endedAt }) };
    }
    return matchedTerminalAllow && compareTimestamps(closedAt, alias.openedAt) >= 0
      ? reconsiderNotices(next, requestId, closedAt, event.receivedAt)
      : next;
  }
  const request = findRequest(state.requests, requestId);
  if (request === undefined || request.mergedBridgeRequestIds?.includes(requestId)) return state;
  const to: RequestState = event.type === "request.resolved" ? event.payload.resolution : "expired";
  const resolvedAt = event.type === "request.resolved" ? closedAt : undefined;
  const withClosedNotices = closeLeadNotices(
    request,
    // However a kept wait ends, the notices folded into it end with it (M11.58).
    (notice) =>
      request.restartedAt !== undefined ||
      notice.id === requestId ||
      notice.mergedRequestIds.includes(requestId),
    to,
    resolvedAt,
  );
  if (request.state !== "open") {
    // PostToolUse can close an unheld request before the bridge records the terminal answer.
    // Keep the existing outcome and accept its first explicit timestamp from the bridge record.
    if (
      request.permissionCorrelation?.source !== "bridge" ||
      request.id !== requestId ||
      request.state !== "answered_elsewhere" ||
      to !== "answered_elsewhere" ||
      resolvedAt === undefined ||
      request.resolvedAt !== undefined
    )
      return withClosedNotices === request
        ? state
        : { ...state, requests: put(state.requests, request.id, withClosedNotices) };
  }
  const correlation = request.permissionCorrelation;
  const unheldEndedAt =
    to === "expired" &&
    closedAt !== undefined &&
    request.unheldBridge &&
    correlation?.source === "bridge" &&
    request.agentId.startsWith("claude-code:")
      ? laterTimestamp(closedAt, correlation.openedAt)
      : undefined;
  const heldExpiredAt =
    event.type === "request.expired" &&
    wasHeld(request) &&
    request.id === requestId &&
    correlation?.source === "bridge" &&
    request.agentId.startsWith("claude-code:") &&
    event.projectId === correlation.projectId &&
    (event.agentId === undefined || event.agentId === request.agentId) &&
    (event.sessionId === undefined || event.sessionId === request.sessionId)
      ? closedAt
      : undefined;
  const closed: PendingRequest = {
    ...withClosedNotices,
    state: to,
    ...(resolvedAt === undefined ? {} : { resolvedAt }),
    ...(unheldEndedAt === undefined ? {} : { unheldEndedAt }),
    ...(heldExpiredAt === undefined ? {} : { heldExpiredAt }),
  };
  const next = { ...state, requests: put(state.requests, request.id, closed) };
  if (
    resolvedAt === undefined ||
    !request.unheldBridge ||
    request.id !== requestId ||
    correlation?.source !== "bridge" ||
    !isMatchedTerminalAllow(event, { ...request, projectId: correlation.projectId }) ||
    compareTimestamps(resolvedAt, correlation.openedAt) < 0
  )
    return next;
  return reconsiderNotices(next, request.id, resolvedAt, event.receivedAt);
}

/** The recorded terminal outcome can remove a competing wait from the notice's interval. */
function reconsiderNotices(
  state: RequestsState,
  unheldId: string,
  closedAt: string,
  receivedAt: string,
): RequestsState {
  // Map order differs between a live projection and a saved checkpoint.
  for (const id of Object.keys(state.requests).sort()) {
    const notice = getOwn(state.requests, id);
    const correlation = notice?.permissionCorrelation;
    const deferred = notice?.deferredNoticeMatch;
    if (
      notice === undefined ||
      notice.state !== "open" ||
      correlation?.source !== "notice" ||
      !deferred?.unheldIds.includes(unheldId) ||
      compareTimestamps(earliestNoticeTime(notice, correlation.openedAt), closedAt) < 0 ||
      compareTimestamps(deferred.receivedAt, receivedAt) > 0
    )
      continue;
    const remaining = deferred.unheldIds.filter((id) => id !== unheldId);
    if (remaining.length > 0) {
      state = {
        ...state,
        requests: put<PendingRequest>(state.requests, id, {
          ...notice,
          deferredNoticeMatch: { ...deferred, unheldIds: remaining },
        }),
      };
      continue;
    }
    const held = noticeMergeTarget(state, notice);
    if (
      held?.id !== deferred.heldId ||
      namedTelemetryConflicts(held, notice, notice.noticePromptId)
    )
      continue;
    const lastNoticeAt = (correlation.foldedNoticeTimes ?? []).reduce(
      laterTimestamp,
      correlation.openedAt,
    );
    if (held.resolvedAt !== undefined && compareTimestamps(lastNoticeAt, held.resolvedAt) >= 0)
      continue;
    const { deferredNoticeMatch: _deferred, ...observation } = notice;
    const requests = removeKeys(state.requests, new Set([notice.id]));
    state = mergeOpenedRequest({ ...state, requests }, observation, held, true);
  }
  return state;
}

/**
 * The next event from the same session closes its open telemetry requests as
 * `answered_elsewhere` (ARCHITECTURE.md section 6), as `closesRequest` allows. A bridge-held
 * request, the only kind a Taskville command can answer, is closed by the engine instead.
 */
function closeSession(state: RequestsState, event: StoredEnvelope): RequestsState {
  let requests: Record<string, PendingRequest> | undefined;
  const aliases = state.bridgeAliases ?? {};
  const liveBoundary =
    event.provenance === "live" &&
    !event.late &&
    (event.type === "session.prompt_submitted" ||
      event.type === "session.turn_ended" ||
      event.type === "session.turn_failed" ||
      event.type === "session.ended");
  for (const current of Object.values(state.requests)) {
    if (current.sessionId !== event.sessionId) continue;
    const correlation = current.permissionCorrelation;
    const request =
      current.leadNotices !== undefined &&
      // While it is kept, its notices go with it (`closeRestarted`).
      (current.restartedAt === undefined || current.state !== "open") &&
      !(
        event.late &&
        correlation !== undefined &&
        compareTimestamps(event.occurredAt, correlation.openedAt) < 0
      )
        ? closeLeadNotices(current, (notice) => closesRequest(notice, event), "answered_elsewhere")
        : current;
    if (request !== current) {
      requests ??= { ...state.requests };
      requests[request.id] = request;
    }
    if (request.state !== "open") continue;
    if (!closesRequest(request, event)) continue;
    // A spooled completion can belong to an older member of a folded unheld request.
    if (
      event.late &&
      request.unheldBridge &&
      request.mergedBridgeRequestIds?.some((id) => {
        const alias = getOwn(aliases, id);
        return (
          alias !== undefined &&
          alias.closedAt === undefined &&
          compareTimestamps(event.occurredAt, alias.openedAt) < 0
        );
      })
    )
      continue;
    const unheldEndedAt =
      request.unheldBridge &&
      correlation?.source === "bridge" &&
      request.agentId.startsWith("claude-code:") &&
      event.provenance === "live" &&
      (liveBoundary || compareTimestamps(event.occurredAt, correlation.openedAt) >= 0)
        ? event.occurredAt
        : undefined;
    requests ??= { ...state.requests };
    requests[request.id] = {
      ...request,
      state: "answered_elsewhere",
      ...(unheldEndedAt === undefined ? {} : { unheldEndedAt }),
    };
  }
  const next = requests === undefined ? state : { ...state, requests };
  if (event.provenance !== "live" || isLiveCompletion(event)) return next;
  const closed: Array<[string, BridgeAlias]> = [];
  const retired: ClosedBridgeAlias[] = [];
  const drop = new Set<string>();
  // Checkpoint maps can have a different key order from a live projection.
  for (const id of Object.keys(aliases).sort()) {
    const alias = getOwn(aliases, id);
    if (
      alias === undefined ||
      alias.closedAt !== undefined ||
      alias.projectId !== event.projectId ||
      alias.sessionId !== event.sessionId ||
      !matchesClosingAgent(alias.agentId, event)
    )
      continue;
    // A live Claude session boundary ends the pending wait even if the clock stepped back.
    // Retention discards the resulting empty interval.
    if (
      !(liveBoundary && alias.agentId.startsWith("claude-code:")) &&
      compareTimestamps(event.occurredAt, alias.openedAt) < 0
    )
      continue;
    if (alias.retired) {
      drop.add(id);
      retired.push(closedBridgeAliasEvidence(alias, event.occurredAt));
    } else closed.push([id, { ...alias, closedAt: event.occurredAt }]);
  }
  return closed.length === 0 && drop.size === 0
    ? next
    : {
        ...next,
        bridgeAliases: { ...removeKeys(aliases, drop), ...Object.fromEntries(closed) },
        ...(retired.length === 0
          ? {}
          : {
              closedBridgeAliases: [...(state.closedBridgeAliases ?? []), ...retired],
            }),
      };
}

/**
 * Which same-session events close an open request. Kept as one rule so decision #184 can be
 * switched in one place.
 *
 * #184 D1 (default): a telemetry request closes only on its owning agent's events, or on a
 * session boundary (`session.turn_ended`, `session.prompt_submitted`, `session.ended`) from
 * any agent. Subagents and in-process teammates share their lead's session (S-2), so a
 * subagent's unrelated tool call no longer clears its lead's red state. The D1 alternative
 * (#135 D2: any agent's event closes a telemetry request) replaces the rest with `return true`.
 *
 * A bridge-held request is never closed by a same-session event (decision #116): only the
 * engine closes it, from a matching PostToolUse or a closed hook (M4), `request.resolved`, or
 * `request.expired`.
 */
export function closesRequest(request: PendingRequest, event: StoredEnvelope): boolean {
  // One kept over a restart has its own, more generous rule (`closeRestarted`).
  if (request.restartedAt !== undefined) return false;
  if (wasHeld(request) || (request.unheldBridge && isLiveCompletion(event))) return false;
  if (event.late && compareTimestamps(event.occurredAt, askedAt(request)) < 0) return false;
  return matchesClosingAgent(request.agentId, event);
}

/** A spooled event before the bridge opened cannot answer it, even if a notice started the wait. */
function askedAt(request: PendingRequest): string {
  const correlation = request.permissionCorrelation;
  return correlation?.source === "bridge" ? correlation.openedAt : request.openedAt;
}

/** What shows that an agent has gone on: it cannot be doing any of it while it waits. */
const WENT_ON: ReadonlySet<StoredEnvelope["type"]> = new Set([
  "tool_call.started",
  "tool_call.finished",
  "session.started",
  "session.prompt_submitted",
  "session.turn_ended",
  "session.turn_failed",
  "session.idle_prompt",
  "session.ended",
  "agent.finished",
  "activity.ended",
]);

/**
 * Closes the requests kept over a restart that the agent has gone on from (M11.58). That they
 * still wait is a guess, so it ends at the first sign: the asking agent's own event, or the end
 * of its session. A spooled one counts by when it happened.
 */
function closeRestarted(state: RequestsState, event: StoredEnvelope): RequestsState {
  let requests: Record<string, PendingRequest> | undefined;
  for (const request of Object.values(state.requests)) {
    if (
      request.restartedAt === undefined ||
      request.state !== "open" ||
      request.sessionId !== event.sessionId ||
      (event.type !== "session.ended" && request.agentId !== event.agentId) ||
      (event.late && compareTimestamps(event.occurredAt, askedAt(request)) < 0)
    )
      continue;
    requests ??= { ...state.requests };
    requests[request.id] = {
      ...closeLeadNotices(request, () => true, "answered_elsewhere"),
      state: "answered_elsewhere",
      // When the wait ended, by inference: a notice of it that arrives late is known by this.
      unheldEndedAt: event.occurredAt,
    };
  }
  return requests === undefined ? state : { ...state, requests };
}

/**
 * A finished call as either live hook mapper reports it. It omits the exact input, so it cannot say
 * which request it answers. The bridge records the raw hook's matched outcome instead.
 */
function isLiveCompletion(event: StoredEnvelope): boolean {
  return (
    event.type === "tool_call.finished" &&
    event.provenance === "live" &&
    !event.late &&
    (event.sourceId === "claude-code" || event.sourceId === "codex") &&
    event.sourceEventId.endsWith(":tool_call.finished")
  );
}

function matchesClosingAgent(agentId: string, event: StoredEnvelope): boolean {
  if (
    event.type === "session.turn_ended" ||
    event.type === "session.prompt_submitted" ||
    event.type === "session.ended"
  ) {
    return true;
  }
  return event.agentId === agentId;
}

// --- commands ---------------------------------------------------------------------------------

function commandRequested(
  state: RequestsState,
  event: StoredEnvelopeOf<"command.requested">,
): RequestsState {
  const { payload } = event;
  if (Object.hasOwn(state.commands, payload.commandId)) return state;
  const command: Command = {
    id: payload.commandId,
    type: payload.commandType,
    requestId: payload.requestId,
    payload: payload.payload,
    status: "requested",
    idempotencyKey: payload.idempotencyKey,
    updatedAt: event.occurredAt,
  };
  return { ...state, commands: { ...state.commands, [command.id]: command } };
}

type CommandMove = StoredEnvelopeOf<
  | "command.delivered"
  | "command.succeeded"
  | "command.expired"
  | "command.unsupported"
  | "command.failed"
>;

/**
 * Allowed transitions (data-model.md): `requested -> delivered -> succeeded | failed | expired`,
 * or straight from `requested` to `unsupported`. `failed` and `expired` may also come straight
 * from `requested`, when the engine finds the request closed or the hold window over before
 * delivery. Success needs delivery first, since acknowledgment is not completion. Terminal
 * statuses are final; any other event is ignored.
 */
const FROM: Record<Exclude<CommandStatus, "requested">, readonly CommandStatus[]> = {
  delivered: ["requested"],
  succeeded: ["delivered"],
  failed: ["requested", "delivered"],
  expired: ["requested", "delivered"],
  unsupported: ["requested"],
};

function commandMoved(state: RequestsState, event: CommandMove): RequestsState {
  const id = event.payload.commandId;
  if (!Object.hasOwn(state.commands, id)) return state;
  const command = state.commands[id] as Command;
  const to = event.type.slice("command.".length) as keyof typeof FROM;
  if (!FROM[to].includes(command.status)) return state;
  const next: Command = {
    ...command,
    status: to,
    updatedAt: event.occurredAt,
    ...(event.type === "command.failed" ? { reason: event.payload.reason } : {}),
  };
  return { ...state, commands: { ...state.commands, [id]: next } };
}
