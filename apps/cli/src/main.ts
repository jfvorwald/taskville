#!/usr/bin/env -S node --max-semi-space-size=8
// `taskville`: the command-line client and the engine launcher (contracts/cli.md).

import { spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { type RunPowerShell, runPowerShell } from "@taskville/engine/src/config/private-files.ts";
import { pnpmStart, searchPathOnly } from "@taskville/engine/src/config/programs.ts";
import { demo } from "./commands/demo.ts";
import { doctor } from "./commands/doctor.ts";
import { events } from "./commands/events.ts";
import { importCommand } from "./commands/import.ts";
import { init } from "./commands/init.ts";
import { INSTALL_USAGE, install, UNINSTALL_USAGE, uninstall } from "./commands/install.ts";
import * as codex from "./commands/install-codex.ts";
import { project } from "./commands/projects.ts";
import { requests } from "./commands/requests.ts";
import { serve } from "./commands/serve.ts";
import { start } from "./commands/start.ts";
import { status } from "./commands/status.ts";
import { unpair } from "./commands/unpair.ts";
import { type WatchIo, watch } from "./commands/watch.ts";
import { drained, type Io } from "./context.ts";
import { CliError, EXIT } from "./errors.ts";
import { PACKAGE_ROOT } from "./package-root.ts";
import { piped } from "./piped.ts";
import { askHidden, askYes, firstLine } from "./watch/ask.ts";
import { runSystem } from "./watch/keep/service.ts";

// Before anything is started by name: `git` in `init`, the browser, `pnpm`.
searchPathOnly();

/** The repository root when running from a source checkout (this file is apps/cli/src/main.ts). */
const REPO_ROOT = fileURLToPath(new URL("../../../", import.meta.url));

export type { Io } from "./context.ts";

/** As much of `process.parentPort` as is used here: plain Node has none. */
interface ParentPort {
  on(event: "message", listener: (message: { data: unknown }) => void): void;
}

function readField(file: string, field: string): string | undefined {
  try {
    const value = (JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>)[field];
    return typeof value === "string" ? value : undefined;
  } catch {
    return undefined;
  }
}

/** `taskville <version> (<release id>)`; the release id is "dev" where no release.json exists. */
export function versionLine(packageRoot: string = PACKAGE_ROOT): string {
  const version = readField(join(packageRoot, "package.json"), "version") ?? "unknown";
  const releaseId = readField(join(packageRoot, "release.json"), "id") ?? "dev";
  return `taskville ${version} (${releaseId})\n`;
}

const USAGE = `Usage: taskville <command> [options]

Commands:
  init [--name <name>] [--yes] [--no-hooks]   Add this Git repository as a project and offer the hooks
      [--ask-first]                           Show everything it would add, and add nothing before the yes
  doctor                                      Check Node, web client, engine, hooks, shim, curl, project
  start [--port N] [--no-open] [--verbose]    Run the engine and open the browser to pair
  serve --headless [--port N] [--verbose]     Run the engine on 127.0.0.1
  project add --name <name> [--id <id>] [--root <dir>]...
  project list
  status --project <id> [--all]               Agents as an indented tree
  events ingest --file <path.jsonl>           Post events from a JSONL file
  events follow --project <id> [--after N]    Stream events
  events follow --all                         Stream every project's events
  requests [--project <id>] [--all]           List pending requests (read-only)
  import git|transcripts [--project <id>] [--root <path>]   Import history into an archive timeline
      (you start it; transcripts are read for the root from CLAUDE_CONFIG_DIR or ~/.claude and stored redacted)
  unpair                                      Revoke every paired browser
  watch on [--relay <url>] [--keep] [--yes]   Show what would be shared with others, ask, and share it
                                              (--keep: again after a restart; shows what it writes)
  watch off | watch status                    End the sharing; what is shared now
  watch name [(--project <id> | --sessions) --name <name>]   The names the others see
  install claude-code|codex --scope user|project [--project-dir <dir>] [--yes] [--dry-run]
  uninstall claude-code|codex --scope user|project [--project-dir <dir>] [--yes] [--dry-run]
  demo run --offline --seed <n> --duration <t> [--pace <pace>] [--scenario <default|breaks>]
  demo [start] [--project <id>] [--seed <n>] [--pace <pace>] [--speed <x>] [--duration <t>] [--scenario <default|breaks>]

Global options: --home <dir>, --url <base>, --json
`;

/** What the system starts, and nobody has to type: told to who asks for it by name. */
const STARTED = `  watch run [--home <dir>]                    What \`watch on --keep\` has the system start: shares what is kept`;

/** The two tools take options of their own, which the one line of USAGE for both leaves out. */
const TOOLS = [INSTALL_USAGE, UNINSTALL_USAGE, codex.INSTALL_USAGE, codex.UNINSTALL_USAGE].map(
  (usage) => usage.replace("taskville", " "),
);

const isHelp = (arg: string | undefined): boolean => arg === "--help" || arg === "-h";

/**
 * The lines of USAGE about `name`: those about its subcommand `sub` where it has lines of its own,
 * and all of them otherwise.
 */
function commandUsage(name: string, sub: string | undefined): string {
  const [head, commands = "", globals] = USAGE.split(/\n\n(?:Commands:\n)?/);
  const isOwn = (block: string) => block.startsWith(`  ${name} `);
  const own = commands.split(/\n(?= {2}\S)/).filter(isOwn);
  // A block's first line names what it is about, as in `watch off | watch status`.
  const about = new RegExp(`(?:^ {2}|\\| )${name} \\[?([a-z][a-z|-]*)`, "g");
  const named = [...own, STARTED]
    .filter(isOwn)
    .filter((block) =>
      [...(block.split("\n")[0] as string).matchAll(about)].some((found) =>
        (found[1] as string).split("|").includes(sub ?? ""),
      ),
    );
  const tool = TOOLS.filter((line) => line.startsWith(`  ${name} ${sub} `));
  const shown = [tool, named, own].find((blocks) => blocks.length > 0) ?? [];
  return `${head}\n\n${shown.join("\n")}\n\n${globals}`;
}

const COMMANDS: Record<string, (io: Io, args: string[]) => Promise<number>> = {
  start,
  serve,
  project,
  status,
  events,
  requests,
  import: importCommand,
  unpair,
  watch,
  demo,
  install: (io, args) => (args[0] === "codex" ? codex.installCodex(io, args) : install(io, args)),
  uninstall: (io, args) =>
    args[0] === "codex" ? codex.uninstallCodex(io, args) : uninstall(io, args),
  init,
  doctor,
};

/** The folder the user ran the command from: pnpm sets INIT_CWD to it before changing directory. */
export function resolveCwd(
  env: Record<string, string | undefined>,
  processCwd: string,
  checkoutRoot?: string,
): string {
  const initCwd = env.INIT_CWD;
  // pnpm moves the process into the checkout; anywhere else INIT_CWD is a stale inherited value.
  const underPnpm = checkoutRoot === undefined || resolve(processCwd) === resolve(checkoutRoot);
  if (underPnpm && initCwd !== undefined && initCwd !== "" && isAbsolute(initCwd)) {
    try {
      if (statSync(initCwd).isDirectory()) return initCwd;
    } catch {
      // Missing or unreadable: use the process folder.
    }
  }
  return processCwd;
}

export function run(argv: string[], io: WatchIo): Promise<number> {
  // First of all or not at all: for the desktop app, not for a person.
  return argv[0] === "--piped"
    ? runCommand(argv.slice(1), piped(io, process.stdin))
    : runCommand(argv, io);
}

async function runCommand(argv: string[], io: WatchIo): Promise<number> {
  // Global options may lead: move them in front of the first option (after any subcommand and
  // positional target), so options written later, including repeated globals, still win.
  const leading: string[] = [];
  let at = 0;
  while (at < argv.length) {
    const arg = argv[at] as string;
    if (arg === "--json" || /^--(home|url)=/.test(arg)) leading.push(arg);
    else if ((arg === "--home" || arg === "--url") && at + 1 < argv.length)
      leading.push(arg, argv[++at] as string);
    else break;
    at++;
  }
  if (argv[at] === "--version") {
    io.stdout(versionLine());
    return EXIT.ok;
  }
  const [name, ...rest] = argv.slice(at);
  const firstOption = rest.findIndex((arg) => arg.startsWith("-"));
  const insertAt = firstOption === -1 ? rest.length : firstOption;
  const args = [...rest.slice(0, insertAt), ...leading, ...rest.slice(insertAt)];
  const command = name === undefined ? undefined : COMMANDS[name];
  if (command === undefined || !Object.hasOwn(COMMANDS, name ?? "")) {
    if (isHelp(name)) {
      io.stdout(USAGE);
      return EXIT.ok;
    }
    io.stderr(name === undefined ? USAGE : `Unknown command "${name}"\n${USAGE}`);
    return EXIT.failure;
  }
  // Asked for help, a command does nothing: nothing is read, asked or started.
  if (rest.some(isHelp)) {
    io.stdout(commandUsage(name as string, rest[0]));
    return EXIT.ok;
  }
  try {
    return await command(io, args);
  } catch (error) {
    if (error instanceof CliError) {
      io.stderr(`taskville: ${error.message}\n`);
      return error.code;
    }
    io.stderr(`taskville: ${(error as Error).stack ?? String(error)}\n`);
    return EXIT.failure;
  }
}

if (import.meta.main) {
  // An installed release package (release.json beside package.json) always serves its own client:
  // an inherited TASKVILLE_WEB_DIR must not swap in another one, and there is no source to build.
  const installedRelease = existsSync(join(PACKAGE_ROOT, "release.json"));
  if (installedRelease) delete process.env.TASKVILLE_WEB_DIR;
  const controller = new AbortController();
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const)
    process.once(signal, () => controller.abort());
  // The desktop app's engine is a utility process of Electron's, with a port that only the process
  // that started it holds. Windows has no signal to ask it to stop with (contracts/desktop.md).
  const { parentPort } = process as { parentPort?: ParentPort };
  parentPort?.on("message", ({ data }) => {
    if (data === "stop") controller.abort();
  });
  // The reader of a pipe left (`| head`): nobody is there for more output, so stop as for SIGINT.
  process.stdout.on("error", (error: NodeJS.ErrnoException) => {
    if (error.code !== "EPIPE") throw error;
    controller.abort();
  });
  run(process.argv.slice(2), {
    stdout: (text) => process.stdout.write(text),
    stderr: (text) => process.stderr.write(text),
    drained: () => drained(process.stdout, controller.signal),
    env: process.env,
    cwd: resolveCwd(process.env, process.cwd(), REPO_ROOT),
    signal: controller.signal,
    // y/N (install, uninstall and `watch on`).
    confirm: process.stdin.isTTY
      ? (question: string, signal?: AbortSignal) =>
          askYes(question, process.stdin, process.stderr, signal)
      : undefined,
    stdin: process.stdin,
    readSecret: (question, signal) =>
      process.stdin.isTTY
        ? askHidden(question, process.stdin, process.stderr, signal)
        : firstLine(process.stdin, signal),
    stdoutIsTTY: process.stdout.isTTY === true,
    openUrl: (url: string) => openUrl(url),
    // What `watch on --keep` writes into the service: this Node and this entry, wherever they are.
    services: {
      node: process.execPath,
      script: fileURLToPath(import.meta.url),
      uid: process.getuid?.(),
      run: runSystem,
    },
    scheduleCleanup: (cleanup, delayMs) => {
      setTimeout(cleanup, delayMs).unref();
    },
    sourceCheckout: !installedRelease && existsSync(join(REPO_ROOT, "apps/web/package.json")),
    buildWeb,
  }).then((code) => {
    process.exitCode = code;
    // Interrupted while the reader of stdout takes nothing: what it holds would keep Node alive.
    if (controller.signal.aborted && process.stdout.writableLength > 0) process.exit(code);
  });
}

/**
 * Runs a program with an argv array (never a shell string), detached. Resolves only when it
 * exits 0; rejects on a nonzero exit or if it cannot start, so the caller can fall back.
 */
export function spawnOpener(
  command: string,
  args: string[],
  spawnFn: typeof spawn = spawn,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawnFn(command, args, { detached: true, stdio: "ignore" });
    child.unref();
    child.once("error", reject);
    child.once("close", (code) =>
      code === 0 ? resolve() : reject(new Error(`${command} exited with code ${code}`)),
    );
  });
}

/** An AppleScript `open location` statement for `url`; backslash and double quote are escaped. */
export function appleScriptOpenLocation(url: string): string {
  return `open location "${url.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

/**
 * Opens a URL in the default browser. On macOS the URL goes to `osascript` on stdin, never on
 * argv, because argv is visible to other local users and the http link carries the one-time
 * pairing code (roborev 7127). Elsewhere the program gets `url`, which `start` makes the file://
 * URL of a private redirect page: on Linux `xdg-open`, on Windows the default browser itself.
 */
export function openUrl(
  url: string,
  platform: string = process.platform,
  spawnFn: typeof spawn = spawn,
  run: RunPowerShell = runPowerShell,
): Promise<void> {
  const opener = openerCommand(platform, url, run);
  if (opener === undefined) return Promise.reject(new Error("no default browser was found"));
  const { command, args } = opener;
  if (platform === "win32") {
    // A browser that was not running stays running, so having started is all there is to wait for.
    return new Promise((resolve, reject) => {
      const child = spawnFn(command, args, { detached: true, stdio: "ignore" });
      child.unref();
      child.once("error", reject);
      child.once("spawn", () => resolve());
    });
  }
  if (platform !== "darwin") return spawnOpener(command, args, spawnFn);
  return new Promise((resolve, reject) => {
    const child = spawnFn(command, args, { detached: true, stdio: ["pipe", "ignore", "ignore"] });
    child.unref();
    child.once("error", reject);
    child.once("close", (code) =>
      code === 0 ? resolve() : reject(new Error(`${command} exited with code ${code}`)),
    );
    // A dead child must surface as its exit code, not as an unhandled EPIPE.
    child.stdin?.on("error", () => {});
    child.stdin?.end(`${appleScriptOpenLocation(url)}\n`);
  });
}

/**
 * Prints the command that opens a web link: the program the person chose for `http`. Windows would
 * open the redirect page, a file, with whatever it has for `.html` instead, which need not be a
 * browser, and may be nothing.
 */
const DEFAULT_BROWSER = `
$ErrorActionPreference = 'Stop'
$read = { param($key, $name) [Microsoft.Win32.Registry]::GetValue($key, $name, $null) }
$http = 'HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\Shell\\Associations\\UrlAssociations\\http\\'
$id = & $read ($http + 'UserChoiceLatest\\ProgId') 'ProgId'
if (-not $id) { $id = & $read ($http + 'UserChoice') 'ProgId' }
if ($id -match '^[A-Za-z0-9._+-]+$') {
  $command = & $read ('HKEY_CLASSES_ROOT\\' + $id + '\\shell\\open\\command') ''
  $out = [IO.StreamWriter]::new([Console]::OpenStandardOutput(), [Text.UTF8Encoding]::new($false))
  $out.Write([string]$command)
  $out.Flush()
}
`;

/**
 * The program and arguments of a Windows open command, with `url` where it takes one; undefined
 * unless it names a program on a drive.
 */
function browserCommand(
  line: string,
  url: string,
): { command: string; args: string[] } | undefined {
  const [, quoted, bare, rest = ""] = /^\s*(?:"([^"]*)"|(\S+))(.*)$/s.exec(line) ?? [];
  const command = quoted ?? bare;
  if (command === undefined || !/^[A-Za-z]:\\.*\.exe$/i.test(command)) return undefined;
  const given = [...rest.matchAll(/"([^"]*)"|(\S+)/g)].map(
    ([, inQuotes, plain]) => inQuotes ?? plain,
  );
  const args = given.filter((arg): arg is string => arg !== undefined && arg !== "%*");
  const slot = /%[1lL]/g;
  return args.some((arg) => arg.search(slot) !== -1)
    ? { command, args: args.map((arg) => arg.replace(slot, () => url)) }
    : { command, args: [...args, url] };
}

/**
 * The program and argv that open a URL on a platform; macOS reads its script from stdin.
 * Undefined on Windows where there is no default browser to start.
 */
export function openerCommand(
  platform: string,
  url: string,
  run: RunPowerShell = runPowerShell,
): { command: string; args: string[] } | undefined {
  if (platform === "darwin") return { command: "osascript", args: ["-"] };
  if (platform === "win32") return browserCommand(run(DEFAULT_BROWSER, {}) ?? "", url);
  return { command: "xdg-open", args: [url] };
}

/** How much of the build's stderr is kept: the last 8 KB. */
const BUILD_STDERR_BYTES = 8192;

/** Ends a build and everything it started: `pnpm` alone would leave the bundler running. */
function endBuild(pid: number): void {
  if (process.platform === "win32") {
    const root = process.env.SystemRoot ?? "C:\\Windows";
    spawnSync(`${root}\\System32\\taskkill.exe`, ["/T", "/F", "/PID", String(pid)], {
      stdio: "ignore",
      windowsHide: true,
    });
    return;
  }
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    // Already ended.
  }
}

/** Builds the web client from the repository root (source checkout only); `signal` ends it. */
function buildWeb(signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error("The build was not started"));
      return;
    }
    const pnpm = pnpmStart(["--filter", "@taskville/web", "build"]);
    const child = spawn(pnpm.command, pnpm.args, {
      cwd: REPO_ROOT,
      shell: pnpm.shell,
      stdio: ["ignore", "ignore", "pipe"],
      // A process group of its own, which can be ended as a whole. Windows ends the tree instead.
      detached: process.platform !== "win32",
    });
    const end = () => {
      if (child.pid !== undefined) endBuild(child.pid);
    };
    signal?.addEventListener("abort", end, { once: true });
    let stderr = "";
    child.stderr?.setEncoding("utf8");
    child.stderr?.on("data", (chunk: string) => {
      stderr = (stderr + chunk).slice(-BUILD_STDERR_BYTES);
    });
    child.once("error", reject);
    child.once("close", (code) => {
      signal?.removeEventListener("abort", end);
      if (code === 0) resolve();
      else reject(Object.assign(new Error(`pnpm build exited with code ${code}`), { stderr }));
    });
  });
}
