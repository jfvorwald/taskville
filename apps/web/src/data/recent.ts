import { compareTimestamps, type StoredEnvelope, type StoredPayload } from "./domain.ts";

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

type Started = StoredPayload<"tool_call.started"> & { receivedAt: string; sessionId?: string };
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

/**
 * The changes in one project's events, given in sequence order, newest last. Sequence decides the
 * order; only among events received at the same time does significance reorder them.
 */
export function recentChanges(events: readonly StoredEnvelope[]): readonly Change[] {
  const starts = new Map<string, Started>();
  for (const e of events) {
    if (e.type !== "tool_call.started") continue;
    starts.set(callKey(e, e.payload.toolCallId), {
      ...e.payload,
      receivedAt: e.receivedAt,
      ...present({ sessionId: e.sessionId }),
    });
  }
  const startOf = (e: StoredEnvelope, toolCallId: string): Started | undefined => {
    const start = starts.get(callKey(e, toolCallId));
    const other = start?.sessionId && e.sessionId && start.sessionId !== e.sessionId;
    return other ? undefined : start;
  };
  const opened = new Map<string, Opened>();
  const markers = new Map<string, string>();
  const changes: Change[] = [];
  /** The file operations the last change folds, while nothing has ended the group. */
  let group: { agentId: string; operation: FileOperation; firstAt: number } | undefined;

  /** Whether `e` neither ends nor joins a group of one agent's operation. */
  const passes = (e: StoredEnvelope, agentId: string, operation: FileOperation): boolean => {
    if (e.agentId !== agentId) return false;
    if (e.type === "activity.started") return true;
    if (e.type === "tool_call.started") return operationOf(e.payload.toolName) === operation;
    if (e.type !== "tool_call.finished" || e.payload.phase !== "succeeded") return false;
    const start = startOf(e, e.payload.toolCallId);
    return start === undefined || operationOf(start.toolName) === operation;
  };
  /**
   * Whether this call may belong to a group that began before the first event of a clipped tail:
   * it is close enough to the cut and nothing since has ended such a group.
   */
  const cut = (index: number, agentId: string, operation: FileOperation): boolean => {
    const first = events[0] as StoredEnvelope;
    if (first.ingestSequence === 1) return false;
    const at = Date.parse((events[index] as StoredEnvelope).receivedAt);
    if (at - Date.parse(first.receivedAt) > FOLD_MS) return false;
    return events.slice(0, index).every((e) => passes(e, agentId, operation));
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
      changes.push({ ...base, ...present({ startedAt }), ...detail });
    };
    const who = e.agentId ?? "";
    switch (e.type) {
      case "tool_call.started": {
        const operation = operationOf(e.payload.toolName);
        if (group && (group.agentId !== who || group.operation !== operation)) group = undefined;
        break;
      }
      case "tool_call.finished": {
        const start = startOf(e, e.payload.toolCallId);
        const operation = start && operationOf(start.toolName);
        const paths = distinct(start?.filePaths ?? []);
        const detail = {
          kind: e.type,
          phase: e.payload.phase,
          paths,
          ...present({ operation, toolName: start?.toolName, summary: start?.summary }),
        };
        const foldable =
          e.payload.phase === "succeeded" &&
          operation !== undefined &&
          operation !== "other" &&
          paths.length > 0;
        if (!foldable) {
          add(detail, start?.receivedAt);
          break;
        }
        const at = Date.parse(e.receivedAt);
        const last = changes.at(-1);
        if (
          group?.agentId === who &&
          group.operation === operation &&
          at >= group.firstAt &&
          at - group.firstAt <= FOLD_MS &&
          last?.kind === "tool_call.finished"
        ) {
          const { summary: _, ...first } = last;
          changes[changes.length - 1] = {
            ...first,
            ...base,
            paths: distinct([...last.paths, ...paths]),
          };
          break;
        }
        const whole = !cut(index, who, operation);
        add(detail, start?.receivedAt);
        if (whole) group = { agentId: who, operation, firstAt: at };
        break;
      }
      case "activity.started": {
        const { activity, sourceValue, heuristic = false } = e.payload;
        const marker = JSON.stringify([activity, sourceValue, heuristic]);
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
        add({ kind: e.type, requestId, requestKind: kind, ...present({ toolName, heuristic }) });
        break;
      }
      case "request.resolved":
      case "request.expired": {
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

  return bySignificance(changes);
}

/** Orders each run of changes received together, least significant first. */
function bySignificance(changes: readonly Change[]): Change[] {
  const sorted: Change[] = [];
  let run: Change[] = [];
  const flush = () => {
    sorted.push(...run.sort((a, b) => rank(a) - rank(b)));
    run = [];
  };
  for (const change of changes) {
    const first = run[0];
    if (first && compareTimestamps(first.receivedAt, change.receivedAt) !== 0) flush();
    run.push(change);
  }
  flush();
  return sorted;
}

/**
 * Several projects' changes as one list, newest last: the next of each list is taken by receipt
 * time, then project ID. Each project keeps the order it came in.
 */
export function mergeChanges(lists: readonly (readonly Change[])[]): readonly Change[] {
  const next = lists.map(() => 0);
  const merged: Change[] = [];
  for (;;) {
    let best: { list: number; change: Change } | undefined;
    for (const [list, changes] of lists.entries()) {
      const change = changes[next[list] as number];
      if (change === undefined) continue;
      if (
        best === undefined ||
        (compareTimestamps(change.receivedAt, best.change.receivedAt) ||
          (change.projectId < best.change.projectId ? -1 : 1)) < 0
      ) {
        best = { list, change };
      }
    }
    if (best === undefined) return merged;
    merged.push(best.change);
    next[best.list] = (next[best.list] as number) + 1;
  }
}
