// What the proof of a build needs: where things are in it, copies of it, a throwaway person to
// start it, and a look at what it left running.
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import {
  existsSync,
  linkSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { type AddressInfo, createServer } from "node:net";
import { dirname, join, parse } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { powershellQuote, shellQuote } from "../../../cli/src/commands/install-settings.ts";
import { runPowerShell } from "../../../engine/src/config/private-files.ts";
import { openCompileCache } from "../pack/compile-cache.ts";
import { type Fuse, writeFuses } from "../pack/fuses.ts";

export const MAC = process.platform === "darwin";
export const WINDOWS = process.platform === "win32";
/** Linux starts it without a screen. Elsewhere the window is shown. */
export const SCREEN =
  MAC || WINDOWS ? [] : ["--ozone-platform=headless", "--ozone-override-screen-size=1920,1080"];

export const system32 = (program: string) =>
  join(process.env.SystemRoot ?? "C:\\Windows", "System32", program);

export const say = (text: string) => process.stdout.write(`${text}\n`);
export const part = (title: string) => say(`\n== ${title}`);
export function ok(what: string, holds: unknown): void {
  if (!holds) throw new Error(`NOT TRUE: ${what}`);
  say(`ok  ${what}`);
}

export async function until<T>(
  what: string,
  probe: () => T | Promise<T>,
  ms = 30_000,
): Promise<NonNullable<T>> {
  const deadline = Date.now() + ms;
  let why = "";
  for (;;) {
    try {
      const found = await probe();
      if (found) return found as NonNullable<T>;
    } catch (error) {
      why = ` (${(error as Error).message.split("\n")[0]})`;
    }
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}${why}`);
    await sleep(100);
  }
}
export const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

export async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as AddressInfo;
  await new Promise((done) => server.close(done));
  return port;
}

/** Whether something answers HTTP on this port of this computer. */
export const listening = (port: number) =>
  fetch(`http://127.0.0.1:${port}/json/version`).then(
    () => true,
    () => false,
  );

export interface Layout {
  root: string;
  /** What a person starts. */
  start: string;
  /** The program that it starts: on Linux the start script is not that program. */
  program: string;
  /** The file that holds the fuses. */
  fused: string;
  app: string;
  node: string;
}

export function layoutOf(root: string): Layout {
  if (WINDOWS) {
    const program = join(root, "Taskville.exe");
    return {
      root,
      start: program,
      program,
      fused: program,
      app: join(root, "resources/app"),
      node: join(root, "resources/node/node.exe"),
    };
  }
  if (!MAC) {
    return {
      root,
      start: join(root, "Taskville"),
      program: join(root, "taskville-bin"),
      fused: join(root, "taskville-bin"),
      app: join(root, "resources/app"),
      node: join(root, "resources/node/bin/node"),
    };
  }
  const contents = join(root, "Taskville.app/Contents");
  return {
    root,
    start: join(contents, "MacOS/Taskville"),
    program: join(contents, "MacOS/Taskville"),
    fused: join(contents, "Frameworks/Electron Framework.framework/Versions/A/Electron Framework"),
    app: join(contents, "Resources/app"),
    node: join(contents, "Resources/node/bin/node"),
  };
}

export interface Change {
  fuses?: Partial<Record<Fuse, boolean>>;
  /** Replaced by an empty file: no switch is refused. */
  guard?: false;
  /** Replaced by an empty file: the app keeps the environment it was given. */
  environment?: false;
  /** Windows: the name of Node's compile cache put back into the program. */
  compileCache?: true;
}

/** Set where Chromium's helper has to belong to root: then every copy's helper has to. */
let ownHelper: ((root: string) => void) | undefined;
export function helperForEveryCopy(give: (root: string) => void): void {
  ownHelper = give;
}

/** A new name for each file of a folder: Windows has no `cp -al`. */
function linkTree(from: string, to: string): void {
  mkdirSync(to);
  for (const entry of readdirSync(from, { withFileTypes: true })) {
    if (entry.isDirectory()) linkTree(join(from, entry.name), join(to, entry.name));
    else linkSync(join(from, entry.name), join(to, entry.name));
  }
}

/** A way to `folder` by another name: a junction on Windows, which needs no right to make. */
export function linkTo(folder: string, path: string): string {
  symlinkSync(folder, path, "junction");
  return path;
}

/** A copy of the build with something switched back on. */
export function variant(build: Layout, root: string, change: Change): Layout {
  // Links where they can be: Linux makes none to a file of root's, such as that helper.
  if (WINDOWS) linkTree(build.root, root);
  else execFileSync("cp", [MAC ? "-Rpc" : ownHelper ? "-a" : "-al", build.root, root]);
  ownHelper?.(root);
  const at = layoutOf(root);
  const replace = (file: string, content: Buffer | string) => {
    const mode = MAC || WINDOWS ? {} : { mode: 0o755 };
    rmSync(file);
    writeFileSync(file, content, mode);
  };
  if (change.fuses !== undefined || change.compileCache === true) {
    const bytes = readFileSync(at.fused);
    if (change.fuses !== undefined) writeFuses(bytes, change.fuses);
    if (change.compileCache === true) openCompileCache(bytes);
    replace(at.fused, bytes);
  }
  if (change.guard === false) replace(join(at.app, "guard.js"), "");
  if (change.environment === false) replace(join(at.app, "environment.js"), "");
  if (MAC)
    execFileSync("codesign", ["--force", "--deep", "--sign", "-", join(root, "Taskville.app")]);
  return at;
}

export interface Person {
  dir: string;
  /** The Taskville home. */
  home: string;
  profile: string;
  env: Record<string, string>;
}

/**
 * Someone with nothing: a home folder of their own, and a PATH with what the system brings, so
 * that no Node or pnpm of this computer is found.
 */
export function person(dir: string): Person {
  const env: Record<string, string> = WINDOWS
    ? windowsSurroundings(dir)
    : {
        HOME: join(dir, "user"),
        XDG_CONFIG_HOME: join(dir, "user/.config"),
        XDG_CACHE_HOME: join(dir, "user/.cache"),
        XDG_DATA_HOME: join(dir, "user/.local/share"),
        TMPDIR: join(dir, "tmp"),
        PATH: "/usr/bin:/bin",
        LANG: "C.UTF-8",
      };
  const made = WINDOWS ? ["USERPROFILE", "APPDATA", "LOCALAPPDATA", "TEMP"] : ["HOME", "TMPDIR"];
  for (const name of made) mkdirSync(env[name] as string, { recursive: true, mode: 0o700 });
  // Where the libraries or the graphics card of this computer need saying, and its display, which
  // drawing uses even while no window is put on it.
  const kept = ["LD_LIBRARY_PATH", "GALLIUM_DRIVER", "DISPLAY", "XAUTHORITY"];
  for (const name of WINDOWS ? [] : kept) {
    const value = process.env[name];
    if (value !== undefined) env[name] = value;
  }
  return {
    dir,
    home: join(dir, "user/.taskville"),
    profile: join(dir, "user/profile"),
    env,
  };
}

/** The folder of the Git that this computer has: the app's commands look for it, as a person's do. */
function gitFolder(): string[] {
  const found = (process.env.PATH ?? "")
    .split(";")
    .find((folder) => folder !== "" && existsSync(join(folder, "git.exe")));
  return found === undefined ? [] : [found];
}

/** What Windows names for every program, and a user folder of this person's own. */
function windowsSurroundings(dir: string): Record<string, string> {
  const user = join(dir, "user");
  const system = process.env.SystemRoot ?? "C:\\Windows";
  const env: Record<string, string> = {
    HOME: user,
    USERPROFILE: user,
    HOMEDRIVE: parse(user).root.slice(0, 2),
    HOMEPATH: user.slice(2),
    APPDATA: join(user, "AppData", "Roaming"),
    LOCALAPPDATA: join(user, "AppData", "Local"),
    TEMP: join(dir, "tmp"),
    TMP: join(dir, "tmp"),
    PATH: [
      system32(""),
      system,
      system32("Wbem"),
      system32("WindowsPowerShell\\v1.0"),
      ...gitFolder(),
    ].join(";"),
  };
  for (const name of [
    "SystemRoot",
    "SystemDrive",
    "windir",
    "ComSpec",
    "PATHEXT",
    "OS",
    "ProgramData",
    "ProgramFiles",
    "ProgramFiles(x86)",
    "ProgramW6432",
    "NUMBER_OF_PROCESSORS",
    "PROCESSOR_ARCHITECTURE",
    "COMPUTERNAME",
    "USERNAME",
    "USERDOMAIN",
  ]) {
    const value = process.env[name];
    if (value !== undefined) env[name] = value;
  }
  return env;
}

export const argsFor = (who: Person, port: number) => [
  `--user-data-dir=${who.profile}`,
  "--home",
  who.home,
  "--port",
  String(port),
  ...SCREEN,
];

export interface Started {
  child: ChildProcess;
  said: () => string;
  code: () => number | string | undefined;
}

/**
 * Starts a program and keeps what it prints: in a process group of its own, or on Windows, which
 * has no signals to ask with, with a channel that only the starter holds (`quit`).
 */
export function start(program: string, args: string[], env: Record<string, string>): Started {
  const child = spawn(program, args, {
    env,
    stdio: WINDOWS ? ["ignore", "pipe", "pipe", "ipc"] : ["ignore", "pipe", "pipe"],
    detached: !WINDOWS,
  });
  led(child);
  let said = "";
  let code: number | string | undefined;
  child.stdout?.on("data", (chunk) => {
    said += chunk;
  });
  child.stderr?.on("data", (chunk) => {
    said += chunk;
  });
  child.on("exit", (status, signal) => {
    code = status ?? signal ?? "gone";
  });
  return { child, said: () => said, code: () => code };
}

/** Asks an app to quit: with the signal of a session's end, or on Windows as `pnpm desktop` does. */
export function quitAsked(started: Started): void {
  if (WINDOWS) started.child.send("quit", () => {});
  else started.child.kill("SIGTERM");
}

/** When Windows made what we started, if it still ran when that was asked, and when it ended. */
export interface Led {
  made?: number;
  till?: number;
}

/** The process groups this proof started, each by its leader's process. */
export const groups = new Map<number, Led>();

/** Takes a process that was just started as the leader of a group of ours. */
export function led(child: ChildProcess): void {
  if (child.pid === undefined) return;
  // Node holds the process open until `exit` has been heard, and Windows gives a number out again only
  // once nobody does. So whatever has it now is ours, and Windows says to the microsecond when that
  // was made. One that ended before we came here has no time: its number may be somebody else's.
  const ended = child.exitCode !== null || child.signalCode !== null;
  const made = WINDOWS && !ended ? running().find((one) => one.pid === child.pid)?.made : undefined;
  const own: Led = made ? { made } : {};
  groups.set(child.pid, own);
  child.once("exit", () => {
    own.till = Date.now();
  });
}

interface Running {
  pid: number;
  /** Its group on Linux and macOS, its parent on Windows. */
  of: number;
  program: string | undefined;
  /** When it was made, in milliseconds and parts of one: asked for on Windows alone. */
  made?: number;
}

const WINDOWS_PROCESSES =
  "[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false); " +
  "Get-CimInstance Win32_Process | ForEach-Object { " +
  // In microseconds, as exact as Windows says it: 621355968000000000 is 1970 in .NET's count.
  "$made = 0; if ($_.CreationDate) { $made = [long](($_.CreationDate.ToUniversalTime().Ticks - 621355968000000000) / 10) }; " +
  "[string]$_.ProcessId + [char]9 + [string]$_.ParentProcessId + [char]9 + $made + [char]9 + $_.ExecutablePath }";

function running(): Running[] {
  if (WINDOWS) {
    const printed = runPowerShell(WINDOWS_PROCESSES, {});
    if (printed === undefined) throw new Error("PowerShell did not list the processes");
    return printed
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => {
        const [pid, of, made, program] = line.split("\t");
        return {
          pid: Number(pid),
          of: Number(of),
          made: Number(made) / 1000,
          program: program || undefined,
        };
      });
  }
  const listed = execFileSync("ps", ["-axww", "-o", "pid=,pgid=,comm="], {
    encoding: "utf8",
    maxBuffer: 1 << 26,
  });
  return listed.split("\n").flatMap((line) => {
    const [, pid, of, command] = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line) ?? [];
    if (pid === undefined) return [];
    // Linux cuts `comm` short, and macOS gives the program's whole path there.
    return [{ pid: Number(pid), of: Number(of), program: MAC ? command : exe(pid) }];
  });
}

/**
 * On Windows, `group` and what it started. Windows keeps a process's parent by its number, also
 * after the parent ended, and gives numbers out again. So a child counts only if it was made while
 * its parent held the number: else an old orphan, the desktop's shell is one, would be ours to end.
 * Whoever has our number and was not made with ours is somebody else, and so is what that one made.
 * Where Windows did not say when ours was made, nothing is ours by its parent.
 */
export function byParent(group: number, { made: start, till }: Led, all: Running[]): Set<number> {
  if (start === undefined) return new Set();
  const holder = all.find((one) => one.pid === group);
  const next = holder?.made === start ? undefined : holder;
  // The last moment at which the number was ours, as far as is known.
  const last = Math.min(till ?? Number.POSITIVE_INFINITY, next?.made ?? Number.POSITIVE_INFINITY);
  // Each member, with when it was made.
  const members = new Map([[group, start]]);
  for (let before = 0; before !== members.size; ) {
    before = members.size;
    for (const { pid, of, made = 0 } of all) {
      const since = members.get(of);
      if (since === undefined || pid === group || made <= since) continue;
      if (of !== group || made <= last) members.set(pid, made);
    }
  }
  // Once ours has ended, whoever has its number is somebody else.
  if (till !== undefined || next !== undefined) members.delete(group);
  return new Set(members.keys());
}

/** `group` and what it started: by the group, or on Windows by parent after parent. */
function membersOf(group: number, all: Running[]): Set<number> {
  if (!WINDOWS) return new Set(all.filter((one) => one.of === group).map((one) => one.pid));
  const own = groups.get(group);
  return own === undefined ? new Set() : byParent(group, own, all);
}

/**
 * The processes that are ours to end: those that run a program under `folder`, and those of what
 * we started as `group`. One that only names the folder, such as somebody's reading of a log in it,
 * is not ours.
 */
export function processes(folder: string, group?: number): number[] {
  // Windows takes no notice of the case of a name.
  const as = (path: string) => (WINDOWS ? path.toLowerCase() : path);
  const under = as(`${folder}${WINDOWS ? "\\" : "/"}`);
  const all = running();
  const members = group === undefined ? new Set<number>() : membersOf(group, all);
  return all
    .filter(
      (one) =>
        one.pid !== process.pid &&
        (members.has(one.pid) || (one.program !== undefined && as(one.program).startsWith(under))),
    )
    .map((one) => one.pid);
}

function exe(pid: string): string | undefined {
  try {
    return readlinkSync(`/proc/${pid}/exe`);
  } catch {
    // Gone, or not ours to look at: the sandbox's helper is root's, and is in our group.
    return undefined;
  }
}

export function kill(pid: number): void {
  try {
    process.kill(pid, "SIGKILL");
  } catch {
    // Gone already.
  }
}

/** The program that a process runs, by its real path: a link on the way to it is followed. */
export function programOf(pid: number): string {
  const named = () => {
    if (WINDOWS) return running().find((one) => one.pid === pid)?.program ?? "";
    if (!MAC) return readlinkSync(`/proc/${pid}/exe`);
    return execFileSync("ps", ["-o", "comm=", "-p", String(pid)], { encoding: "utf8" }).trim();
  };
  return realPath(named());
}

export const realPath = (path: string) => realpathSync.native(path);

/** Whether `path` is the folder `folder` or lies in it, however either is written. */
export function inside(path: string, folder: string): boolean {
  for (let at = realPath(path); ; at = dirname(at)) {
    if (at === realPath(folder)) return true;
    if (dirname(at) === at) return false;
  }
}

/** Ends whatever a case left, so that it cannot answer for the next one. */
export async function end(started: Started, folder: string): Promise<void> {
  const group = started.child.pid;
  await until("the processes to be gone", () => {
    const left = processes(folder, group);
    for (const pid of left) kill(pid);
    return left.length === 0;
  });
}

export interface EngineRecord {
  url: string;
  pid: number;
}
export function record(home: string): EngineRecord | undefined {
  const file = join(home, "engine.json");
  return existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as EngineRecord) : undefined;
}

/** How many times the engine of this home has been paired with. */
export function pairings(home: string): number {
  const db = new DatabaseSync(join(home, "taskville.db"), { readOnly: true });
  try {
    return Number(db.prepare("select count(*) as n from pairings").get()?.n);
  } finally {
    db.close();
  }
}

/** What would keep a next start out: the engine's record, lock files, the profile's lock. */
export function locks(who: Person): string[] {
  const named = (folder: string, pattern: RegExp) =>
    existsSync(folder)
      ? readdirSync(folder)
          .filter((name) => pattern.test(name))
          .map((name) => join(folder, name))
      : [];
  // Chromium's lock of a profile: `Singleton...`, on Windows `lockfile`.
  return [
    ...named(who.home, /^engine\.json|\.lock$/),
    ...named(who.profile, /^Singleton|^lockfile$/),
  ];
}

export interface Handler {
  type: string;
  command?: string;
  args?: string[];
  url?: string;
  headers?: { Authorization: string };
}
export const handler = (file: string, event: string): Handler => {
  const settings = JSON.parse(readFileSync(file, "utf8")) as {
    hooks: Record<string, { hooks: Handler[] }[]>;
  };
  const found = settings.hooks[event]?.[0]?.hooks[0];
  if (found === undefined) throw new Error(`${file} has no hook for ${event}`);
  return found;
};

/** Whether `handler` runs `node`: by itself, or as the first word of a command for a shell. */
export function runsNode(handler: Handler, node: string): boolean {
  if (!WINDOWS) return handler.command?.includes(shellQuote(node)) === true;
  // On Windows Claude Code runs it with no shell, and Codex in PowerShell.
  if (handler.args !== undefined) return handler.command === node;
  return handler.command?.startsWith(`& ${powershellQuote(node)} `) === true;
}
