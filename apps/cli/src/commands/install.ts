import { readFileSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve, sep } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { loadConfig } from "@taskville/engine/src/config/config.ts";
import { type Io, parseCommand, type Values } from "../context.ts";
import { CliError, EXIT } from "../errors.ts";
import { settingsDiff } from "./install-diff.ts";
import {
  backupBytes,
  backupPath,
  backupPreview,
  checkHookRuntime,
  checkShim,
  installShim,
  projectSettingsTarget,
  readBackup,
  readBytes,
  readState,
  removeFile,
  type SettingsState,
  type SettingsTarget,
  sameBytes,
  userSettingsTarget,
  writeAtomic,
  writeBackup,
} from "./install-files.ts";
import {
  addOtelSettings,
  addTaskvilleHooks,
  BRIDGE_HOOK_EVENT,
  BRIDGE_TOKEN_ENV,
  bridgeHookHandler,
  CONTEXT_SHIM_NAME,
  detectIndent,
  giveBackEnv,
  HOOK_EVENTS,
  type HookFiles,
  hasOtelSettings,
  hookCommand,
  installedOtel,
  installedTelemetryCommand,
  isTaskvilleBridgeHook,
  isTaskvilleHook,
  type JsonObject,
  keepsTheRest,
  OTEL_HELPER_NAME,
  otelWouldLose,
  parseSettings,
  powershellQuote,
  removeOtelSettings,
  removeTaskvilleHooks,
  renderTelemetryShim,
  SettingsError,
  SHIM_NAME,
  serialize,
  shellQuote,
  type TelemetryCommand,
  telemetryHandler,
  WINDOWS_FILTER_NAME,
} from "./install-settings.ts";
import { checkReplaceable, prepareReplace, windowsHooks } from "./install-windows.ts";

// `taskville install claude-code` and `taskville uninstall claude-code` (#29, ARCHITECTURE.md 8.1
// "Installing"). Adds one async command hook per telemetry event, pointing at a copy of the shim
// in the Taskville home; shows the exact settings diff and asks before writing.
//
// What uninstall guarantees: if nothing but Taskville's entries changed since the install that
// took the backup next to the file, the settings file comes back byte for byte (or is removed, if
// that install created it). Otherwise only Taskville's entries are removed and the file is
// rewritten with its own indent. Numbers keep their spelling; layout and the escapes in strings
// may change, and the diff shows it before anything is written. No write goes ahead that would
// change anything else (`keepsTheRest`).

const INSTALL_USAGE =
  "taskville install claude-code --scope user|project [--project-dir <dir>] [--yes] [--dry-run] [--home <dir>] [--url <base>] [--otel] [--prompt-line]";
const UNINSTALL_USAGE =
  "taskville uninstall claude-code --scope user|project [--project-dir <dir>] [--yes] [--dry-run] [--home <dir>]";

/** The options both installers take; `--otel` is Claude Code's alone. */
export const CODEX_OPTIONS = {
  scope: { type: "string" },
  "project-dir": { type: "string" },
  yes: { type: "boolean" },
  "dry-run": { type: "boolean" },
} as const;
const OPTIONS = { ...CODEX_OPTIONS, otel: { type: "boolean" } } as const;

const SHIM_SOURCE = new URL("../../hooks/claude-code-shim.sh", import.meta.url);
const OTEL_HELPER_SOURCE = new URL("../../hooks/claude-code-otel-headers.sh", import.meta.url);
const FILTER_SOURCE = new URL("../../hooks/context-filter.mjs", import.meta.url);
const FILTER_NAME = WINDOWS_FILTER_NAME;
const PROGRAM_SOURCE = new URL("../../hooks/taskville-hook.mjs", import.meta.url);

const usageError = (message: string, usage: string): never => {
  throw new CliError(EXIT.failure, `${message}\nUsage: ${usage}`);
};
export const fail = (message: string): never => {
  throw new CliError(EXIT.failure, message);
};

export interface Plan {
  io: Io;
  scope: "user" | "project";
  target: SettingsTarget;
  home: string;
  values: Values;
  /** What the preview says of how the settings file's folder was chosen, if it has to. */
  note: string | undefined;
  /** At user scope, why uninstall looked where it did, for when it finds nothing there. */
  looked: string | undefined;
}

/** Whether the rules of Windows apply: the platform is passed in, so both are tested on Linux. */
export const onWindows = (io: Io) => (io.platform ?? process.platform) === "win32";

/** The variable that names the user's own folder, and its value. */
function userFolder(io: Io): [name: string, path: string | undefined] {
  // Claude Code and Codex look under USERPROFILE on Windows; Git Bash sets HOME to what it likes.
  const name = onWindows(io) ? "USERPROFILE" : "HOME";
  return [name, nonEmpty(io.env[name])];
}

/**
 * The folder where Claude Code or Codex keeps this user's own settings, picked as the tool picks
 * it: the folder its variable names, unless that is empty, else its own in the user's folder. A
 * name that is not a full path is taken from the folder the tool is started in, here `io.cwd`.
 * Codex starts only where a folder it was named is there, and follows links to it before a `..`
 * (codex-rs/utils/home-dir); Claude Code makes a missing one. Project settings are not moved by
 * either variable.
 */
export function toolFolder(
  io: Io,
  tool: "claude-code" | "codex",
): { variable: string; named: string | undefined } & ({ dir: string } | { problem: string }) {
  const codex = tool === "codex";
  const variable = codex ? "CODEX_HOME" : "CLAUDE_CONFIG_DIR";
  const usual = codex ? ".codex" : ".claude";
  const named = nonEmpty(io.env[variable]);
  const found = { variable, named };
  if (named === undefined) {
    const [own, userHome] = userFolder(io);
    if (userHome !== undefined) return { ...found, dir: join(userHome, usual) };
    const what = codex ? `~/${usual}` : "the user settings file";
    return {
      ...found,
      problem: `${own} is not set, so ${what} cannot be located; set ${own} or ${variable}`,
    };
  }
  if (!codex) return { ...found, dir: resolve(io.cwd, named) };
  // Joined as it stands: `resolve` would fold a `..` before the link in front of it is followed.
  const path = isAbsolute(named) ? named : `${io.cwd}${sep}${named}`;
  const refused = (why: string) => ({
    ...found,
    problem: `CODEX_HOME names ${path}, which ${why}, so Codex would not start with it; put that right or unset CODEX_HOME, nothing was written`,
  });
  try {
    if (!statSync(path).isDirectory()) return refused("is not a folder");
    return { ...found, dir: realpathSync.native(path) };
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return refused(code === "ENOENT" ? "does not exist" : `cannot be read (${code})`);
  }
}

export function plan(
  io: Io,
  args: string[],
  usage: string,
  tool: "claude-code" | "codex" = "claude-code",
): Plan {
  const [target, ...rest] = args;
  if (target !== tool) usageError(`unknown or missing target "${target ?? ""}"`, usage);
  const options = tool === "codex" ? CODEX_OPTIONS : OPTIONS;
  // Never fall back to the OS home directory: HOME (USERPROFILE) comes from the caller's
  // environment only, so a test or a scripted run can never reach the real user settings by accident.
  const [, userHome] = userFolder(io);
  const { values, context } = parseCommand(
    io,
    rest,
    usage.startsWith("taskville install ")
      ? { ...options, "prompt-line": { type: "boolean" } }
      : options,
    usage,
    { homedir: userHome ?? "/nonexistent" },
  );
  const scope = values.scope;
  if (usage === INSTALL_USAGE && values.otel === true && scope !== "project") {
    usageError(
      "--otel needs --scope project: the helper hands the CLI token to the endpoint Claude Code resolves, so it is never installed into a user-wide file",
      usage,
    );
  }
  if (scope !== "user" && scope !== "project") usageError("--scope must be user or project", usage);

  requireTaskvilleHome(io, values, userHome);
  const { home } = context;
  let settings: SettingsTarget;
  let note: string | undefined;
  let looked: string | undefined;
  const file = tool === "codex" ? "hooks.json" : "settings.json";
  if (scope === "user") {
    const folder = toolFolder(io, tool);
    if ("problem" in folder) return fail(folder.problem);
    settings = userSettingsTarget(folder.dir, file);
    const { variable, named } = folder;
    if (named !== undefined && !isAbsolute(named)) {
      note = `${variable} is not a full path, so this is the folder it means from here; started from another folder, ${tool === "codex" ? "Codex" : "Claude Code"} reads another.`;
    }
    looked =
      named === undefined
        ? `It looked there because ${variable} is not set. If they were installed with it set, set it the same and run this again.`
        : `It looked there because ${variable} is set to ${named}. If they were installed with another value, or none, run this again that way.`;
  } else {
    const dir = values["project-dir"];
    const project = resolve(io.cwd, typeof dir === "string" ? dir : ".");
    settings =
      tool === "codex"
        ? projectSettingsTarget(project, ".codex", file)
        : projectSettingsTarget(project);
  }
  return { io, scope: scope as "user" | "project", target: settings, home, values, note, looked };
}

const nonEmpty = (value: string | undefined) =>
  value === undefined || value === "" ? undefined : value;

function requireTaskvilleHome(io: Io, values: Values, userHome: string | undefined): void {
  if (
    nonEmpty(values.home as string | undefined) === undefined &&
    nonEmpty(io.env.TASKVILLE_HOME) === undefined &&
    userHome === undefined
  ) {
    fail(`${userFolder(io)[0]} is not set, so the Taskville home cannot be located; pass --home`);
  }
}

const LOOPBACK = /^http:\/\/(127\.0\.0\.1|localhost):([0-9]{1,5})\/?$/;

/**
 * The engine URL for the hooks: `--url`, else `$TASKVILLE_URL`, else config.json's port. Only the
 * loopback forms the shim will contact are accepted. The config file is always read, so a bad
 * value (a hold window outside 1 to 300, say) stops the install, and the bridge hook's timeout
 * (hold window plus 5 s) comes from it even when the URL is given.
 */
export function engineTarget(p: Plan): { url: string; port: number; hookTimeoutSeconds: number } {
  const [, userHome] = userFolder(p.io);
  let config: ReturnType<typeof loadConfig>["config"];
  try {
    ({ config } = loadConfig({
      home: p.home,
      ...(userHome === undefined ? {} : { homedir: userHome }),
      ...(p.io.platform === undefined ? {} : { platform: p.io.platform }),
    }));
  } catch (error) {
    return fail(`cannot read the Taskville config: ${(error as Error).message}`);
  }
  const { hookTimeoutSeconds } = config.bridge;
  const raw = (p.values.url as string | undefined) ?? nonEmpty(p.io.env.TASKVILLE_URL);
  if (raw === undefined) {
    return { url: `http://127.0.0.1:${config.port}`, port: config.port, hookTimeoutSeconds };
  }
  const match = LOOPBACK.exec(raw);
  const port = Number(match?.[2]);
  if (match === null || !Number.isInteger(port) || port < 1 || port > 65_535) {
    return fail(
      `--url ${raw} is not http://127.0.0.1:<port> or http://localhost:<port>; the shim contacts nothing else`,
    );
  }
  return { url: `http://${match[1]}:${port}`, port, hookTimeoutSeconds };
}

export function readSettings(p: Plan): { state: SettingsState; settings: JsonObject } {
  const { target } = p;
  const state = {
    ...readState(target.path, onWindows(p.io)),
    backup: backupBytes(target.path),
  };
  if (state.text === undefined) return { state, settings: {} };
  try {
    return { state, settings: parseSettings(state.text) };
  } catch (error) {
    if (error instanceof SettingsError) {
      return fail(
        `settings file ${target.shown} ${error.message}; fix it first, nothing was written`,
      );
    }
    throw error;
  }
}

export const showPath = (t: SettingsTarget) =>
  t.shown === t.path ? t.path : `${t.shown} -> ${t.path}`;

/** The line end a settings file is rewritten with: its own, on Windows. */
export const lineEnd = (p: Plan, text: string | undefined) =>
  onWindows(p.io) && text?.includes("\r\n") === true ? "\r\n" : "\n";

/** What the preview says of the context hooks, on every system. */
function contextNotes(optIn: boolean): string[] {
  return [
    `Prompt line: ${optIn ? "on with --prompt-line" : "off"}.`,
    "Failed delivery may leave a filtered retry record in the local spool.",
    "A supporting engine can retain masked titles and opted-in masked prompt lines for as long as their events.",
    "Reinstall without --prompt-line to stop future prompt capture in the selected scope.",
    "Other opted-in scopes can keep capturing prompts until you reinstall each without --prompt-line.",
    "Context hooks skip records if the installed Node runtime or filter is unavailable.",
  ];
}

/** `windowsHooks` with the shipped program and filter. */
export function programHooks(p: Plan, tool: "claude-code" | "codex", url: string): HookFiles {
  const sources = {
    hook: readFileSync(PROGRAM_SOURCE, "utf8"),
    filter: readFileSync(FILTER_SOURCE, "utf8"),
  };
  return windowsHooks(p, tool, url, sources, contextNotes(p.values["prompt-line"] === true));
}

export function planContextFilter(p: Plan, contextName: string, shimSource: string) {
  // The hooks run exactly this path and refuse a link in its place.
  const runtime = realpathSync(process.execPath);
  checkHookRuntime(runtime);
  const source = readFileSync(FILTER_SOURCE, "utf8");
  const filter = checkShim(p.home, FILTER_NAME, source);
  // Older installers in another scope can still overwrite the ordinary shim.
  const contextShim = checkShim(p.home, contextName, shimSource);
  const optIn = p.values["prompt-line"] === true;
  return {
    changes: filter.changes || contextShim.changes,
    command(shimPath: string, url: string): (event: string) => string {
      const tool = hookCommand({ shimPath, home: p.home, url });
      const context = hookCommand({ shimPath: contextShim.path, home: p.home, url });
      return (event) => {
        if (event !== "SessionStart" && event !== "UserPromptSubmit") return `${tool} --tool`;
        const option = event === "UserPromptSubmit" && optIn ? " --prompt-line" : "";
        return `${context} --context ${event} ${shellQuote(runtime)} ${shellQuote(filter.path)}${option}`;
      };
    },
    preview: [
      contextShim.changes
        ? `Context shim: copy to ${contextShim.path} (0755)`
        : `Context shim: ${contextShim.path} is current`,
      filter.changes
        ? `Context filter: copy to ${filter.path} (0755)`
        : `Context filter: ${filter.path} is current`,
      ...contextNotes(optIn),
    ],
    install() {
      checkHookRuntime(runtime);
      installShim(p.home, FILTER_NAME, source);
      installShim(p.home, contextName, shimSource);
    },
  };
}

/** A settings file as it is and as it would be written; undefined is no file. */
export interface Change {
  before: string | undefined;
  after: string | undefined;
  /** Which hooks are the installer's; Claude Code's where not said. */
  isMine?: (handler: unknown) => boolean;
}

/**
 * Checks that the change keeps what is not Taskville's, prints it, then gets a yes: --yes, an
 * interactive answer, or a refusal. Every write of a settings file comes through here.
 */
export async function approve(
  p: Plan,
  { before, after, isMine }: Change,
  extra: string[],
  question: string,
): Promise<boolean> {
  if (!keepsTheRest(before, after, isMine)) {
    fail(
      `settings file ${p.target.shown} cannot be rewritten without changing something in it that is not Taskville's, so nothing was written; run the command again, and report it if it says the same`,
    );
  }
  p.io.stdout(`Settings file: ${showPath(p.target)}\n`);
  if (p.note !== undefined) p.io.stdout(`${p.note}\n`);
  for (const line of extra) p.io.stdout(`${line}\n`);
  p.io.stdout(settingsDiff(p.target.shown, before, after));
  if (p.values["dry-run"] === true) {
    p.io.stdout("Dry run: nothing was written.\n");
    return false;
  }
  if (p.values.yes === true) return true;
  if (p.io.confirm === undefined) {
    fail("not a terminal, so nothing was written; review the diff above and rerun with --yes");
  }
  const answer = await (p.io.confirm as (q: string) => Promise<boolean>)(question);
  if (!answer) fail("not confirmed; nothing was written");
  return true;
}

/** Refuses if the file changed while the user read the diff, or a link took its place. */
export function unchangedSince(p: Plan, before: SettingsState, left = "nothing was written"): void {
  const { path, shown } = p.target;
  if (p.scope === "project") {
    projectSettingsTarget(dirname(dirname(path)), basename(dirname(path)), basename(path));
  }
  if (!sameBytes(before.bytes, readBytes(path).bytes))
    fail(`settings file ${shown} changed while waiting; ${left}, rerun to see the new diff`);
  // An install replaces the backup and an uninstall removes it: only the one that was read.
  if (!sameBytes(before.backup, backupBytes(path)))
    fail(`the backup ${backupPath(path)} changed while waiting; ${left}, run the command again`);
}

/** A matcher that matches every occurrence: absent, "", or "*" (hooks reference). */
const matchesAll = (group: Record<string, unknown>) =>
  !Object.hasOwn(group, "matcher") || group.matcher === "" || group.matcher === "*";

/**
 * True when the file already has exactly one Taskville handler per event, running `command`, in a
 * group that matches every occurrence, and exactly one bridge `http` handler equal to `bridge`
 * under PermissionRequest, also in a group that matches every tool. A group someone narrowed with
 * a matcher does not count, so a reinstall restores full coverage (roborev 5200).
 */
function alreadyInstalled(
  settings: JsonObject,
  command: TelemetryCommand,
  bridge: JsonObject,
): boolean {
  const hooks = settings.hooks;
  if (hooks === null || typeof hooks !== "object" || Array.isArray(hooks)) return false;
  const found: { event: string; handler: Record<string, unknown>; all: boolean }[] = [];
  const bridges: { handler: Record<string, unknown>; all: boolean; event: string }[] = [];
  for (const [event, groups] of Object.entries(hooks)) {
    for (const group of groups as Record<string, unknown>[]) {
      const handlers = Array.isArray(group.hooks) ? group.hooks : [];
      for (const handler of handlers.filter(isTaskvilleHook)) {
        found.push({ event, handler: handler as Record<string, unknown>, all: matchesAll(group) });
      }
      for (const handler of handlers.filter(isTaskvilleBridgeHook)) {
        bridges.push({
          event,
          handler: handler as Record<string, unknown>,
          all: matchesAll(group),
        });
      }
    }
  }
  const [theBridge] = bridges;
  if (
    bridges.length !== 1 ||
    theBridge === undefined ||
    theBridge.event !== BRIDGE_HOOK_EVENT ||
    !theBridge.all ||
    JSON.stringify(theBridge.handler) !== JSON.stringify(bridge)
  ) {
    return false;
  }
  if (found.length !== HOOK_EVENTS.length) return false;
  const events = new Set(found.map((x) => x.event));
  return (
    HOOK_EVENTS.every((e) => events.has(e)) &&
    found.every((x) => x.all && isDeepStrictEqual(x.handler, telemetryHandler(command(x.event))))
  );
}

/** `first` runs after the yes and before the hooks are written; if it fails, they are not (`init`). */
/** The shim, the context shim and the filter. */
function shellHooks(p: Plan, url: string): Omit<HookFiles, "permission"> {
  const shimSource = renderTelemetryShim(readFileSync(SHIM_SOURCE, "utf8"));
  const shim = checkShim(p.home, SHIM_NAME, shimSource);
  const filter = planContextFilter(p, CONTEXT_SHIM_NAME, shimSource);
  // Both variables are always set: the hook runs in Claude Code's environment, where an inherited
  // TASKVILLE_URL or TASKVILLE_HOME would otherwise win over what was installed (roborev 5200).
  const command = filter.command(shim.path, url);
  return {
    command,
    changes: shim.changes || filter.changes,
    preview: [
      `Hook command: ${command("PreToolUse")}`,
      shim.changes ? `Shim: copy to ${shim.path} (0755)` : `Shim: ${shim.path} is current`,
      ...filter.preview,
    ],
    install() {
      filter.install();
      installShim(p.home, SHIM_NAME, shimSource);
    },
  };
}

/** `first` runs after the yes and before the hooks are written; if it fails, they are not (`init`). */
export async function install(
  io: Io,
  args: string[],
  first?: () => Promise<void>,
): Promise<number> {
  const p = plan(io, args, INSTALL_USAGE);
  const windows = onWindows(io);
  if (windows && p.values.otel === true) {
    fail(
      "--otel is not available on Windows yet: its headers helper is a shell script; nothing was written",
    );
  }
  const { url, port, hookTimeoutSeconds } = engineTarget(p);
  if (!isAbsolute(p.home)) fail(`the Taskville home ${p.home} is not absolute`);
  const files = windows ? programHooks(p, "claude-code", url) : shellHooks(p, url);
  const { command } = files;

  // Always the loopback IP, whatever host --url or $TASKVILLE_URL named: the engine listens on
  // 127.0.0.1 only, and "localhost" may resolve to ::1 (decision #284).
  const bridge = bridgeHookHandler({
    url: `http://127.0.0.1:${port}`,
    timeoutSeconds: hookTimeoutSeconds,
  });

  const { state, settings } = readSettings(p);
  // `--otel` (M5.12): the OpenTelemetry settings and the headers helper, on top of the hooks.
  const otel =
    p.values.otel === true
      ? (() => {
          const source = readFileSync(OTEL_HELPER_SOURCE, "utf8");
          const helper = checkShim(p.home, OTEL_HELPER_NAME, source);
          return {
            source,
            helper,
            command: hookCommand({
              shimPath: helper.path,
              home: p.home,
              url: `http://127.0.0.1:${port}`,
            }),
          };
        })()
      : undefined;
  // Claude Code runs one helper, and the backup may be of a file from before this one.
  if (
    otel !== undefined &&
    settings.otelHeadersHelper !== undefined &&
    installedOtel(settings) === undefined
  ) {
    fail(
      `settings file ${p.target.shown} has an otelHeadersHelper that is not Taskville's, and --otel would replace it, so nothing was written; take it out first, or install without --otel`,
    );
  }
  const lost =
    otel === undefined || holdsNothingOfOurs(settings)
      ? []
      : otelWouldLose(settings, backedUp(state));
  if (lost.length > 0) {
    fail(
      `settings file ${p.target.shown} sets ${lost.join(" and ")} in env since the backup was taken, and --otel would lose that, so nothing was written; run \`taskville uninstall claude-code\` for this project, which keeps it, then install with --otel again`,
    );
  }
  const hooksDone = alreadyInstalled(settings, command, bridge);
  const otelDone = otel === undefined || hasOtelSettings(settings, port, otel.command);
  const settingsDone = hooksDone && otelDone;
  if (
    settingsDone &&
    !files.changes &&
    otel?.helper.changes !== true &&
    p.values["dry-run"] !== true
  ) {
    io.stdout(`Already installed in ${showPath(p.target)}; nothing to change.\n`);
    return EXIT.ok;
  }
  let planned = hooksDone ? settings : addTaskvilleHooks(settings, command, bridge);
  if (otel !== undefined) planned = addOtelSettings(planned, port, otel.command);
  const next = settingsDone
    ? state.text
    : serialize(planned, detectIndent(state.text ?? ""), lineEnd(p, state.text));
  // Keep the original for a byte-for-byte uninstall, unless an earlier install's entries are
  // already in it (then the first install's backup, if any, is the original).
  const backUp = !settingsDone && holdsNothingOfOurs(settings);
  // Before the question, so that a dry run says it too (`init`); the backup is a copy of the file.
  if (windows && !settingsDone) checkReplaceable(p, state);
  const extra = [...files.preview, ...(backUp ? backupPreview(p.target.path, state) : [])];
  if (otel !== undefined) {
    extra.push(
      otel.helper.changes
        ? `OpenTelemetry headers helper: copy to ${otel.helper.path} (0755)`
        : `OpenTelemetry headers helper: ${otel.helper.path} is current`,
    );
  }
  const change = { before: state.text, after: next };
  if (!(await approve(p, change, extra, `Write these hooks to ${p.target.shown}?`))) {
    return p.values["dry-run"] === true ? EXIT.ok : EXIT.failure;
  }
  unchangedSince(p, state);
  // Only now is anything made, and before `first`: where it fails, nothing is added either.
  const undo = windows && !settingsDone ? prepareReplace(p, state) : undefined;
  if (first !== undefined) {
    try {
      await first();
      unchangedSince(p, state, "the hooks were not written");
    } catch (error) {
      undo?.();
      throw error;
    }
  }

  files.install();
  if (otel !== undefined) installShim(p.home, OTEL_HELPER_NAME, otel.source);
  if (!settingsDone && next !== undefined) {
    if (backUp) writeBackup(p.target.path, state);
    writeAtomic(p.target.path, next, state.mode);
  }
  io.stdout(
    `Installed Taskville hooks for ${HOOK_EVENTS.length} events and the permission bridge (${BRIDGE_HOOK_EVENT}) in ${showPath(p.target)}.\n`,
  );
  // Only the variable name and the token file's path: the token itself is never printed. The hint
  // sets the variable for the Claude Code launch only, not for the whole shell (decision #284).
  const token = join(p.home, "bridge-token");
  const example = windows
    ? `in PowerShell: $env:${BRIDGE_TOKEN_ENV} = (Get-Content -Raw -LiteralPath ${powershellQuote(token)}).Trim(); claude; Remove-Item Env:${BRIDGE_TOKEN_ENV}`
    : `env ${BRIDGE_TOKEN_ENV}="$(cat ${shellQuote(token)})" claude`;
  io.stdout(
    `To let Claude Code reach the bridge, start it with the token (file ${token}) for that launch only, for example${windows ? " " : ": "}${example}\n`,
  );
  if (otel !== undefined) {
    io.stdout(
      `OpenTelemetry export is set to ${url.replace(/localhost/, "127.0.0.1")}/v1/otlp; the engine keeps tokens and cost in memory (the token is read from ${join(p.home, "token")} by the headers helper, never written to settings).\n`,
    );
  }
  if (p.scope === "project") {
    io.stdout(
      "Note: .claude/settings.local.json holds machine-specific paths. Claude Code git-ignores it only when it creates the file itself, so add it to .gitignore if this project is a git repository.\n",
    );
  }
  return EXIT.ok;
}

/** The settings that the backup holds; none where there is no backup, or not one to read. */
function backedUp({ backup }: SettingsState): JsonObject {
  try {
    return parseSettings(backup?.toString() ?? "{}");
  } catch {
    return {};
  }
}

/** Whether an install into `settings` takes a new backup: they hold no hooks or export of ours. */
const holdsNothingOfOurs = (settings: JsonObject) =>
  removeTaskvilleHooks(settings).removed === 0 && removeOtelSettings(settings).removed === 0;

/** The first bridge `http` handler in `settings`, if any, so a restore rebuilds what was written. */
function installedBridge(settings: JsonObject): JsonObject | undefined {
  const hooks = settings.hooks;
  if (hooks === null || typeof hooks !== "object" || Array.isArray(hooks)) return undefined;
  for (const groups of Object.values(hooks)) {
    for (const group of groups as Record<string, unknown>[]) {
      const handler = (Array.isArray(group.hooks) ? group.hooks : []).find(isTaskvilleBridgeHook);
      if (handler !== undefined) return handler as JsonObject;
    }
  }
  return undefined;
}

export function notInstalled(p: Plan): void {
  p.io.stdout(`Taskville hooks are not installed in ${showPath(p.target)}; nothing to change.\n`);
  if (p.looked !== undefined) p.io.stdout(`${p.looked}\n`);
}

export async function uninstall(io: Io, args: string[]): Promise<number> {
  const p = plan(io, args, UNINSTALL_USAGE);
  const { state, settings } = readSettings(p);
  const hooksStripped = removeTaskvilleHooks(settings);
  const otelStripped = removeOtelSettings(hooksStripped.settings);
  const stripped = giveBackEnv(otelStripped.settings, settings, backedUp(state));
  const removed = hooksStripped.removed + otelStripped.removed;
  if (removed === 0) {
    notInstalled(p);
    return EXIT.ok;
  }

  // Byte-for-byte restore when the backup says what the file was and nothing else changed since.
  const backup = readBackup(p.target.path, onWindows(p.io));
  const indent = detectIndent(state.text ?? "");
  let next: string | undefined = serialize(stripped, indent, lineEnd(p, state.text));
  let how = "removing only Taskville's entries";
  if (backup === "" && Object.keys(stripped).length === 0) {
    next = undefined;
    how = "install created this file, so it is removed";
  } else if (backup !== undefined && backup !== "") {
    try {
      // Only when the file is exactly what install wrote from the backup: a formatting-only edit
      // since then must survive (roborev 5210).
      const command = installedTelemetryCommand(settings, isTaskvilleHook);
      const otel = installedOtel(settings);
      let restored = addTaskvilleHooks(parseSettings(backup), command, installedBridge(settings));
      if (otel !== undefined) {
        restored = addOtelSettings(restored, otel.port, otel.helper);
      }
      const written = serialize(restored, detectIndent(backup), lineEnd(p, backup));
      if (written === state.text) {
        next = backup;
        how = "restoring the original from the backup, byte for byte";
      }
    } catch {
      // An unreadable backup is ignored; the structural removal stands.
    }
  }
  if (onWindows(io) && next !== undefined) checkReplaceable(p, state);
  if (
    !(await approve(
      p,
      { before: state.text, after: next },
      [`Uninstall: ${how}.`],
      `Remove Taskville's hooks from ${p.target.shown}?`,
    ))
  ) {
    return p.values["dry-run"] === true ? EXIT.ok : EXIT.failure;
  }
  unchangedSince(p, state);
  if (onWindows(io) && next !== undefined) prepareReplace(p, state);

  if (next === undefined) removeFile(p.target.path);
  else writeAtomic(p.target.path, next, state.mode);
  removeFile(backupPath(p.target.path));
  const kept = onWindows(io) ? "hook program" : "shims";
  io.stdout(
    `Removed ${removed} Taskville hook entries from ${showPath(p.target)}. The ${kept} and context filter in ${join(p.home, "hooks")} are kept for other scopes.\n`,
  );
  return EXIT.ok;
}
