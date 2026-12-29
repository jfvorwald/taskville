import { testRunOf } from "../../../../packages/adapters/src/claude-code/core/activity.ts";
import { localLine } from "../../../../packages/adapters/src/redact/context.ts";
import type { Activity } from "../../../../packages/protocol/src/index.ts";
import { INPUT_PREVIEW_MAX_CHARS } from "../../../../packages/protocol/src/index.ts";
import { type Surface, withholds } from "./capabilities.ts";
import type { Untold } from "./citySource.ts";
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
import { type Identities, localTime, namedAs, projectNumber } from "./identity.ts";
import { fileSuffix, localQuote, shownName } from "./privacy.ts";
import type { Change, FileOperation } from "./recent.ts";

// The words for an agent and for a recent change (design "Recorded words"), shared by the label,
// the inspector, the list and the screen reader. Pure: time, time zone and privacy are options.
// Privacy is applied here, so no string that leaves this module needs hiding afterwards.

/** What a call's wording reads of it, from the state or from its start event. */
type CalledWith = Pick<ToolCall, "filePaths"> & {
  readonly toolName?: ToolCall["toolName"] | undefined;
  readonly summary?: string | undefined;
  readonly testRun?: boolean | undefined;
};

export interface DescriptionOptions {
  /** The live or replay clock. */
  readonly now: number;
  readonly timeZone: string;
  readonly privacy: boolean;
  /** A watch is told names and kinds of work, never recorded text or paths. */
  readonly surface: Surface;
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
  /** The call an activity marker of the change stands for, to name what it is doing. */
  readonly call?: CalledWith | undefined;
  /** Every session the agent owns. Without it only `ScopedAgent.session` is known. */
  readonly sessions?: readonly Session[];
  /** A teammate's lead, by the agent panel's family rule. Absent where none is recorded. */
  readonly leadAgentId?: string;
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
  /** What a request asks to run or change, where `line` is the need and then this, unguessed. */
  readonly input?: string;
  /** What ends `line` where the recorded input names no operation. */
  readonly unread?: string;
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
  readonly input?: string | undefined;
  readonly unread?: string | undefined;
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
 * adapters/src/codex). So does the demo, for Bash (`nextId("req")` in demo/src/scenario.ts). Every
 * other preview is structured input, and one that does not parse is clipped or unknown.
 */
const PLAIN_COMMAND_ID = "codex:request:";
const DEMO_REQUEST_ID = /^d-?\d+b?-r[0-9a-z]+-req\d+$/;
export const recordsPlainCommand = (requestId: string, toolName: string | undefined): boolean =>
  requestId.startsWith(PLAIN_COMMAND_ID) ||
  (toolName === "Bash" && DEMO_REQUEST_ID.test(requestId));

const PATCH_HEADER = /^\*\*\* (Add|Update|Delete) File: (.+)$/;
/** In the order they are said: what is lost comes first, where a card cuts nothing off. */
const PATCH_VERBS = ["delete", "edit", "write"] as const;

/**
 * What a complete Codex patch does to which files. It never says less than the patch does: one with
 * a line it cannot place, or with something masked, which may have been a header, says nothing. So
 * does one with a move: Codex writes the new file and then removes the old, so if both paths lead
 * to one file it is gone, and no short line says that.
 */
function patchInput(patch: string | undefined, known: readonly string[]): string | undefined {
  const lines = patch?.trim().split(/\r?\n/) ?? [];
  if (lines.shift() !== "*** Begin Patch" || lines.pop() !== "*** End Patch") return undefined;
  const files: { verb: (typeof PATCH_VERBS)[number]; path: string }[] = [];
  let hunk = false;
  for (const line of lines) {
    if (line.includes("[REDACTED:")) return undefined;
    // A hunk's mark with nothing under it.
    if (hunk && /^(?:\*\*\* |@@)/u.test(line)) return undefined;
    hunk = line.startsWith("@@");
    const [, header, path = ""] = PATCH_HEADER.exec(line) ?? [];
    const file = files.at(-1);
    if (header !== undefined) {
      const verb = header === "Add" ? "write" : header === "Delete" ? "delete" : "edit";
      files.push({ verb, path: path.replace(/^(?:\.\/+)+/u, "") });
    } else if (file?.verb === "write") {
      if (!line.startsWith("+")) return undefined;
    } else if (file === undefined || file.verb === "delete") return undefined;
    // A space before the stars may be Codex's own leniency or a line of the file.
    else if (line !== "*** End of File" && !/^(?:$|@@|[+-]| (?!\s*\*\*\* ))/u.test(line)) {
      return undefined;
    }
  }
  if (hunk) return undefined;
  const all = [...known, ...files.map(({ path }) => path)];
  const name = (path: string) => fileSuffix(path, all);
  const said = PATCH_VERBS.flatMap((verb) => {
    const those = files.filter((file) => file.verb === verb);
    const [first] = those;
    if (first === undefined) return [];
    const distinct = new Set(those.map(({ path }) => path)).size;
    return distinct > 1 ? `${verb} ${distinct} files` : `${verb} ${name(first.path)}`;
  });
  const line = said.join(", ");
  return line === "" ? undefined : `${line.charAt(0).toUpperCase()}${line.slice(1)}`;
}

/** The engine's mark for a value it masked. */
export const MASKED = "[REDACTED:";

/** A preview at the engine's cap may have been cut anywhere. */
const clipped = (preview: string): boolean => Array.from(preview).length >= INPUT_PREVIEW_MAX_CHARS;

const SHORT_MAX = 40;

/** A value that may be said whole beside a tool's name: short, one line, and safe as a command is. */
const short = (value: string | undefined): string | undefined =>
  value !== undefined && Array.from(value).length <= SHORT_MAX && localLine(value) === value
    ? value
    : undefined;

function host(url: string | undefined): string | undefined {
  try {
    const { protocol, host: named } = new URL(url ?? "");
    return protocol === "http:" || protocol === "https:" ? short(named) : undefined;
  } catch {
    return undefined;
  }
}

/** What a fetch, a search or a skill is after, where all of it can be said. */
function toolObject(
  toolName: string | undefined,
  field: (name: string) => string | undefined,
): string | undefined {
  if (toolName === "WebFetch") {
    const to = host(field("url"));
    return to === undefined ? undefined : `WebFetch ${to}`;
  }
  const name = toolName === "WebSearch" ? "query" : toolName === "Skill" ? "skill" : undefined;
  const said = name === undefined ? undefined : short(field(name));
  return said === undefined ? undefined : `${toolName} “${said}”`;
}

/** An MCP tool as its server and its name there, any other by its own name. */
function toolWords(toolName: string): string | undefined {
  const [, server, tool] = /^mcp__(.+?)__(.+)$/su.exec(toolName) ?? [];
  if (server === undefined) return shownName(toolName, 32);
  const [at, what] = [shownName(server), shownName(tool, 32)];
  return at === undefined || what === undefined ? undefined : `${at}: ${what}`;
}

/**
 * The tool of a permission request whose input names no operation, and in as few words as will do
 * why nothing of that input is said: it is too long, part of it is masked, or it is not shown.
 */
function toolOnly({ id, kind, toolName, inputPreview }: PendingRequest): string | undefined {
  const tool = kind === "permission" && toolName !== undefined ? toolWords(toolName) : undefined;
  if (tool === undefined || inputPreview === undefined) return tool;
  const command = categoryOf(toolName) === "command";
  if (clipped(inputPreview)) return `${tool}, long ${command ? "command" : "input"}`;
  if (inputPreview.includes(MASKED)) return `${tool}, part masked`;
  const held =
    command &&
    (recordsPlainCommand(id, toolName) || parsedInput(inputPreview)?.command !== undefined);
  return held ? `${tool}, command not shown` : tool;
}

function parsedInput(preview: string): Record<string, unknown> | undefined {
  try {
    const parsed: unknown = JSON.parse(preview);
    return typeof parsed === "object" && parsed !== null
      ? (parsed as Record<string, unknown>)
      : undefined;
  } catch {
    // Clipped.
    return undefined;
  }
}

/** A command or file from input that is complete and of a known shape. */
function requestInput(request: PendingRequest, options: DescriptionOptions): string | undefined {
  const { id, kind, toolName, inputPreview } = request;
  if (kind !== "permission" || inputPreview === undefined) return undefined;
  if (clipped(inputPreview)) return undefined;
  const plain = recordsPlainCommand(id, toolName);
  const input = plain ? undefined : parsedInput(inputPreview);
  const field = (name: string) => (typeof input?.[name] === "string" ? input[name] : undefined);
  const category = categoryOf(toolName);
  if (category === "command") {
    const command = localQuote(plain ? inputPreview : field("command"));
    return command === undefined ? undefined : `Run ${command}`;
  }
  if (category === "other" || category === "search") {
    return inputPreview.includes(MASKED) ? undefined : toolObject(toolName, field);
  }
  if (toolName === "apply_patch") {
    return patchInput(plain ? inputPreview : field("command"), options.knownPaths ?? []);
  }
  const path = field("file_path") ?? field("notebook_path");
  return path === undefined
    ? undefined
    : `${VERBS[category][2]} ${fileSuffix(path, options.knownPaths ?? [])}`;
}

/** Whether strict attribution sets a request aside: a guess then asks nobody (M5.13). */
export const setAside = (
  of: { readonly heuristic?: boolean | undefined } | undefined,
  strict: boolean,
): boolean => strict && of?.heuristic === true;

/** How a request whose agent was guessed is said to need the viewer. */
export const GUESSED_NEED = "Possibly needs you";

/** How a request is said to need the viewer where nobody was told what it asks. */
const NEED = "Needs you";

/** Ends the line of a request when nothing can be read from its recorded input. */
export const INPUT_UNKNOWN = " · Input unknown";

function asking(agent: ScopedAgent, options: DescriptionOptions): Doing {
  const [first] = [...agent.requests].sort(
    (a, b) => compareTimestamps(a.openedAt, b.openedAt) || (a.id < b.id ? -1 : 1),
  ) as [PendingRequest];
  // Of a request a source was told only that there is one, neither kind nor input is said.
  const { untold } = first as PendingRequest & Untold;
  const need = first.kind === "permission" ? "Permission needed" : "Answer needed";
  const hidden = untold || options.privacy;
  const input = hidden ? undefined : requestInput(first, options);
  let unread: string | undefined;
  if (!hidden && input === undefined) {
    const tool = toolOnly(first);
    unread = tool === undefined ? INPUT_UNKNOWN : ` · ${tool}`;
  }
  const line = options.privacy ? need : `${need}${unread ?? ` · ${input}`}`;
  // A request kept over a restart of the engine may have been answered since (M11.58).
  const guessed = first.heuristic === true || first.restartedAt !== undefined;
  const told = guessed ? `${GUESSED_NEED} · ${line}` : line;
  return {
    state: "needs_you",
    input: guessed ? undefined : input,
    unread,
    line: untold ? (guessed ? GUESSED_NEED : NEED) : told,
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

function running(call: CalledWith, options: DescriptionOptions): Doing {
  // A source that was told only that somebody works.
  if ((call as CalledWith & Untold).untold) return { state: "working", line: "Working" };
  const { privacy } = options;
  const category = categoryOf(call.toolName);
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
  // Read from the call itself, never from an activity of the same time. A call recorded without
  // the guess, as by an older source, is judged by its summary, which may be the command.
  if (call.testRun ?? testRunOf(call.toolName ?? "", { command: call.summary })) {
    return { ...working, line: activityWords("testing", true), guessed: true, command: quote };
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

/** The latest call that finished since the turn, the session or a request last moved on. */
function lastCall(
  { agent, session, tools }: ScopedAgent,
  { askedAt }: DescriptionOptions,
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
        // At one instant nothing sure says which came first, so only a later finish counts.
        (askedAt === undefined || compareTimestamps(c.finishedAt, askedAt) > 0) &&
        boundaries.every((at) => compareTimestamps(c.finishedAt as string, at) >= 0),
    )
    .sort((a, b) => compareTimestamps(a.finishedAt as string, b.finishedAt as string))
    .at(-1);
}

const presenceOf = (
  { agentId, agent, activity, tools }: ScopedAgent,
  sessions: readonly Session[],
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
  const { agent, agentId, session, activity, tools, requests } = scoped;
  if (requests.length > 0) return asking(scoped, options);
  const sessions = options.sessions ?? (session === undefined ? [] : [session]);
  const presence = presenceOf(scoped, sessions);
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
  // The rule presence uses: a late start can be reported for a session of theirs that ended.
  const ended = new Set(
    sessions.filter((s) => s.agentId === agentId && s.endedAt !== undefined).map((s) => s.id),
  );
  const current = tools
    .filter((call) => call.phase === "running" && !ended.has(call.sessionId ?? ""))
    .sort((a, b) => a.startSeq - b.startSeq)
    .at(-1);
  if (current !== undefined) return running(current, options);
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
    // At work with nothing to name: a turn a prompt began, in the bottom line's own words.
    if (activity.activity === "unknown") return { state: "working", line: "New prompt" };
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
  const { privacy, identities, surface } = options;
  // Privacy also hides the names; a watch keeps those.
  const withheld = withholds(surface, privacy);
  const helper = record.kind === "subagent";
  const nameOf = (key: string, quoting: boolean, fallback?: string): string | undefined => {
    const identity = identities?.get(key);
    if (identity === undefined) return fallback;
    return privacy ? `${identity.role} ${identity.number}` : namedAs(identity, quoting, withheld);
  };
  const role = helper ? "Helper" : "Session";
  const identity = identities?.get(agent.key);
  const { state, line, input, unread, guessed, failed, ...rest } = doing(agent, {
    ...options,
    privacy: withheld,
  });
  const { object, context, command, waitedMs, moreRequests } = rest;
  // The user's words are never a helper's, a request's or an assignment.
  const asked = withheld || helper ? undefined : localQuote(session?.promptLine);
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
  // Whose they are, with the other's name as its own card says it.
  const under = (word: "Helper" | "Teammate", id: string | undefined): string | undefined => {
    if (id === undefined) return undefined;
    const key = JSON.stringify([agent.projectId, id]);
    const other = nameOf(key, quoting || name.includes("“"));
    return other === undefined ? undefined : `${word} of ${other}`;
  };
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
      input,
      unread,
      project: privacy
        ? identity && `Project ${identity.projectNumber}`
        : shownName(options.projectName, 48),
      context: second,
      command,
      asked: asked === undefined ? undefined : `You asked ${asked}`,
      title: withheld ? undefined : localQuote(session?.title),
      task: withheld ? undefined : localQuote(options.task),
      parent:
        record.kind === "teammate"
          ? (under("Teammate", options.leadAgentId) ?? "Teammate")
          : under("Helper", record.parentAgentId),
      folder:
        withheld || session?.workingDirectory === undefined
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
      return options.call
        ? running(options.call, options).line
        : activityWords(change.activity, change.heuristic);
    case "request.opened":
      // The state never opens it. Whether it ended, and how, a late event does not say.
      if (change.late) return "Earlier request reported";
      return change.requestKind === "permission" ? "Permission needed" : "Answer needed";
    case "request.resolved":
      // Sent from here, and not yet confirmed by what the agent did (decision #116 D4).
      if (change.resolution === "answered_here") return "Sent, unconfirmed";
      if (change.decision === "allow") return "Permission allowed";
      // Without a decision only the end of the wait is known: an interrupt ends it too.
      return change.decision === "deny" ? "Permission denied" : "Request closed";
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
export function changeParts(change: Change, options: DescriptionOptions) {
  const { privacy, identities } = options;
  const project = (): string | undefined => {
    if (!privacy) return shownName(options.projectName, 48);
    return `Project ${projectNumber(change.projectId)}`;
  };
  const withheld = withholds(options.surface, privacy);
  const what = happened(change, { ...options, privacy: withheld });
  const who = (): string | undefined => {
    if (change.agentId === undefined || change.kind.startsWith("git.")) return undefined;
    const identity = identities?.get(JSON.stringify([change.projectId, change.agentId]));
    const name =
      identity === undefined
        ? "Unknown"
        : privacy
          ? `${identity.role} ${identity.number}`
          : namedAs(identity, what.includes("“"), withheld);
    return "heuristic" in change && change.heuristic === true && change.kind.startsWith("request.")
      ? `Possibly ${name}`
      : name;
  };
  return { who: joined(project(), who()), what, age: age(options.now, change.receivedAt) };
}

/** The whole sentence of one recent change. */
export function describeChange(change: Change, options: DescriptionOptions): string {
  const { who, what, age } = changeParts(change, options);
  return joined(who, what, age);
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
