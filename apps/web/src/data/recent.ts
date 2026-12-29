import {
  compareTimestamps,
  type StoredEnvelope,
  type StoredEnvelopeOf,
  type StoredPayload,
} from "./domain.ts";

// What happened lately, as structure (design "Recent activity"). Pure: no clock, no store, and no
// sentences. A change carries names, paths, counts and recorded reasons; never an input preview,
// command output or prompt text beyond the prompt line a source filtered for display.

export type FileOperation = "read" | "edit" | "write" | "search" | "other";

interface ChangeBase {
  readonly projectId: string;
  readonly agentId?: string;
  readonly sessionId?: string;
  readonly eventId: string;
  readonly receivedAt: string;
  readonly sequence: number;
  /** When what ended here began, if the tail shows it. */
  readonly startedAt?: string;
}

type Detail =
  | {
      readonly kind: "tool_call.finished";
      readonly phase: StoredPayload<"tool_call.finished">["phase"];
      /** Absent when the start is not in the tail: only the phase is known then. */
      readonly operation?: FileOperation;
      readonly toolName?: string;
      /** Distinct recorded paths, of every call when several were folded. */
      readonly paths: readonly string[];
      /** The start's one-line summary. */
      readonly summary?: string;
    }
  | { readonly kind: "session.started"; readonly title?: string }
  | { readonly kind: "session.prompt_submitted"; readonly promptLine?: string }
  | {
      readonly kind: "session.turn_failed";
      readonly reason?: StoredPayload<"session.turn_failed">["reason"];
    }
  | {
      readonly kind:
        | "session.ended"
        | "session.turn_ended"
        | "session.idle_prompt"
        | "activity.ended";
    }
  | {
      readonly kind: "request.opened" | "request.resolved" | "request.expired";
      readonly requestId: string;
      readonly requestKind?: StoredPayload<"request.opened">["kind"];
      readonly toolName?: string;
      /** True when the source guessed whose request it is. */
      readonly heuristic?: boolean;
      /** Its event came too late for anybody to be waiting on it. */
      readonly late?: boolean;
      readonly resolution?: StoredPayload<"request.resolved">["resolution"];
      readonly decision?: StoredPayload<"request.resolved">["decision"];
    }
  | { readonly kind: "agent.finished"; readonly outcome?: string; readonly summary?: string }
  | {
      readonly kind: "team.message";
      readonly to: string;
      readonly messageKind: StoredPayload<"team.message">["kind"];
    }
  | {
      readonly kind: "activity.started";
      readonly activity: StoredPayload<"activity.started">["activity"];
      readonly heuristic: boolean;
    }
  | {
      readonly kind: "test.result";
      readonly passed: number;
      readonly failed: number;
      readonly skipped: number;
    }
  | {
      readonly kind: "git.commit";
      readonly repo: string;
      readonly sha: string;
      readonly subject?: string;
      readonly files?: StoredPayload<"git.commit">["files"];
    }
  | {
      readonly kind: "git.ref_moved";
      readonly repo: string;
      readonly ref: string;
      readonly to: string;
    }
  | { readonly kind: "git.merge"; readonly repo: string; readonly sha: string };

export type Change = ChangeBase & Detail;

/** Which change is read last among those received together: the higher, the later. */
const SIGNIFICANCE: Partial<Record<Change["kind"], number>> = {
  "session.turn_failed": 6,
  "request.opened": 5,
  "request.resolved": 5,
  "request.expired": 5,
  "agent.finished": 4,
  "session.started": 3,
  "session.prompt_submitted": 3,
  "session.turn_ended": 3,
  "session.idle_prompt": 3,
  "session.ended": 3,
  "git.commit": 2,
  "git.ref_moved": 2,
  "git.merge": 2,
  "activity.started": 1,
  "activity.ended": 1,
};
const rank = (change: Change): number => SIGNIFICANCE[change.kind] ?? 0;

const OPERATIONS: ReadonlyMap<string, FileOperation> = new Map([
  ["Read", "read"],
  ["Edit", "edit"],
  ["MultiEdit", "edit"],
  ["NotebookEdit", "edit"],
  ["apply_patch", "edit"],
  ["Write", "write"],
  ["Grep", "search"],
  ["Glob", "search"],
]);
const operationOf = (toolName: string): FileOperation => OPERATIONS.get(toolName) ?? "other";

const FOLD_MS = 5000;

type Opened = StoredPayload<"request.opened"> & { receivedAt: string };

const present = <T extends object>(fields: T) =>
  Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined)) as {
    [K in keyof T]?: Exclude<T[K], undefined>;
  };

/** Two agents may use one call ID. */
const callKey = (e: StoredEnvelope, toolCallId: string) =>
  JSON.stringify([e.agentId ?? "", toolCallId]);

/**
 * One spelling per file, without `.` steps and doubled slashes. `..` stays: after a link it leads
 * elsewhere than it reads.
 */
const sameFile = (path: string) => path.replace(/\/(?:\.?\/)+/g, "/").replace(/^(?:\.\/)+/, "");

/** The paths, each file once in its first spelling. */
function distinct(paths: readonly string[]): string[] {
  const files = new Map<string, string>();
  for (const path of paths) if (!files.has(sameFile(path))) files.set(sameFile(path), path);
  return [...files.values()];
}

/** A field a later engine adds to a payload this build's types do not have yet. */
const optionalText = (payload: object, field: string): string | undefined => {
  const value = (payload as Record<string, unknown>)[field];
  return typeof value === "string" ? value : undefined;
};

/** What an activity marker says, to tell a repeat from a change. */
const markerOf = ({ payload }: StoredEnvelopeOf<"activity.started">): string =>
  JSON.stringify([payload.activity, payload.sourceValue, payload.heuristic ?? false]);

type Start = StoredEnvelopeOf<"tool_call.started">;
type Finish = StoredEnvelopeOf<"tool_call.finished">;

/**
 * Which start belongs to which completion, each way by sequence. A call ID may be used again, so
 * a completion takes the nearest start before it, once. A start that arrived late is paired only
 * when it is the one start and the one completion left over for that ID.
 */
function pairCalls(events: readonly StoredEnvelope[]) {
  const startOf = new Map<number, Start>();
  const finishOf = new Map<number, Finish>();
  const calls = new Map<string, { starts: Start[]; finishes: Finish[] }>();
  const pair = (start: Start, finish: Finish) => {
    startOf.set(finish.ingestSequence, start);
    finishOf.set(start.ingestSequence, finish);
  };
  const fits = (start: Start, finish: Finish) =>
    start.sessionId === undefined ||
    finish.sessionId === undefined ||
    start.sessionId === finish.sessionId;
  const inOrder = (start: Start, finish: Finish) =>
    compareTimestamps(start.occurredAt, finish.occurredAt) <= 0;
  for (const e of events) {
    if (e.type !== "tool_call.started" && e.type !== "tool_call.finished") continue;
    const key = callKey(e, e.payload.toolCallId);
    const call = calls.get(key) ?? { starts: [], finishes: [] };
    calls.set(key, call);
    if (e.type === "tool_call.started") {
      call.starts.push(e);
      continue;
    }
    // Received in order, a live pair is one even when the clock stepped back between. A completion
    // from a spool may be of an earlier call than the start before it.
    const at = call.starts.findLastIndex(
      (start) => fits(start, e) && (!e.late || inOrder(start, e)),
    );
    if (at === -1) call.finishes.push(e);
    else pair(call.starts.splice(at, 1)[0] as Start, e);
  }
  for (const { starts, finishes } of calls.values()) {
    const [start] = starts;
    const [finish] = finishes;
    if (starts.length !== 1 || finishes.length !== 1 || !start || !finish) continue;
    if (start.ingestSequence < finish.ingestSequence) continue;
    if (fits(start, finish) && inOrder(start, finish)) pair(start, finish);
  }
  return { startOf, finishOf };
}

type Completion = Extract<Change, { kind: "tool_call.finished" }>;

/** `next` folded into the changes before it: the latest completion, all paths, the first start. */
function fold(last: Completion, next: Completion): Completion {
  const { summary: _, ...first } = last;
  const { agentId, sessionId, eventId, receivedAt, sequence } = next;
  return {
    ...first,
    ...present({ agentId, sessionId }),
    eventId,
    receivedAt,
    sequence,
    paths: distinct([...last.paths, ...next.paths]),
  };
}

/** One change before folding. */
interface Step {
  readonly change: Change;
  /**
   * The completion this one follows with nothing between that ends a group, when that one can be
   * counted from. Folding still needs both to be close in time and next to each other in the list.
   */
  readonly follows?: Step;
  /** When the calls that started between the two were received as finished. */
  readonly awaited: readonly string[];
}

const within = (firstAt: number, receivedAt: string): boolean => {
  const since = Date.parse(receivedAt) - firstAt;
  return since >= 0 && since <= FOLD_MS;
};

/**
 * The changes in one project's events, given in sequence order, newest last. Sequence decides the
 * order; only among events received at the same time does significance reorder them.
 */
export const recentChanges = (events: readonly StoredEnvelope[]): readonly Change[] =>
  cityChanges([events]);

/**
 * The changes of several projects as one list, newest last, from each project's events in sequence
 * order: the next of each project is taken by receipt time, then project ID. File operations are
 * folded in that order, so another project's change between two ends their group.
 */
export function cityChanges(tails: readonly (readonly StoredEnvelope[])[]): readonly Change[] {
  const changes: Change[] = [];
  let before: Step | undefined;
  let firstAt = 0;
  for (const step of merge(tails.map(stepsOf))) {
    const { change, follows, awaited } = step;
    const last = changes.at(-1);
    if (
      follows !== undefined &&
      follows === before &&
      [change.receivedAt, ...awaited].every((at) => within(firstAt, at)) &&
      last?.kind === "tool_call.finished" &&
      change.kind === "tool_call.finished"
    ) {
      changes[changes.length - 1] = fold(last, change);
    } else {
      changes.push(change);
      firstAt = Date.parse(change.receivedAt);
    }
    before = step;
  }
  return bySignificance(changes);
}

/** Every change in one project's events, each on its own, in sequence order. */
function stepsOf(events: readonly StoredEnvelope[]): Step[] {
  const { startOf, finishOf } = pairCalls(events);
  const opened = new Map<string, Opened>();
  const markers = new Map<string, string>();
  const steps: Step[] = [];
  /** The latest file operation, while nothing has ended its group. */
  let group:
    | { step: Step; agentId: string; operation: FileOperation; awaited: string[] }
    | undefined;

  /** The operation of a completion that can be folded. */
  const foldable = (finish: Finish): FileOperation | undefined => {
    const start = startOf.get(finish.ingestSequence)?.payload;
    if (finish.payload.phase !== "succeeded" || !start?.filePaths?.length) return undefined;
    const operation = operationOf(start.toolName);
    return operation === "other" ? undefined : operation;
  };
  /** The completion that can join a group past this start. Any other start ends the group. */
  const joining = (e: Start, operation: FileOperation): Finish | undefined => {
    const finish = finishOf.get(e.ingestSequence);
    return finish && foldable(finish) === operation ? finish : undefined;
  };
  /**
   * Whether this call may belong to a group that began before the first event of a clipped tail:
   * it is close enough to the cut and nothing since has ended such a group.
   */
  const cut = (index: number, agentId: string, operation: FileOperation): boolean => {
    const first = events[0] as StoredEnvelope;
    if (first.ingestSequence === 1) return false;
    const firstAt = Date.parse(first.receivedAt);
    if (Date.parse((events[index] as StoredEnvelope).receivedAt) - firstAt > FOLD_MS) return false;
    let marker: string | undefined;
    return events.slice(0, index).every((e) => {
      if (e.agentId !== agentId) return false;
      if (e.type === "activity.started") {
        // The first may repeat one before the cut.
        const same = marker === undefined || marker === markerOf(e);
        marker = markerOf(e);
        return same;
      }
      if (e.type === "tool_call.started") {
        const finish = joining(e, operation);
        return finish !== undefined && within(firstAt, finish.receivedAt);
      }
      if (e.type !== "tool_call.finished" || e.payload.phase !== "succeeded") return false;
      return !startOf.has(e.ingestSequence) || foldable(e) === operation;
    });
  };

  events.forEach((e, index) => {
    const base: ChangeBase = {
      projectId: e.projectId,
      ...present({ agentId: e.agentId, sessionId: e.sessionId }),
      eventId: e.eventId,
      receivedAt: e.receivedAt,
      sequence: e.ingestSequence,
    };
    const add = (detail: Detail, startedAt?: string) => {
      group = undefined;
      steps.push({ change: { ...base, ...present({ startedAt }), ...detail }, awaited: [] });
    };
    const who = e.agentId ?? "";
    switch (e.type) {
      case "tool_call.started": {
        const finish = group?.agentId === who ? joining(e, group.operation) : undefined;
        if (finish) group?.awaited.push(finish.receivedAt);
        else group = undefined;
        break;
      }
      case "tool_call.finished": {
        const start = startOf.get(e.ingestSequence);
        const operation = start && operationOf(start.payload.toolName);
        const paths = distinct(start?.payload.filePaths ?? []);
        const detail = {
          kind: e.type,
          phase: e.payload.phase,
          paths,
          ...present({
            operation,
            toolName: start?.payload.toolName,
            summary: start?.payload.summary,
          }),
        };
        const folds = foldable(e);
        if (folds === undefined) {
          add(detail, start?.receivedAt);
          break;
        }
        const joined = group?.agentId === who && group.operation === folds ? group : undefined;
        const step: Step = {
          change: { ...base, ...present({ startedAt: start?.receivedAt }), ...detail },
          ...present({ follows: joined?.step }),
          awaited: joined?.awaited ?? [],
        };
        steps.push(step);
        group =
          joined || !cut(index, who, folds)
            ? { step, agentId: who, operation: folds, awaited: [] }
            : undefined;
        break;
      }
      case "activity.started": {
        const { activity, heuristic = false } = e.payload;
        const marker = markerOf(e);
        if (markers.get(who) === marker) {
          if (group?.agentId !== who) group = undefined;
          break;
        }
        markers.set(who, marker);
        add({ kind: e.type, activity, heuristic });
        break;
      }
      case "activity.ended":
        markers.delete(who);
        add({ kind: e.type });
        break;
      case "session.started":
        markers.delete(who);
        add({ kind: e.type, ...present({ title: optionalText(e.payload, "title") }) });
        break;
      case "session.prompt_submitted":
        markers.delete(who);
        add({
          kind: e.type,
          ...present({ promptLine: optionalText(e.payload, "promptLine") }),
        });
        break;
      case "session.turn_failed":
        markers.delete(who);
        add({ kind: e.type, ...present({ reason: e.payload.reason }) });
        break;
      case "session.ended":
      case "session.turn_ended":
      case "session.idle_prompt":
        markers.delete(who);
        add({ kind: e.type });
        break;
      case "request.opened": {
        const { requestId, kind, toolName, heuristic } = e.payload;
        opened.set(requestId, { ...e.payload, receivedAt: e.receivedAt });
        const late = e.late ? true : undefined;
        add({
          kind: e.type,
          requestId,
          requestKind: kind,
          ...present({ toolName, heuristic, late }),
        });
        break;
      }
      case "request.resolved":
      case "request.expired": {
        // One that only ends a hold is no news: the request still waits (M11.58).
        if (e.type === "request.expired" && e.payload.stillWaits !== undefined) break;
        const request = opened.get(e.payload.requestId);
        add(
          {
            kind: e.type,
            requestId: e.payload.requestId,
            ...present({
              requestKind: request?.kind,
              toolName: request?.toolName,
              heuristic: request?.heuristic,
            }),
            ...(e.type === "request.resolved"
              ? present({ resolution: e.payload.resolution, decision: e.payload.decision })
              : {}),
          },
          request?.receivedAt,
        );
        break;
      }
      case "agent.finished":
        add({
          kind: e.type,
          ...present({ outcome: e.payload.outcome, summary: e.payload.summary }),
        });
        break;
      case "team.message":
        add({ kind: e.type, to: e.payload.to, messageKind: e.payload.kind });
        break;
      case "test.result": {
        const { passed, failed, skipped } = e.payload;
        add({ kind: e.type, passed, failed, skipped });
        break;
      }
      case "git.commit": {
        const { repo, sha, subject, files } = e.payload;
        add({ kind: e.type, repo, sha, ...present({ subject, files }) });
        break;
      }
      case "git.ref_moved": {
        const { repo, ref, to } = e.payload;
        add({ kind: e.type, repo, ref, to });
        break;
      }
      case "git.merge":
        add({ kind: e.type, repo: e.payload.repo, sha: e.payload.sha });
        break;
      default:
        // Not news of its own, but it does end a group.
        group = undefined;
    }
  });

  return steps;
}

/** Orders each run of one project's changes received together, least significant first. */
function bySignificance(changes: readonly Change[]): Change[] {
  const sorted: Change[] = [];
  let run: Change[] = [];
  const flush = () => {
    sorted.push(...run.sort((a, b) => rank(a) - rank(b)));
    run = [];
  };
  for (const change of changes) {
    const first = run[0];
    const together =
      first?.projectId === change.projectId &&
      compareTimestamps(first.receivedAt, change.receivedAt) === 0;
    if (!together) flush();
    run.push(change);
  }
  flush();
  return sorted;
}

/** The lists as one, by receipt time, then project ID. Each keeps the order it came in. */
function merge(lists: readonly (readonly Step[])[]): readonly Step[] {
  const next = lists.map(() => 0);
  const merged: Step[] = [];
  for (;;) {
    let best: { list: number; step: Step } | undefined;
    for (const [list, steps] of lists.entries()) {
      const step = steps[next[list] as number];
      if (step === undefined) continue;
      const a = step.change;
      const b = best?.step.change;
      const order =
        b &&
        (compareTimestamps(a.receivedAt, b.receivedAt) || (a.projectId < b.projectId ? -1 : 1));
      if (order === undefined || order < 0) best = { list, step };
    }
    if (best === undefined) return merged;
    merged.push(best.step);
    next[best.list] = (next[best.list] as number) + 1;
  }
}
