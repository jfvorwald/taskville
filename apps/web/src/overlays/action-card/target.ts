import { useRef } from "react";
import { setAside } from "../../data/describe.ts";
import type { Attention } from "../../data/domain.ts";
import { useData } from "../../data/react.ts";
import type { DataStore } from "../../data/store.ts";
import { asksYou } from "../header/attention.ts";
import { useStrictAttribution } from "../header/attentionSync.ts";
import type { HeldRequest } from "./api.ts";
import { inputProblem } from "./input.ts";

/** The parts of a recorded request the card reads. */
export interface RequestLike {
  sessionId?: string | undefined;
  kind?: string | undefined;
  toolName?: string | undefined;
  inputPreview?: string | undefined;
  reason?: { text: string } | undefined;
  answerable: boolean;
  state: string;
  heuristic?: boolean | undefined;
  restartedAt?: string | undefined;
  holdEndedAt?: string | undefined;
  resolvedAt?: string | undefined;
  agentId?: string | undefined;
  openedAt?: string | undefined;
  /** Observations of this request that the engine folded into it. */
  mergedRequestIds?: readonly string[] | undefined;
}

type Requests = Readonly<Record<string, RequestLike>>;
type Agents = Readonly<Record<string, { displayName?: string | undefined }>>;

/** Which request the card is about, and what it knows of it without asking the bridge. */
export interface CardTarget {
  agentId: string;
  agentName: string;
  requestId: string;
  /** What the source asked for. Absent when state does not hold the request. */
  requestKind?: string | undefined;
  sessionId: string | undefined;
  toolName: string | undefined;
  inputPreview: string | undefined;
  reason: string | undefined;
  sinceMs: number;
  answerable: boolean;
  requestState: string;
  /** True when the request has left attention and the card only remembers it. */
  stale?: boolean;
  /** True when the source guessed which agent the request belongs to. */
  heuristic?: boolean;
  /** Kept over a restart of the engine: nothing says whether it still waits (M11.58). */
  restarted?: true;
  /** The bridge held it, and no longer does. */
  holdEnded?: true;
  /** Ended by inference after a restart: how it was answered is not known (M11.58). */
  answerUnknown?: true;
}

/** What a restart of the engine, or the end of a hold, has made of a request. */
export const waitFlags = (request: RequestLike | undefined) => ({
  ...(request?.restartedAt === undefined ? {} : { restarted: true as const }),
  ...(request?.holdEndedAt === undefined ? {} : { holdEnded: true as const }),
  ...(request?.restartedAt !== undefined &&
  request.state === "answered_elsewhere" &&
  request.resolvedAt === undefined
    ? { answerUnknown: true as const }
    : {}),
});

/** The one request a live card may look up, open or answer. */
export interface LiveTarget {
  projectId: string;
  requestId: string;
  agentId: string;
  sessionId: string;
  toolName: string;
}

/**
 * What state records under an ID from the engine or an agent. Only its own entries: an ID such as
 * `constructor` or `__proto__` is otherwise read from every object's prototype.
 */
export function recordOf<T>(records: Readonly<Record<string, T>> | undefined, id: string) {
  return records !== undefined && Object.hasOwn(records, id) ? records[id] : undefined;
}

/**
 * The ID under which the request once asked for is now recorded: its own, or that of the record
 * the engine folded it into, as when the hold arrives after the notice of it.
 */
export function holding(
  requests: Readonly<Record<string, { readonly mergedRequestIds?: readonly string[] | undefined }>>,
  asked: string,
): string {
  if (Object.hasOwn(requests, asked)) return asked;
  const into = Object.entries(requests).find(([, r]) => r.mergedRequestIds?.includes(asked));
  return into?.[0] ?? asked;
}

/** What is recorded now of the request that goes by `id`, under whichever ID that is. */
export function requestNow<R extends { readonly mergedRequestIds?: readonly string[] | undefined }>(
  requests: Readonly<Record<string, R>>,
  id: string,
): R | undefined {
  return recordOf(requests, holding(requests, id));
}

/**
 * Whether strict attribution sets aside the request that goes by `id`, as it is recorded now, not
 * as it was when the caller first met it. `seen`, what the caller holds of it, stands for it only
 * where no record does any more.
 */
export function setAsideNow<
  R extends {
    readonly heuristic?: boolean | undefined;
    readonly mergedRequestIds?: readonly string[] | undefined;
  },
>(
  requests: Readonly<Record<string, R>>,
  id: string,
  strict: boolean,
  seen: { readonly heuristic?: boolean | undefined } | undefined,
): boolean {
  return setAside(requestNow(requests, id) ?? seen, strict);
}

/** `card`, saying a guess or not by what is recorded of its request now. */
function guessedNow(card: CardTarget, requests: Requests): CardTarget {
  const { heuristic, ...rest } = card;
  const now = requestNow(requests, card.requestId);
  return (now ?? { heuristic }).heuristic === true ? { ...rest, heuristic: true } : rest;
}

/**
 * The card of a request that was asked for by number and is no longer open, from its record. It
 * answers nothing.
 */
function closedTarget(
  selectedId: string | null,
  requestId: string,
  requests: Requests,
  agents: Agents,
  strict: boolean,
): CardTarget | null {
  const id = holding(requests, requestId);
  const request = recordOf(requests, id);
  if (selectedId === null || request === undefined || request.state === "open") return null;
  if (setAside(request, strict)) return null;
  const agentId = request.agentId;
  if (agentId === undefined || (id === requestId && agentId !== selectedId)) return null;
  return {
    agentId,
    agentName: recordOf(agents, agentId)?.displayName ?? agentId,
    requestId: id,
    requestKind: request.kind,
    sessionId: request.sessionId,
    toolName: request.toolName,
    inputPreview: request.inputPreview,
    reason: request.reason?.text,
    sinceMs: Date.parse(request.openedAt ?? ""),
    answerable: false,
    requestState: request.state,
    stale: true,
    ...(request.heuristic === true ? { heuristic: true } : {}),
    ...waitFlags(request),
  };
}

/** Why the bridge's held input cannot be shown as `live`'s, or null when it can. */
export function heldRefusal(
  held: HeldRequest,
  live: LiveTarget,
): "mismatch" | "clipped" | ReturnType<typeof inputProblem> {
  if (
    held.projectId !== live.projectId ||
    held.requestId !== live.requestId ||
    held.sessionId !== live.sessionId ||
    held.toolName !== live.toolName
  ) {
    return "mismatch";
  }
  const { truncated = false, clipped = false } = held as { truncated?: unknown; clipped?: unknown };
  if (truncated !== false || clipped !== false) return "clipped";
  return inputProblem(held.toolName, held.toolInput);
}

/**
 * The card opens for the selected agent when it has a `needs_you` record that points at a
 * request: the one asked for, or, with none asked for, the first match, as `attention` is most
 * urgent first. One asked for is followed into the record it was folded into, and no other
 * stands in for it. A request that state does not hold is never answerable: a decision is not
 * offered on a guess. Under strict attribution a guess asks nobody, asked for or not.
 */
export function cardTarget(args: {
  selectedId: string | null;
  requestId?: string | undefined;
  attention: readonly Attention[];
  requests: Requests;
  agents: Agents;
  strict: boolean;
}): CardTarget | null {
  const { selectedId, attention, requests, agents, strict } = args;
  if (selectedId === null) return null;
  const open = attention.filter((r) => asksYou(r, strict) && r.requestId !== undefined);
  const wanted = args.requestId === undefined ? undefined : holding(requests, args.requestId);
  const asked =
    wanted !== undefined && setAsideNow(requests, wanted, strict, undefined) ? undefined : wanted;
  // The record it was folded into may be another agent's: the hold knows better whose it is.
  const theirs = (r: Attention) =>
    r.agentId === selectedId || (asked !== undefined && asked !== args.requestId);
  const record = open.find((r) => (asked === undefined || r.requestId === asked) && theirs(r));
  if (record?.requestId === undefined) return null;
  const request = recordOf(requests, record.requestId);
  const agentId = record.agentId;
  return {
    agentId,
    agentName: recordOf(agents, agentId)?.displayName ?? agentId,
    requestId: record.requestId,
    requestKind: request?.kind,
    sessionId: request?.sessionId,
    toolName: request?.toolName,
    inputPreview: request?.inputPreview,
    reason: request?.reason?.text,
    sinceMs: Date.parse(record.since),
    answerable: request?.answerable === true,
    requestState: request?.state ?? "open",
    ...(request?.heuristic === true || record.heuristic ? { heuristic: true } : {}),
    ...waitFlags(request),
  };
}

/**
 * The card's target for the selected agent. When the request leaves attention (answered, expired)
 * the card stays up showing its final state until the selection or the project changes, so a
 * "Sent, unconfirmed" is never taken away by the event that follows it. A request asked for by
 * number is found again in its record, as after a look into History.
 */
export function useCardTarget(
  store: DataStore,
  selectedId: string | null,
  requestId?: string,
): CardTarget | null {
  const projectId = useData((s) => s.projectId, store);
  const attention = useData((s) => s.attention, store);
  const requests = useData((s) => s.state?.requests, store) as Requests | undefined;
  const agents = useData((s) => s.state?.agents, store) as Agents | undefined;
  const strict = useStrictAttribution();
  const kept = useRef<{
    projectId: string | null;
    selectedId: string | null;
    asked: string | undefined;
    target: CardTarget;
  } | null>(null);
  const live = cardTarget({
    selectedId,
    requestId,
    attention,
    requests: requests ?? {},
    agents: agents ?? {},
    strict,
  });
  // Nor is a guess kept: one from before strict attribution was turned on, or a request that
  // has become one since the card last saw it.
  const before = kept.current?.target;
  if (before !== undefined && setAsideNow(requests ?? {}, before.requestId, strict, before)) {
    kept.current = null;
  }
  if (live !== null) kept.current = { projectId, selectedId, asked: requestId, target: live };
  // Another project may use the same agent and request IDs for something else.
  else if (
    kept.current?.selectedId !== selectedId ||
    kept.current.projectId !== projectId ||
    (requestId !== undefined &&
      kept.current.asked !== requestId &&
      kept.current.target.requestId !== requestId)
  ) {
    kept.current = null;
  }
  if (live === null && kept.current === null && requestId !== undefined) {
    const closed = closedTarget(selectedId, requestId, requests ?? {}, agents ?? {}, strict);
    if (closed !== null) {
      kept.current = { projectId, selectedId, asked: requestId, target: closed };
    }
  }
  const held = kept.current?.target;
  if (live !== null || held === undefined) return live;
  // What the records say now comes first: a notice that named nothing may since have merged into
  // a hold that names everything, and arrived closed.
  const found = closedTarget(selectedId, held.requestId, requests ?? {}, agents ?? {}, strict);
  if (found !== null) {
    const facts = Object.entries(found).filter(
      ([, value]) => value !== undefined && !Number.isNaN(value),
    );
    // Said by the record as it is now: an outcome recorded since makes it known again.
    const { answerUnknown: _was, ...before } = held;
    return guessedNow(
      { ...before, ...(Object.fromEntries(facts) as Partial<CardTarget>) },
      requests ?? {},
    );
  }
  const now = holding(requests ?? {}, held.requestId);
  const state = recordOf(requests, now)?.state;
  const last = { ...held, requestId: now, requestState: state ?? held.requestState, stale: true };
  return guessedNow(last, requests ?? {});
}
