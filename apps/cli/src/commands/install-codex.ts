import { readFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import type { Io } from "../context.ts";
import { EXIT } from "../errors.ts";
import {
  approve,
  engineTarget,
  fail,
  lineEnd,
  notInstalled,
  onWindows,
  type Plan,
  plan,
  planContextFilter,
  programHooks,
  readSettings,
  showPath,
  unchangedSince,
} from "./install.ts";
import {
  backupPath,
  backupPreview,
  checkShim,
  installShim,
  readBackup,
  removeBackup,
  removeFile,
  writeAtomic,
  writeBackup,
} from "./install-files.ts";
import {
  CODEX_ASYNC_EVENTS,
  CODEX_SYNC_EVENTS,
  commandMarker,
  detectIndent,
  type HookFiles,
  hookCommand,
  installedTelemetryCommand,
  isCodexProgramCommand,
  type Json,
  type JsonObject,
  parseSettings,
  put,
  removeTaskvilleHooks,
  renderTelemetryShim,
  serialize,
  type TelemetryCommand,
} from "./install-settings.ts";
import { checkReplaceable, prepareReplace } from "./install-windows.ts";

// `taskville install codex` and `taskville uninstall codex` (A1.02, docs/spikes/S-5-codex.md
// "Recommendation"). Adds Taskville's hooks to <HOME>/.codex/hooks.json or
// <project>/.codex/hooks.json and never touches config.toml. Codex runs a new hook only after the
// user trusts it in `/hooks`, so the installer says so. Same rules as the Claude Code installer:
// the exact diff first, a yes before any write, the user's own hooks and unknown keys kept, a
// reinstall that changes nothing. Uninstall removes only Taskville's entries; a file is removed
// only where the backup says install made it and nothing else is in it.

const INSTALL_USAGE =
  "taskville install codex --scope user|project [--project-dir <dir>] [--yes] [--dry-run] [--home <dir>] [--url <base>] [--prompt-line]";
const UNINSTALL_USAGE =
  "taskville uninstall codex --scope user|project [--project-dir <dir>] [--yes] [--dry-run] [--home <dir>]";

/** The forwarder's hook: synchronous, because its answer is the decision. */
export const CODEX_PERMISSION_EVENT = "PermissionRequest";

/** Seconds a synchronous telemetry hook may run (the shim's waits total about 2 s at worst). */
export const SYNC_TIMEOUT_SECONDS = 3;
/** Seconds the forwarder may run: the engine's 5 s Codex hold window plus a 5 s margin. */
export const PERMISSION_TIMEOUT_SECONDS = 10;

export const CODEX_SHIM_NAME = "taskville-codex-shim.sh";
const CONTEXT_SHIM_NAME = "taskville-codex-context.sh";
export const CODEX_PERMISSION_NAME = "taskville-codex-permission.sh";

const SHIM_SOURCE = new URL("../../hooks/codex-shim.sh", import.meta.url);
const PERMISSION_SOURCE = new URL("../../hooks/codex-permission-bridge.sh", import.meta.url);

const SHIM_MARKER = commandMarker(CODEX_SHIM_NAME, "shim");
const CONTEXT_MARKER = commandMarker(CONTEXT_SHIM_NAME, "context");
const PERMISSION_MARKER = commandMarker(CODEX_PERMISSION_NAME);

/** True for a command handler this installer wrote. */
export function isTaskvilleCodexHook(handler: unknown): boolean {
  if (handler === null || typeof handler !== "object" || Array.isArray(handler)) return false;
  const h = handler as Record<string, unknown>;
  return (
    h.type === "command" &&
    typeof h.command === "string" &&
    (SHIM_MARKER.test(h.command) ||
      CONTEXT_MARKER.test(h.command) ||
      PERMISSION_MARKER.test(h.command) ||
      isCodexProgramCommand(h.command))
  );
}

interface Commands {
  shim: TelemetryCommand;
  permission: string;
}

/** Settings with exactly one Taskville handler per event: the shim, and the forwarder for PermissionRequest. */
export function addCodexHooks(settings: JsonObject, commands: Commands): JsonObject {
  const base = removeTaskvilleHooks(settings, isTaskvilleCodexHook).settings;
  const own = (hooks: JsonObject, event: string): Json[] =>
    Object.hasOwn(hooks, event) ? (hooks[event] as Json[]) : [];
  let hooks: JsonObject =
    Object.hasOwn(base, "hooks") && typeof base.hooks === "object"
      ? (base.hooks as JsonObject)
      : {};
  const add = (event: string, handler: JsonObject) => {
    hooks = put(hooks, event, [...own(hooks, event), { hooks: [handler] }]);
  };
  for (const event of CODEX_ASYNC_EVENTS) {
    add(event, { type: "command", command: commands.shim(event), async: true });
  }
  for (const event of CODEX_SYNC_EVENTS) {
    add(event, { type: "command", command: commands.shim(event), timeout: SYNC_TIMEOUT_SECONDS });
  }
  add(CODEX_PERMISSION_EVENT, {
    type: "command",
    command: commands.permission,
    timeout: PERMISSION_TIMEOUT_SECONDS,
  });
  return put(base, "hooks", hooks);
}

/** The shim, the permission forwarder, the context shim and the filter. */
function shellHooks(p: Plan, url: string): HookFiles {
  const shimSource = renderTelemetryShim(readFileSync(SHIM_SOURCE, "utf8"));
  const permissionSource = readFileSync(PERMISSION_SOURCE, "utf8");
  const shim = checkShim(p.home, CODEX_SHIM_NAME, shimSource);
  const permission = checkShim(p.home, CODEX_PERMISSION_NAME, permissionSource);
  const filter = planContextFilter(p, CONTEXT_SHIM_NAME, shimSource);
  // Both variables are always set, so an inherited TASKVILLE_URL or TASKVILLE_HOME in Codex's
  // environment cannot win over what was installed.
  const command = filter.command(shim.path, url);
  const permissionCommand = hookCommand({ shimPath: permission.path, home: p.home, url });
  return {
    command,
    permission: permissionCommand,
    changes: shim.changes || permission.changes || filter.changes,
    preview: [
      `Hook command: ${command("PreToolUse")}`,
      `Permission command: ${permissionCommand}`,
      shim.changes ? `Shim: copy to ${shim.path} (0755)` : `Shim: ${shim.path} is current`,
      permission.changes
        ? `Permission forwarder: copy to ${permission.path} (0755)`
        : `Permission forwarder: ${permission.path} is current`,
      ...filter.preview,
    ],
    install() {
      filter.install();
      installShim(p.home, CODEX_SHIM_NAME, shimSource);
      installShim(p.home, CODEX_PERMISSION_NAME, permissionSource);
    },
  };
}

export async function installCodex(io: Io, args: string[]): Promise<number> {
  const p = plan(io, args, INSTALL_USAGE, "codex");
  const { url } = engineTarget(p);
  if (!isAbsolute(p.home)) fail(`the Taskville home ${p.home} is not absolute`);
  const files = onWindows(io) ? programHooks(p, "codex", url) : shellHooks(p, url);
  const commands: Commands = { shim: files.command, permission: files.permission };

  const { state, settings } = readSettings(p);
  const planned = addCodexHooks(settings, commands);
  const settingsDone = JSON.stringify(planned) === JSON.stringify(settings);
  if (settingsDone && !files.changes && p.values["dry-run"] !== true) {
    io.stdout(`Already installed in ${showPath(p.target)}; nothing to change.\n`);
    return EXIT.ok;
  }
  const next = settingsDone
    ? state.text
    : serialize(planned, detectIndent(state.text ?? ""), lineEnd(p, state.text));
  // Keep the original for a byte-for-byte uninstall, unless an earlier install's entries are
  // already in the file (then the first install's backup, if any, is the original).
  const backUp =
    !settingsDone && removeTaskvilleHooks(settings, isTaskvilleCodexHook).removed === 0;
  if (onWindows(io) && !settingsDone) checkReplaceable(p, state);
  const extra = [...files.preview, ...(backUp ? backupPreview(p.target.path, state) : [])];
  const change = { before: state.text, after: next, isMine: isTaskvilleCodexHook };
  if (!(await approve(p, change, extra, `Write these hooks to ${p.target.shown}?`))) {
    return p.values["dry-run"] === true ? EXIT.ok : EXIT.failure;
  }
  unchangedSince(p, state);
  if (onWindows(io) && !settingsDone) prepareReplace(p, state);

  files.install();
  if (!settingsDone && next !== undefined) {
    if (backUp) writeBackup(p.target.path, state);
    writeAtomic(p.target.path, next, state.mode);
  }
  io.stdout(
    `Installed Taskville hooks for ${CODEX_ASYNC_EVENTS.length + CODEX_SYNC_EVENTS.length} events and the permission forwarder (${CODEX_PERMISSION_EVENT}) in ${showPath(p.target)}.\n`,
  );
  io.stdout(
    "Codex runs a new hook only after you trust it: start Codex, open /hooks, and trust the Taskville hooks.\n",
  );
  if (p.scope === "project") {
    io.stdout(
      "Note: .codex/hooks.json holds local paths of this machine, so it should not be committed. Add it, and the .taskville-backup file beside it, to .gitignore if this project is a git repository.\n",
    );
  }
  return EXIT.ok;
}

export async function uninstallCodex(io: Io, args: string[]): Promise<number> {
  const p = plan(io, args, UNINSTALL_USAGE, "codex");
  const { state, settings } = readSettings(p);
  const { settings: stripped, removed } = removeTaskvilleHooks(settings, isTaskvilleCodexHook);
  if (removed === 0) {
    notInstalled(p);
    return EXIT.ok;
  }
  // Byte-for-byte restore when the backup says what the file was and nothing else changed since.
  const backup = readBackup(p.target.path, onWindows(p.io));
  let next: string | undefined = serialize(
    stripped,
    detectIndent(state.text ?? ""),
    lineEnd(p, state.text),
  );
  let how = "removing only Taskville's entries";
  // The empty backup says install made the file; it goes only if nothing else is in it.
  if (backup === "" && Object.keys(stripped).length === 0) {
    next = undefined;
    how = "install created this file, so it is removed";
  } else if (backup !== undefined && backup !== "") {
    try {
      const command = installedTelemetryCommand(settings, isTaskvilleCodexHook);
      const restored = serialize(
        addCodexHooks(parseSettings(backup), {
          shim: command,
          permission: command(CODEX_PERMISSION_EVENT) as string,
        }),
        detectIndent(backup),
        lineEnd(p, backup),
      );
      if (restored === state.text) {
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
      { before: state.text, after: next, isMine: isTaskvilleCodexHook },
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
  if (!removeBackup(p.target.path, state.backup)) {
    io.stdout(`${backupPath(p.target.path)} changed meanwhile, so it was left there.\n`);
  }
  io.stdout(
    `Removed ${removed} Taskville hook entries from ${showPath(p.target)}. The scripts and context filter in ${join(p.home, "hooks")} are kept for other scopes.\n`,
  );
  return EXIT.ok;
}
