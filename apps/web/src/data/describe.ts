import type { Activity } from "../../../../packages/protocol/src/index.ts";
import { INPUT_PREVIEW_MAX_CHARS } from "../../../../packages/protocol/src/index.ts";
import type { ScopedAgent } from "./cityTypes.ts";
import {
  type Attention,
  compareTimestamps,
  type PendingRequest,
  presenceIndex,
  type Session,
  SILENT_THRESHOLD_MS,
  type ToolCall,
} from "./domain.ts";
import { type Identities, localTime, namedAs } from "./identity.ts";
import { fileSuffix, localQuote, shownName } from "./privacy.ts";
import type { Change, FileOperation } from "./recent.ts";

// The words for an agent and for a recent change (design "Recorded words"), shared by the label,
// the inspector, the list and the screen reader. Pure: time, time zone and privacy are options.
// Privacy is applied here, so no string that leaves this module needs hiding afterwards.

export interface DescriptionOptions {
  /** The live or replay clock. */
  readonly now: number;
  readonly timeZone: string;
  readonly privacy: boolean;
  /** `identify` over every local agent. Without it names have no suffix and no number. */
  readonly identities?: Identities;
  /** The name of the project the agent or change belongs to. */
  readonly projectName?: string;
  /** The attention records of that project; only silence is read from them. */
  readonly attention?: readonly Attention[];
  /** The title of a task recorded as assigned to the agent. */
  readonly task?: string;
  /** Why the failed turn failed, from its event. */
  readonly failureReason?: string;
  /** Other files in view, which a file's short name must not be confused with. */
  readonly knownPaths?: readonly string[];
  /** When the agent's latest request opened, answered or not. */
  readonly askedAt?: string;
  /** That request's ingest sequence, where it was recorded. */
  readonly askedSeq?: number;
  /** The ingest sequence of each finished call whose finish is at hand, by call id. */
  readonly finishSeqs?: ReadonlyMap<string, number>;
  /** Every session the agent owns. Without it only `ScopedAgent.session` is known. */
  readonly sessions?: readonly Session[];
}

export type DescriptionState =
  | "needs_you"
  | "finished"
  | "failed"
  | "trouble"
  | "waiting"
  | "idle"
  | "working"
  /** The last action of this turn. It is not current work. */
  | "last"
  | "unknown";

export interface Description {
  readonly state: DescriptionState;
  readonly name: string;
  /** What it needs or does, with at most one quoted line. */
  readonly line: string;
  /** Whether anything in `line` was inferred. */
  readonly guessed: boolean;
  /** `line` says a call failed. */
  readonly failed?: true;
  readonly private?: true;
  readonly project?: string;
  /** A second ambient line, only when `line` names no object and quotes nothing. */
  readonly context?: string;
  /** For details: the quoted command behind an inferred activity. */
  readonly command?: string;
  readonly asked?: string;
  readonly title?: string;
  readonly task?: string;
  readonly parent?: string;
  readonly folder?: string;
  /** Local start time. */
  readonly started?: string;
  readonly waitedMs?: number;
  readonly moreRequests?: number;
}

const ACTIVITY_TEXT: Record<Activity, string> = {
  idle: "Idle",
  implementing: "Implementing",
  testing: "Testing",
  reviewing: "Reviewing",
  researching: "Researching",
  documenting: "Documenting",
  dispatching: "Dispatching",
  handing_off: "Handing off",
  waiting: "Waiting",
  unknown: "Unknown",
};

/** An activity in words. An inferred one says so. */
export function activityWords(activity: Activity, inferred: boolean): string {
  if (!inferred || activity === "unknown") return ACTIVITY_TEXT[activity];
  return activity === "testing"
    ? "Possibly running tests"
    : `Possibly ${ACTIVITY_TEXT[activity].toLowerCase()}`;
}

type Category = FileOperation | "command";
const CATEGORIES: ReadonlyMap<string, Category> = new Map([
  ["Read", "read"],
  ["Edit", "edit"],
  ["MultiEdit", "edit"],
  ["NotebookEdit", "edit"],
  ["apply_patch", "edit"],
  ["Write", "write"],
  ["Grep", "search"],
  ["Glob", "search"],
  ["Bash", "command"],
  ["PowerShell", "command"],
  ["shell", "command"],
]);
const categoryOf = (toolName: string | undefined): Category =>
  CATEGORIES.get(toolName ?? "") ?? "other";

/** Present, past and imperative of the operations on files. */
const VERBS = {
  read: ["Reading", "Read", "Read"],
  edit: ["Editing", "Edited", "Edit"],
  write: ["Writing", "Wrote", "Write"],
  search: ["Searching", "Searched", "Search"],
} as const;

const count = (n: number, noun: string): string => (n === 1 ? `a ${noun}` : `${n} ${noun}s`);

/** What a finished call did, as far as its phase says. A returned call reports no outcome. */
function outcome(
  call: {
    readonly phase: string;
    readonly category: Category;
    readonly paths: readonly string[];
    readonly summary?: string | undefined;
  },
  options: DescriptionOptions,
): string {
  const { phase, category, paths } = call;
  const noun = category === "command" ? "Command" : "Tool";
  if (phase === "returned") return `${noun} returned`;
  if (category === "other" || category === "command") {
    return `${noun} ${phase === "failed" ? "failed" : "finished"}`;
  }
  const [, past, imperative] = VERBS[category];
  const [path] = paths;
  const object = (): string => {
    if (options.privacy) return path === undefined ? "" : count(paths.length, "file");
    if (paths.length > 1) return `${paths.length} files`;
    if (path !== undefined) return fileSuffix(path, options.knownPaths ?? []);
    return category === "search" ? (localQuote(call.summary) ?? "") : "a file";
  };
  const what = object();
  if (phase === "failed") {
    return path === undefined || options.privacy
      ? `${imperative} failed`
      : `${imperative} failed · ${what}`;
  }
  return what === "" ? past : `${past} ${what}`;
}

interface Doing {
  readonly state: DescriptionState;
  readonly line: string;
  readonly guessed?: boolean;
  /** `line` names what is worked on, or quotes it. */
  readonly object?: boolean;
  readonly context?: string | undefined;
  readonly command?: string | undefined;
  readonly waitedMs?: number;
  readonly moreRequests?: number | undefined;
  readonly failed?: boolean;
}

/**
 * The Codex hook mapping records the command itself; its request IDs say it did (`requestIdFor` in
 * adapters/src/codex). Every other preview is structured input, and one that does not parse is
 * clipped or unknown.
 */
const PLAIN_COMMAND_ID = "codex:request:";

/** A command or file from input that is complete and of a known shape. */
function requestInput(request: PendingRequest, options: DescriptionOptions): string | undefined {
  const { id, kind, toolName, inputPreview } = request;
  if (kind !== "permission" || inputPreview === undefined) return undefined;
  if (Array.from(inputPreview).length >= INPUT_PREVIEW_MAX_CHARS) return undefined;
  const plain = id.startsWith(PLAIN_COMMAND_ID);
  let input: Record<string, unknown> | undefined;
  try {
    const parsed: unknown = plain ? undefined : JSON.parse(inputPreview);
    if (typeof parsed === "object" && parsed !== null) input = parsed as Record<string, unknown>;
  } catch {
    // Clipped.
  }
  const field = (name: string) => (typeof input?.[name] === "string" ? input[name] : undefined);
  const category = categoryOf(toolName);
  if (category === "command") {
    const command = localQuote(plain ? inputPreview : field("command"));
    return command === undefined ? undefined : `Run ${command}`;
  }
  if (category === "other" || category === "search") return undefined;
  const path = field("file_path") ?? field("notebook_path");
  return path === undefined
    ? undefined
    : `${VERBS[category][2]} ${fileSuffix(path, options.knownPaths ?? [])}`;
}

function asking(agent: ScopedAgent, options: DescriptionOptions): Doing {
  const [first] = [...agent.requests].sort(
    (a, b) => compareTimestamps(a.openedAt, b.openedAt) || (a.id < b.id ? -1 : 1),
  ) as [PendingRequest];
  const need = first.kind === "permission" ? "Permission needed" : "Answer needed";
  const line = options.privacy
    ? need
    : `${need} · ${requestInput(first, options) ?? "Input unknown"}`;
  const guessed = first.heuristic === true;
  return {
    state: "needs_you",
    line: guessed ? `Possibly needs you · ${line}` : line,
    guessed,
    object: true,
    waitedMs: Math.max(0, options.now - Date.parse(first.openedAt)),
    moreRequests: agent.requests.length > 1 ? agent.requests.length - 1 : undefined,
  };
}

const failureWords = (reason: string | undefined, privacy: boolean): string => {
  if (reason === "interrupted") return "Turn failed · interrupted";
  const why = privacy ? undefined : localQuote(reason);
  return why === undefined ? "Turn failed" : `Turn failed · ${why}`;
};

/**
 * Whether the testing activity came with this call: a hook records both at one instant. Where
 * another command of the session started at that instant too, nothing says which it was.
 */
function testing({ activity, tools }: ScopedAgent, call: ToolCall): boolean {
  if (activity?.activity !== "testing") return false;
  const cameWith = (c: ToolCall) =>
    c.startedAt !== undefined &&
    compareTimestamps(activity.since, c.startedAt) === 0 &&
    (activity.sessionId === undefined || activity.sessionId === c.sessionId);
  return (
    cameWith(call) &&
    !tools.some((c) => c.id !== call.id && categoryOf(c.toolName) === "command" && cameWith(c))
  );
}

function running(call: ToolCall, agent: ScopedAgent, options: DescriptionOptions): Doing {
  const { privacy } = options;
  const category = categoryOf(call.toolName);
  const inferred = agent.activity?.heuristic === true;
  const quote = privacy ? undefined : localQuote(call.summary);
  const working = { state: "working" as const };
  const [path] = call.filePaths;
  if (category !== "command" && category !== "other") {
    const [verb] = VERBS[category];
    if (path !== undefined) {
      const more = call.filePaths.length - 1;
      const named = privacy
        ? count(call.filePaths.length, "file")
        : `${fileSuffix(path, [...(options.knownPaths ?? []), ...call.filePaths])}${
            more === 0 ? "" : ` and ${more} more file${more === 1 ? "" : "s"}`
          }`;
      return { ...working, line: `${verb} ${named}`, object: true };
    }
    if (category !== "search") return { ...working, line: `${verb} a file` };
    return { ...working, line: quote ? `${verb} ${quote}` : verb, object: quote !== undefined };
  }
  if (category === "command" && testing(agent, call)) {
    const line = activityWords("testing", inferred);
    return { ...working, line, guessed: inferred, command: quote };
  }
  if (category === "command") {
    return {
      ...working,
      line: quote ? `Running ${quote}` : "Running a command",
      object: quote !== undefined,
    };
  }
  const tool = privacy ? undefined : shownName(call.toolName, 32);
  const line = tool === undefined ? "Using a tool" : `Using ${tool}`;
  return { ...working, line: quote ? `${line} · ${quote}` : line, object: quote !== undefined };
}

/**
 * Whether the call finished after the latest request opened. At one instant only the recorded
 * order says; without it the call is taken to be the earlier one.
 */
function finishedSince(call: ToolCall, options: DescriptionOptions): boolean {
  const { askedAt, askedSeq, finishSeqs } = options;
  if (askedAt === undefined) return true;
  const order = compareTimestamps(call.finishedAt as string, askedAt);
  if (order !== 0 || askedSeq === undefined) return order > 0;
  // A call first heard of after the request finished after it, too.
  return call.startSeq > askedSeq || (finishSeqs?.get(call.id) ?? 0) > askedSeq;
}

/** The latest call that finished since the turn, the session or a request last moved on. */
function lastCall(
  { agent, session, tools }: ScopedAgent,
  options: DescriptionOptions,
): ToolCall | undefined {
  const boundaries = [
    session?.promptAt,
    session?.lastTurnEventAt,
    session?.reopenedAt,
    agent.lastTurnAt,
  ].filter((at) => at !== undefined);
  return tools
    .filter(
      (c) =>
        c.phase !== "running" &&
        // No result was recorded for it.
        c.phase !== "unfinished" &&
        c.finishedAt !== undefined &&
        finishedSince(c, options) &&
        boundaries.every((at) => compareTimestamps(c.finishedAt as string, at) >= 0),
    )
    .sort((a, b) => compareTimestamps(a.finishedAt as string, b.finishedAt as string))
    .at(-1);
}

const presenceOf = (
  { agentId, agent, session, activity, tools }: ScopedAgent,
  sessions: readonly Session[] = session === undefined ? [] : [session],
) =>
  presenceIndex({
    agents: { [agentId]: agent },
    // Every session: a tool running in a second one outlasts a wait in the first.
    sessions: Object.fromEntries(sessions.map((s) => [s.id, s])),
    activity: { [agentId]: activity },
    toolCalls: Object.fromEntries(tools.map((call) => [call.id, call])),
  }).presence(agentId);

/** The main state, in the design's order: request, closure, failure, waiting, work, Unknown. */
function doing(scoped: ScopedAgent, options: DescriptionOptions): Doing {
  const { agent, agentId, activity, tools, requests } = scoped;
  if (requests.length > 0) return asking(scoped, options);
  const presence = presenceOf(scoped, options.sessions);
  if (agent.finishedAt !== undefined || scoped.closed === true || presence === "closed") {
    return {
      state: "finished",
      line: agent.kind === "subagent" ? "Helper returned" : "Finished",
      object: true,
      context: options.privacy ? undefined : localQuote(agent.resultSummary),
    };
  }
  if (presence === "failed") {
    const line = failureWords(options.failureReason, options.privacy);
    return { state: "failed", line, object: true };
  }
  // The selector's threshold for trouble.
  if (agent.consecutiveToolFailures >= 3) {
    return { state: "trouble", line: "Trouble: tool failures", object: true };
  }
  if (presence === "waiting" || presence === "idle") {
    const guessed = activity?.activity === presence && activity.heuristic;
    return { state: presence, line: activityWords(presence, guessed), guessed, object: true };
  }
  const silent = options.attention?.some((r) => r.agentId === agentId && r.kind === "silent");
  const quietMs = options.now - Date.parse(agent.lastSeenAt);
  if (silent === true && quietMs > SILENT_THRESHOLD_MS) {
    const line = `Possibly gone quiet · ${Math.floor(quietMs / 60_000)} min`;
    return { state: "trouble", line, guessed: true, object: true };
  }
  const current = tools
    .filter((call) => call.phase === "running")
    .sort((a, b) => a.startSeq - b.startSeq)
    .at(-1);
  if (current !== undefined) return running(current, scoped, options);
  const last = lastCall(scoped, options);
  if (last !== undefined) {
    const category = categoryOf(last.toolName);
    const line = outcome(
      { phase: last.phase, category, paths: last.filePaths, summary: last.summary },
      options,
    );
    return { state: "last", line, object: true, failed: last.phase === "failed" };
  }
  if (presence === "working" && activity !== undefined) {
    const line = activityWords(activity.activity, activity.heuristic);
    return { state: "working", line, guessed: activity.heuristic };
  }
  return { state: "unknown", line: "Unknown" };
}

const present = <T extends object>(fields: T) =>
  Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined)) as {
    [K in keyof T]?: Exclude<T[K], undefined>;
  };

export function describeAgent(agent: ScopedAgent, options: DescriptionOptions): Description {
  const { agent: record, session } = agent;
  const { privacy, identities } = options;
  const helper = record.kind === "subagent";
  const nameOf = (key: string, quoting: boolean, fallback?: string): string | undefined => {
    const identity = identities?.get(key);
    if (identity === undefined) return fallback;
    return privacy ? `${identity.role} ${identity.number}` : namedAs(identity, quoting);
  };
  const role = helper ? "Helper" : "Session";
  const identity = identities?.get(agent.key);
  const { state, line, guessed, failed, object, context, command, waitedMs, moreRequests } = doing(
    agent,
    options,
  );
  // The user's words are never a helper's, a request's or an assignment.
  const asked = privacy || helper ? undefined : localQuote(session?.promptLine);
  // Beside the work only while their turn lasts. A prompt is a turn event itself.
  const turnOver =
    session?.promptAt !== undefined &&
    session.lastTurnEventAt !== undefined &&
    compareTimestamps(session.lastTurnEventAt, session.promptAt) > 0;
  const unnamed = !object && command === undefined;
  const second =
    context ??
    (asked !== undefined && !turnOver && !object && (unnamed || command !== undefined)
      ? `You asked ${asked}`
      : undefined);
  const quoting = `${line} ${second ?? ""}`.includes("“");
  const name = nameOf(
    agent.key,
    quoting,
    privacy ? role : (shownName(record.displayName) ?? "Unknown"),
  ) as string;
  return {
    state,
    name,
    line,
    guessed: guessed === true,
    ...(failed === true ? { failed } : {}),
    ...(privacy ? { private: true as const } : {}),
    ...present({
      project: privacy
        ? identity && `Project ${identity.projectNumber}`
        : shownName(options.projectName, 48),
      context: second,
      command,
      asked: asked === undefined ? undefined : `You asked ${asked}`,
      title: privacy ? undefined : localQuote(session?.title),
      task: privacy ? undefined : localQuote(options.task),
      parent:
        record.parentAgentId === undefined
          ? undefined
          : (() => {
              const key = JSON.stringify([agent.projectId, record.parentAgentId]);
              const parent = nameOf(key, quoting || name.includes("“"));
              return parent === undefined ? undefined : `Helper of ${parent}`;
            })(),
      folder:
        privacy || session?.workingDirectory === undefined
          ? undefined
          : shownName(session.workingDirectory, 200),
      started:
        session?.startedAt === undefined
          ? undefined
          : localTime(session.startedAt, options.timeZone, true),
      waitedMs,
      moreRequests,
    }),
  };
}

/** The age of a change, never negative. */
function age(now: number, receivedAt: string): string {
  const seconds = Math.max(0, Math.floor((now - Date.parse(receivedAt)) / 1000));
  if (seconds < 60) return `${seconds}s ago`;
  return seconds < 3600 ? `${Math.floor(seconds / 60)}m ago` : `${Math.floor(seconds / 3600)}h ago`;
}

const joined = (...parts: (string | undefined)[]): string =>
  parts.filter((part) => part !== undefined && part !== "").join(" · ");

function happened(change: Change, options: DescriptionOptions): string {
  const { privacy } = options;
  const quote = (text: string | undefined) => (privacy ? undefined : localQuote(text));
  switch (change.kind) {
    case "tool_call.finished": {
      const category =
        categoryOf(change.toolName) === "command" ? "command" : (change.operation ?? "other");
      const { phase, paths, summary } = change;
      return outcome({ phase, category, paths, summary }, options);
    }
    case "session.started":
      return joined("Session started", privacy ? undefined : localQuote(change.title));
    case "session.prompt_submitted": {
      const asked = privacy ? undefined : localQuote(change.promptLine);
      return asked === undefined ? "New prompt" : `You asked ${asked}`;
    }
    case "session.turn_failed":
      return failureWords(change.reason?.text, privacy);
    case "session.turn_ended":
      return "Turn ended";
    case "session.idle_prompt":
      return "Waiting";
    case "session.ended":
      return "Session ended";
    case "activity.ended":
      return "Activity ended";
    case "activity.started":
      return activityWords(change.activity, change.heuristic);
    case "request.opened":
      return change.requestKind === "permission" ? "Permission needed" : "Answer needed";
    case "request.resolved":
      // Sent from here, and not yet confirmed by what the agent did (decision #116 D4).
      if (change.resolution === "answered_here") return "Sent, unconfirmed";
      if (change.decision === "allow") return "Permission allowed";
      return change.decision === "deny" ? "Permission denied" : "Request answered";
    case "request.expired":
      return "Request expired";
    case "agent.finished": {
      const who = options.identities?.get(JSON.stringify([change.projectId, change.agentId]));
      const done = who?.role === "Helper" ? "Helper returned" : "Finished";
      return joined(done, quote(change.summary));
    }
    case "team.message": {
      if (privacy) return "Message to an agent";
      const to = options.identities?.get(JSON.stringify([change.projectId, change.to]));
      return `Message to ${to ? namedAs(to) : (shownName(change.to) ?? "an agent")}`;
    }
    case "test.result": {
      const skipped = change.skipped === 0 ? "" : `, ${change.skipped} skipped`;
      return `Tests · ${change.passed} passed, ${change.failed} failed${skipped}`;
    }
    case "git.commit":
      return privacy
        ? "Commit"
        : joined(`Commit ${change.sha.slice(0, 7)}`, localQuote(change.subject));
    case "git.merge":
      return privacy ? "Merge" : `Merge ${change.sha.slice(0, 7)}`;
    case "git.ref_moved":
      return joined("Ref moved", privacy ? undefined : shownName(change.ref, 48));
  }
}

/** One line about one change: project, who, what and how long ago. Git is credited to nobody. */
export function describeChange(change: Change, options: DescriptionOptions): string {
  const { privacy, identities } = options;
  const project = (): string | undefined => {
    if (!privacy) return shownName(options.projectName, 48);
    const known = [...(identities?.values() ?? [])].find((i) => i.projectId === change.projectId);
    return known === undefined ? "Project" : `Project ${known.projectNumber}`;
  };
  const what = happened(change, options);
  const who = (): string | undefined => {
    if (change.agentId === undefined || change.kind.startsWith("git.")) return undefined;
    const identity = identities?.get(JSON.stringify([change.projectId, change.agentId]));
    const name =
      identity === undefined
        ? "Unknown"
        : privacy
          ? `${identity.role} ${identity.number}`
          : namedAs(identity, what.includes("“"));
    return "heuristic" in change && change.heuristic === true && change.kind.startsWith("request.")
      ? `Possibly ${name}`
      : name;
  };
  return joined(project(), who(), what, age(options.now, change.receivedAt));
}

/** The shortest time an ambient sentence stays before the next one may replace it. */
export const PAINT_MS = 650;

export interface Painted {
  readonly description: Description;
  /** When the sentence shown was first painted. */
  readonly at: number;
  /** Set while a newer sentence waits: paint again then, with the latest one. */
  readonly dueAt?: number;
}

const INTERRUPTS: ReadonlySet<DescriptionState> = new Set([
  "needs_you",
  "finished",
  "failed",
  "trouble",
]);

/**
 * What the ambient surfaces show at `now` (design "Between quick calls"). A new sentence is painted
 * at most once every `PAINT_MS`, so a call that starts and finishes inside that shows only its
 * outcome. A decision, a failure, a closure and a privacy change do not wait, and "Unknown", which
 * is no work sentence, holds nothing back.
 */
export function paceDescription(
  painted: Painted | undefined,
  next: Description,
  now: number,
): Painted {
  if (painted === undefined) return { description: next, at: now };
  const shown = painted.description;
  if (shown.line === next.line && shown.context === next.context) {
    return { description: next, at: painted.at };
  }
  const urgent =
    shown.private !== next.private ||
    shown.state === "needs_you" ||
    shown.state === "unknown" ||
    next.failed === true ||
    INTERRUPTS.has(next.state);
  if (urgent || now - painted.at >= PAINT_MS) return { description: next, at: now };
  return { description: shown, at: painted.at, dueAt: painted.at + PAINT_MS };
}
