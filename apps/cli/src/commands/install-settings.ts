// Claude Code settings edits for `taskville install claude-code` (#29, ARCHITECTURE.md 8.1).
// Pure: text in, text out. File handling is in install-files.ts.
//
// Hook shape (Claude Code hooks reference, "Configuration"): settings.hooks.<Event> is a list of
// matcher groups `{ matcher?, hooks: [handler] }`. An omitted matcher matches every occurrence,
// for tool events and others alike ("Matcher patterns"). Command hooks without `args` run in
// shell form (`sh -c` on macOS and Linux), so the command is POSIX-quoted here.

import { realpathSync } from "node:fs";
import { join, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";

/** The async command-hook events of ARCHITECTURE.md 8.1. PermissionRequest is the bridge's. */
export const HOOK_EVENTS = [
  "SessionStart",
  "SessionEnd",
  "UserPromptSubmit",
  "PreToolUse",
  "PostToolUse",
  "PostToolUseFailure",
  "Notification",
  "Stop",
  "StopFailure",
  "SubagentStart",
  "SubagentStop",
  "TeammateIdle",
  "TaskCreated",
  "TaskCompleted",
  "Elicitation",
] as const;

/** Codex telemetry hook events, grouped by whether the caller waits for delivery. */
export const CODEX_ASYNC_EVENTS = [
  "SessionStart",
  "UserPromptSubmit",
  "PreToolUse",
  "PostToolUse",
  "Stop",
  "Interrupt",
  "SubagentStart",
  "PostModelRequest",
] as const;
export const CODEX_SYNC_EVENTS = ["SessionEnd", "SubagentStop"] as const;

/** The hook event the permission bridge's `http` hook is installed for (M4.04). */
export const BRIDGE_HOOK_EVENT = "PermissionRequest";

/** The route of the permission bridge, appended to the engine URL. */
export const BRIDGE_ROUTE = "/v1/bridge/claude-code/permission";

/** The variable that carries the bridge token to the hook; the token is never written to settings. */
export const BRIDGE_TOKEN_ENV = "TASKVILLE_BRIDGE_TOKEN";

/** What the bridge hook depends on: where the engine listens and the hook's own timeout. */
export interface BridgeHookParts {
  /** The engine base URL, such as `http://127.0.0.1:4807`. */
  url: string;
  timeoutSeconds: number;
}

/** File name of the installed shim. Distinctive, because it is how entries are recognized. */
export const SHIM_NAME = "taskville-claude-code-shim.sh";
export const CONTEXT_SHIM_NAME = "taskville-claude-code-context.sh";
/** The `otelHeadersHelper` script (M5.12): prints the Authorization header from the home's token. */
export const OTEL_HELPER_NAME = "taskville-claude-code-otel-headers.sh";

export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
export type JsonObject = { [key: string]: Json };

// TypeScript's libraries do not know these yet; Node 26 has them.
declare global {
  interface JSON {
    /** A value that `stringify` writes as the letters given: here a number as it was spelled. */
    rawJSON(text: string): Json;
    isRawJSON(value: unknown): boolean;
  }
}

export class SettingsError extends Error {
  override name = "SettingsError";
}

/** Single-quotes `value` for a POSIX shell: `'` becomes `'\''`. */
export const shellQuote = (value: string): string => `'${value.replaceAll("'", `'\\''`)}'`;

/** Bind old no-argument commands to the Node executable used for installation. */
export function renderTelemetryShim(source: string): string {
  const marker = "\ninstalled_node=''\n";
  if (!source.includes(marker))
    throw new SettingsError("telemetry shim is missing its runtime slot");
  return source.replace(
    marker,
    () => `\ninstalled_node=${shellQuote(realpathSync(process.execPath))}\n`,
  );
}

export interface CommandParts {
  shimPath: string;
  /** Set only when it is not the default (~/.taskville). */
  home?: string | undefined;
  /** Set only when it is not the default (http://127.0.0.1:4807). */
  url?: string | undefined;
}

/** The hook command: optional variable assignments, then the shim path, all single-quoted. */
export function hookCommand(parts: CommandParts): string {
  const words: string[] = [];
  if (parts.home !== undefined) words.push(`TASKVILLE_HOME=${shellQuote(parts.home)}`);
  if (parts.url !== undefined) words.push(`TASKVILLE_URL=${shellQuote(parts.url)}`);
  words.push(shellQuote(parts.shimPath));
  return words.join(" ");
}

// The legacy command, or exactly one of the installed telemetry modes.
const QUOTED = `'(?:[^']|'\\\\'')*'`;
const ABSOLUTE_QUOTED = `'/(?:[^']|'\\\\'')*'`;

export function commandMarker(name: string, mode?: "shim" | "context"): RegExp {
  const prefix = `^(?:TASKVILLE_HOME=${QUOTED} )?(?:TASKVILLE_URL=${QUOTED} )?`;
  const shim = `'(?:[^']|'\\\\'')*/${name.replaceAll(".", "\\.")}'`;
  const paths = ` ${ABSOLUTE_QUOTED} '(?:[^']|'\\\\'')*/hooks/context-filter\\.mjs'`;
  const context = ` --context (?:SessionStart${paths}|UserPromptSubmit${paths}(?: --prompt-line)?)`;
  const suffix = mode === "shim" ? `(?: --tool|${context})?` : mode === "context" ? context : "";
  return new RegExp(`${prefix}${shim}${suffix}(?![\\s\\S])`);
}

const SHIM_MARKER = commandMarker(SHIM_NAME, "shim");
const CONTEXT_MARKER = commandMarker(CONTEXT_SHIM_NAME, "context");

/** A program and its arguments, which Claude Code runs with no shell (`args`, 2.1.139). */
export type ProgramCommand = { command: string; args: string[] };
/** The command of an event: a string for a shell, or a program. */
export type TelemetryCommand = (event: string) => string | ProgramCommand;

/** The telemetry handler that runs `command`. */
export const telemetryHandler = (command: string | ProgramCommand): JsonObject => ({
  type: "command",
  ...(typeof command === "string" ? { command } : command),
  async: true,
});

/** What an installer puts in place for the hooks: the shell scripts, or the Windows program. */
export interface HookFiles {
  command: TelemetryCommand;
  /** Codex's PermissionRequest command; Claude Code asks over `http`. */
  permission: string;
  /** Whether `install()` would change a file in the Taskville home. */
  changes: boolean;
  preview: string[];
  install(): void;
}

// --- Windows (M13.03) ---------------------------------------------------------

export const WINDOWS_HOOK_NAME = "taskville-hook.mjs";
export const WINDOWS_FILTER_NAME = "context-filter.mjs";

/**
 * Single-quotes `value` for PowerShell, which doubles every mark it takes for a single quote: the
 * apostrophe and the four typographic ones.
 */
export const powershellQuote = (value: string): string =>
  `'${value.replace(/['\u2018\u2019\u201A\u201B]/g, "$&$&")}'`;

/** A PowerShell command that runs the program named by the first word with the others. */
export const powershellCommand = (words: string[]): string =>
  `& ${words.map(powershellQuote).join(" ")}`;

/**
 * Whether `program` with `words` is a hook as the installer writes one on Windows: the whole list of
 * arguments, the home in full, the hook program where that home has it, and Node by name. A wrapper
 * of the user's own, a path written by hand another way, or one argument more, makes it the user's.
 */
function isGeneratedProgram(
  program: string,
  words: unknown[],
  tool: "claude-code" | "codex",
): boolean {
  if (!words.every((word): word is string => typeof word === "string")) return false;
  const [script = "", told, mode, home = "", url = "", sid = "", ...rest] = words;
  const [event, option, ...more] = rest;
  const submitted = event === "UserPromptSubmit";
  const tail =
    mode === "context"
      ? (submitted || event === "SessionStart") &&
        (option === undefined || (submitted && option === "--prompt-line")) &&
        more.length === 0
      : (mode === "tool" || (mode === "permission" && tool === "codex")) && rest.length === 0;
  const node =
    /^([A-Za-z]:[\\/]|[\\/])/.test(program) &&
    (/[\\/]node(\.exe)?$/i.test(program) || program === realpathSync.native(process.execPath));
  return (
    node &&
    told === tool &&
    home === resolve(home) &&
    script === join(home, "hooks", WINDOWS_HOOK_NAME) &&
    /^http:\/\/(127\.0\.0\.1|localhost):[0-9]{1,5}$/.test(url) &&
    /^S-1-\d+(-\d+)*$/.test(sid) &&
    tail
  );
}

/** Whether `command` is one `powershellCommand` made for the Codex hooks. */
export function isCodexProgramCommand(command: string): boolean {
  const part =
    "'((?:[^'\u2018\u2019\u201A\u201B]|''|\u2018\u2018|\u2019\u2019|\u201A\u201A|\u201B\u201B)*)'";
  if (!new RegExp(`^& ${part}(?: ${part})*(?![\\s\\S])`).test(command)) return false;
  const [program = "", ...words] = [...command.matchAll(new RegExp(part, "g"))].map(([, quoted]) =>
    (quoted ?? "").replace(/(['\u2018\u2019\u201A\u201B])\1/g, "$1"),
  );
  return isGeneratedProgram(program, words, "codex");
}

/** True for the Claude Code handler this installer writes on Windows. */
function isProgramHook({ command, args }: JsonObject): boolean {
  return (
    typeof command === "string" &&
    Array.isArray(args) &&
    isGeneratedProgram(command, args, "claude-code")
  );
}

/** Rebuild the per-event commands for an uninstall's byte-for-byte backup check. */
export function installedTelemetryCommand(
  settings: JsonObject,
  isMine: (handler: unknown) => boolean,
): TelemetryCommand {
  const commands = new Map<string, string | ProgramCommand>();
  if (isObject(settings.hooks)) {
    for (const [event, groups] of Object.entries(settings.hooks)) {
      for (const group of groups as JsonObject[]) {
        const handler = (Array.isArray(group.hooks) ? group.hooks : []).find(isMine);
        if (isObject(handler) && typeof handler.command === "string") {
          const { command, args } = handler;
          commands.set(event, Array.isArray(args) ? { command, args: args as string[] } : command);
          break;
        }
      }
    }
  }
  return (event) => commands.get(event) ?? "";
}

// Exactly the URL the installer writes: a loopback origin and the bridge route, nothing after it.
const BRIDGE_URL = new RegExp(`^http://(?:127\\.0\\.0\\.1|localhost):[0-9]{1,5}${BRIDGE_ROUTE}$`);

/** The PermissionRequest `http` handler the installer writes (spike S-1 for the shape). */
export function bridgeHookHandler(parts: BridgeHookParts): JsonObject {
  return {
    type: "http",
    url: `${parts.url}${BRIDGE_ROUTE}`,
    timeout: parts.timeoutSeconds,
    headers: { Authorization: `Bearer $${BRIDGE_TOKEN_ENV}` },
    allowedEnvVars: [BRIDGE_TOKEN_ENV],
  };
}

/** A JSON object: not a list, and not a number kept as it was spelled, which Node holds in one. */
const isObject = (value: unknown): value is JsonObject =>
  value !== null && typeof value === "object" && !Array.isArray(value) && !JSON.isRawJSON(value);

/** True for a hook handler this installer wrote: a command hook whose command it generated. */
export function isTaskvilleHook(handler: unknown): boolean {
  if (!isObject(handler)) return false;
  if (handler.type !== "command" || typeof handler.command !== "string") return false;
  if (handler.args !== undefined) return isProgramHook(handler);
  return SHIM_MARKER.test(handler.command) || CONTEXT_MARKER.test(handler.command);
}

/**
 * True for an `http` handler whose URL is exactly the bridge route on a loopback origin and that
 * carries the token the way the installer writes it (the `Authorization` header and
 * `allowedEnvVars`). The timeout and matcher are not checked, so an edited entry is still
 * replaced; a hand-written hook at the same URL with other headers is the user's and is kept.
 */
export function isTaskvilleBridgeHook(handler: unknown): boolean {
  if (!isObject(handler) || handler.type !== "http" || typeof handler.url !== "string") {
    return false;
  }
  const written = bridgeHookHandler({ url: "", timeoutSeconds: 0 });
  return (
    BRIDGE_URL.test(handler.url) &&
    JSON.stringify(handler.headers) === JSON.stringify(written.headers) &&
    JSON.stringify(handler.allowedEnvVars) === JSON.stringify(written.allowedEnvVars)
  );
}

const isTaskvilleEntry = (handler: unknown): boolean =>
  isTaskvilleHook(handler) || isTaskvilleBridgeHook(handler);

/**
 * A number that would be written another way than it is spelled (`1.0`, `-0`), or that JavaScript
 * cannot hold (`1e400`, 9007199254740993), is kept as its letters. Under the Node fault of #729
 * there may be none to keep: `keepsTheRest` then stops the write.
 */
function asSpelled(_key: string, value: unknown, context?: { source?: string }): unknown {
  const source = context?.source;
  return typeof value === "number" && source !== undefined && JSON.stringify(value) !== source
    ? JSON.rawJSON(source)
    : value;
}

/** Strict JSON parse of a settings file: an object whose `hooks`, if present, has the known shape. */
export function parseSettings(text: string): JsonObject {
  let value: unknown;
  try {
    value = JSON.parse(text, asSpelled);
  } catch (error) {
    throw new SettingsError(`is not valid JSON (${(error as Error).message})`);
  }
  if (!isObject(value)) throw new SettingsError("is not a JSON object");
  const duplicate = duplicateKey(text);
  if (duplicate !== undefined) {
    // JSON.parse keeps only the last one, so a rewrite would silently drop data, and the diff could
    // not know an earlier value was secret (roborev 5210). The key name is not printed either.
    throw new SettingsError("has a duplicate key in one object");
  }
  if (Object.hasOwn(value, "hooks")) {
    const hooks = value.hooks;
    if (!isObject(hooks)) throw new SettingsError(`has "hooks" that is not an object`);
    for (const [event, groups] of Object.entries(hooks)) {
      if (!Array.isArray(groups)) throw new SettingsError(`has hooks.${event} that is not a list`);
      for (const group of groups) {
        if (!isObject(group) || (Object.hasOwn(group, "hooks") && !Array.isArray(group.hooks))) {
          throw new SettingsError(`has a hooks.${event} entry that is not a matcher group`);
        }
      }
    }
  }
  return value;
}

/**
 * The first key that appears twice in one object of `text`, which must already be valid JSON.
 * A small scanner: strings are skipped as literals, and only object keys are compared, decoded.
 */
export function duplicateKey(text: string): string | undefined {
  const stack: { object: boolean; keys: Set<string>; expectKey: boolean }[] = [];
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (ch === '"') {
      let j = i + 1;
      while (j < text.length && text[j] !== '"') j += text[j] === "\\" ? 2 : 1;
      const top = stack.at(-1);
      if (top?.expectKey) {
        const key = JSON.parse(text.slice(i, j + 1)) as string;
        if (top.keys.has(key)) return key;
        top.keys.add(key);
        top.expectKey = false;
      }
      i = j + 1;
      continue;
    }
    if (ch === "{") stack.push({ object: true, keys: new Set(), expectKey: true });
    else if (ch === "[") stack.push({ object: false, keys: new Set(), expectKey: false });
    else if (ch === "}" || ch === "]") stack.pop();
    else if (ch === ",") {
      const top = stack.at(-1);
      // Only an object's own comma means a key comes next; an array's never does.
      if (top?.object === true) top.expectKey = true;
    }
    i += 1;
  }
  return undefined;
}

/** Own-property copy that never invokes a `__proto__` setter (L-18). */
export function put(obj: JsonObject, key: string, value: Json): JsonObject {
  const out: JsonObject = {};
  for (const [k, v] of Object.entries(obj)) Object.defineProperty(out, k, descriptor(v));
  Object.defineProperty(out, key, descriptor(value));
  return out;
}

function without(obj: JsonObject, key: string): JsonObject {
  const out: JsonObject = {};
  for (const [k, v] of Object.entries(obj))
    if (k !== key) Object.defineProperty(out, k, descriptor(v));
  return out;
}

const descriptor = (value: Json): PropertyDescriptor => ({
  value,
  enumerable: true,
  writable: true,
  configurable: true,
});

/**
 * Removes every handler this installer wrote. A matcher group left with no handlers is dropped,
 * then an event left with no groups, then `hooks` if it is left empty. Groups and events that held
 * only other tools' hooks are never touched. `isMine` says which handlers are the installer's:
 * Claude Code's by default, the Codex installer's (A1.02) when it passes its own.
 */
export function removeTaskvilleHooks(
  settings: JsonObject,
  isMine: (handler: unknown) => boolean = isTaskvilleEntry,
): {
  settings: JsonObject;
  removed: number;
} {
  if (!Object.hasOwn(settings, "hooks") || !isObject(settings.hooks))
    return { settings, removed: 0 };
  let hooks: JsonObject = settings.hooks;
  let removed = 0;
  for (const [event, groupsValue] of Object.entries(settings.hooks)) {
    const groups = groupsValue as Json[];
    let changed = false;
    const kept: Json[] = [];
    for (const group of groups) {
      const handlers = isObject(group) && Array.isArray(group.hooks) ? group.hooks : undefined;
      const mine = handlers?.filter(isMine).length ?? 0;
      if (handlers === undefined || mine === 0) {
        kept.push(group);
        continue;
      }
      removed += mine;
      changed = true;
      const rest = handlers.filter((h) => !isMine(h));
      if (rest.length > 0) kept.push(put(group as JsonObject, "hooks", rest));
    }
    if (!changed) continue;
    hooks = kept.length > 0 ? put(hooks, event, kept) : without(hooks, event);
  }
  if (removed === 0) return { settings, removed };
  const next =
    Object.keys(hooks).length > 0 ? put(settings, "hooks", hooks) : without(settings, "hooks");
  return { settings: next, removed };
}

/**
 * Settings with exactly one Taskville handler per telemetry event, running `command`, and, when
 * `bridge` is given, one PermissionRequest `http` handler (appended after the user's own groups).
 */
export function addTaskvilleHooks(
  settings: JsonObject,
  command: TelemetryCommand,
  bridge?: JsonObject,
): JsonObject {
  const base = removeTaskvilleHooks(settings).settings;
  let hooks: JsonObject = Object.hasOwn(base, "hooks") && isObject(base.hooks) ? base.hooks : {};
  for (const event of HOOK_EVENTS) {
    const existing = Object.hasOwn(hooks, event) ? (hooks[event] as Json[]) : [];
    hooks = put(hooks, event, [...existing, { hooks: [telemetryHandler(command(event))] }]);
  }
  if (bridge !== undefined) {
    const existing = Object.hasOwn(hooks, BRIDGE_HOOK_EVENT)
      ? (hooks[BRIDGE_HOOK_EVENT] as Json[])
      : [];
    hooks = put(hooks, BRIDGE_HOOK_EVENT, [...existing, { hooks: [bridge] }]);
  }
  return put(base, "hooks", hooks);
}

/** The `env` settings that point Claude Code's OpenTelemetry export at the engine (M5.12). */
export function otelEnv(port: number): Record<string, string> {
  return {
    CLAUDE_CODE_ENABLE_TELEMETRY: "1",
    OTEL_METRICS_EXPORTER: "otlp",
    OTEL_LOGS_EXPORTER: "otlp",
    OTEL_EXPORTER_OTLP_PROTOCOL: "http/json",
    OTEL_EXPORTER_OTLP_ENDPOINT: `http://127.0.0.1:${port}/v1/otlp`,
    // Pinned too, so a shared settings file cannot redirect one signal (security review H1).
    OTEL_EXPORTER_OTLP_METRICS_ENDPOINT: `http://127.0.0.1:${port}/v1/otlp/v1/metrics`,
    OTEL_EXPORTER_OTLP_LOGS_ENDPOINT: `http://127.0.0.1:${port}/v1/otlp/v1/logs`,
    OTEL_TRACES_EXPORTER: "none",
  };
}

/** True when `settings` already has exactly these OpenTelemetry settings. */
export function hasOtelSettings(settings: JsonObject, port: number, helper: string): boolean {
  const env = settings.env;
  return (
    settings.otelHeadersHelper === helper &&
    isObject(env) &&
    Object.entries(otelEnv(port)).every(([key, value]) => env[key] === value)
  );
}

/**
 * Adds the OpenTelemetry `env` keys (merged into any existing `env`) and `otelHeadersHelper`.
 * Never an `OTEL_EXPORTER_OTLP_HEADERS` or a token: the helper reads the token from the home.
 */
export function addOtelSettings(settings: JsonObject, port: number, helper: string): JsonObject {
  const env = isObject(settings.env) ? settings.env : {};
  let next = put(settings, "env", { ...env, ...otelEnv(port) });
  next = put(next, "otelHeadersHelper", helper);
  return next;
}

const OTEL_HELPER_MARKER = new RegExp(
  `^TASKVILLE_HOME=${QUOTED} TASKVILLE_URL='http://127\\.0\\.0\\.1:([0-9]{1,5})' '(?:[^']|'\\\\'')*/${OTEL_HELPER_NAME.replaceAll(".", "\\.")}'$`,
);

/**
 * Removes what `install --otel` wrote: the `otelHeadersHelper` when it is exactly a Taskville
 * helper command, and each `env` key whose value is exactly what install wrote for that command's
 * port. Anything the user changed since stays. An `env` left empty is dropped.
 */
export function removeOtelSettings(settings: JsonObject): {
  settings: JsonObject;
  removed: number;
} {
  const helper = settings.otelHeadersHelper;
  const match = typeof helper === "string" ? OTEL_HELPER_MARKER.exec(helper) : null;
  if (match === null) return { settings, removed: 0 };
  let next = without(settings, "otelHeadersHelper");
  let removed = 1;
  if (isObject(settings.env)) {
    const kept: JsonObject = {};
    for (const [key, value] of Object.entries(settings.env)) {
      if (otelEnv(Number(match[1]))[key] === value) removed += 1;
      else Object.defineProperty(kept, key, descriptor(value));
    }
    next = Object.keys(kept).length > 0 ? put(next, "env", kept) : without(next, "env");
  }
  return { settings: next, removed };
}

/**
 * The names `install --otel` writes in `env` whose value here would be lost: it is neither what
 * an install wrote nor what the backup holds.
 */
export function otelWouldLose(settings: JsonObject, backup: JsonObject): string[] {
  const env = isObject(settings.env) ? settings.env : {};
  const had = isObject(backup.env) ? backup.env : {};
  const port = installedOtel(settings)?.port;
  const ours: JsonObject = port === undefined ? {} : otelEnv(port);
  return Object.keys(otelEnv(0)).filter(
    (key) => Object.hasOwn(env, key) && env[key] !== ours[key] && env[key] !== had[key],
  );
}

/**
 * `stripped`, which is `settings` without what `install --otel` wrote, with the values that the
 * backup holds under those names. One that was taken out of `settings` since is not brought back.
 */
export function giveBackEnv(
  stripped: JsonObject,
  settings: JsonObject,
  backup: JsonObject,
): JsonObject {
  const [left, now, had] = [stripped, settings, backup].map(({ env }) =>
    isObject(env) ? env : {},
  ) as [JsonObject, JsonObject, JsonObject];
  const gone = Object.keys(otelEnv(0)).filter(
    (key) => !Object.hasOwn(left, key) && Object.hasOwn(now, key) && Object.hasOwn(had, key),
  );
  if (gone.length === 0) return stripped;
  return put(
    stripped,
    "env",
    gone.reduce((env, key) => put(env, key, had[key] as Json), left),
  );
}

/** The port in a Taskville `otelHeadersHelper` command, if `settings` has one. */
export function installedOtel(settings: JsonObject): { port: number; helper: string } | undefined {
  const helper = settings.otelHeadersHelper;
  const match = typeof helper === "string" ? OTEL_HELPER_MARKER.exec(helper) : null;
  return match === null ? undefined : { port: Number(match[1]), helper: helper as string };
}

// A string, a mark of the structure, or a number or a word.
const TOKEN = /"[^"\\]*(?:\\.[^"\\]*)*"|[{}[\]:,]|[^\s{}[\]:,"]+/g;

/**
 * `text`, which is valid JSON, read token by token and apart from `JSON.parse` of the whole, so
 * that the one checks the other: every number as its letters, and each string read by itself.
 */
function readAsSpelled(text: string): Json {
  const tokens = text.match(TOKEN) ?? [];
  let at = 0;
  const next = (): Json => {
    const token = tokens[at++] as string;
    if (token === "{") {
      const out: JsonObject = {};
      while (tokens[at] !== "}") {
        const key = JSON.parse(tokens[at] as string) as string;
        at += 2; // the key and its colon
        Object.defineProperty(out, key, descriptor(next()));
        if (tokens[at] === ",") at += 1;
      }
      at += 1;
      return out;
    }
    if (token === "[") {
      const out: Json[] = [];
      while (tokens[at] !== "]") {
        out.push(next());
        if (tokens[at] === ",") at += 1;
      }
      at += 1;
      return out;
    }
    if (token.startsWith('"')) return JSON.parse(token) as string;
    if (token === "true" || token === "false" || token === "null") return JSON.parse(token) as Json;
    return JSON.rawJSON(token);
  };
  return next();
}

/**
 * Whether a settings file written as `after` holds all that `before` holds apart from what is
 * Taskville's, every number spelled as it was. Undefined is no file. The order of an object's keys
 * and how a string is escaped say nothing to a reader of JSON and are not compared. Taskville's
 * own are the hooks `isMine` names, the helper and the `env` keys of `install --otel`, and the
 * lists and objects these were in, where they are empty without them.
 */
export function keepsTheRest(
  before: string | undefined,
  after: string | undefined,
  isMine: (handler: unknown) => boolean = isTaskvilleEntry,
): boolean {
  const files = [before, after].map((text) =>
    text === undefined ? {} : (readAsSpelled(text) as JsonObject),
  );
  const otel = new Set<string>();
  for (const file of files) {
    const installed = installedOtel(file);
    if (installed === undefined) continue;
    const env = isObject(file.env) ? file.env : {};
    for (const [key, value] of Object.entries(otelEnv(installed.port))) {
      if (env[key] === value) otel.add(key);
    }
  }
  // The events that hold a hook of ours in either file.
  const events = new Set<string>();
  for (const { hooks } of files) {
    for (const [event, groups] of isObject(hooks) ? Object.entries(hooks) : []) {
      const { removed } = removeTaskvilleHooks({ hooks: put({}, event, groups) }, isMine);
      if (removed > 0) events.add(event);
    }
  }
  const [theirs, kept] = files.map((file) => {
    let rest = removeTaskvilleHooks(file, isMine).settings;
    if (installedOtel(file) !== undefined) rest = without(rest, "otelHeadersHelper");
    for (const name of ["env", "hooks"]) {
      const ours = name === "env" ? otel : events;
      const part = rest[name];
      if (ours.size === 0 || !isObject(part)) continue;
      let left = part;
      for (const [key, value] of Object.entries(part)) {
        const empty = name === "env" || (Array.isArray(value) && value.length === 0);
        if (ours.has(key) && empty) left = without(left, key);
      }
      rest = Object.keys(left).length > 0 ? put(rest, name, left) : without(rest, name);
    }
    return rest;
  });
  return isDeepStrictEqual(theirs, kept);
}

/** The file's indent (two spaces when it cannot tell), so a rewrite keeps its look. */
export function detectIndent(text: string): string {
  const match = /\n([ \t]+)\S/.exec(text);
  return match?.[1] ?? "  ";
}

export function serialize(settings: JsonObject, indent: string, lineEnd = "\n"): string {
  // A string's own line ends are written as `\n` marks, so only the layout is changed.
  return `${JSON.stringify(settings, null, indent)}\n`.replaceAll("\n", lineEnd);
}
