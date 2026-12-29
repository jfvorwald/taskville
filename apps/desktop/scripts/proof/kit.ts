// What the proof of a build needs: where things are in it, copies of it, a throwaway person to
// start it, and a look at what it left running.
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { type AddressInfo, createServer } from "node:net";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { type Fuse, writeFuses } from "../pack/fuses.ts";

export const MAC = process.platform === "darwin";
/** Linux starts it without a screen. Elsewhere the window is shown. */
export const SCREEN = MAC
  ? []
  : ["--ozone-platform=headless", "--ozone-override-screen-size=1920,1080"];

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
  /** The file that holds the fuses. */
  fused: string;
  app: string;
  node: string;
}

export function layoutOf(root: string): Layout {
  if (!MAC) {
    return {
      root,
      start: join(root, "Taskville"),
      fused: join(root, "taskville-bin"),
      app: join(root, "resources/app"),
      node: join(root, "resources/node/bin/node"),
    };
  }
  const contents = join(root, "Taskville.app/Contents");
  return {
    root,
    start: join(contents, "MacOS/Taskville"),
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
}

/** Set where Chromium's helper has to belong to root: then every copy's helper has to. */
let ownHelper: ((root: string) => void) | undefined;
export function helperForEveryCopy(give: (root: string) => void): void {
  ownHelper = give;
}

/** A copy of the build with something switched back on. */
export function variant(build: Layout, root: string, change: Change): Layout {
  // Links where they can be: Linux makes none to a file of root's, such as that helper.
  execFileSync("cp", [MAC ? "-Rpc" : ownHelper ? "-a" : "-al", build.root, root]);
  ownHelper?.(root);
  const at = layoutOf(root);
  const replace = (file: string, content: Buffer | string) => {
    const mode = MAC ? {} : { mode: 0o755 };
    rmSync(file);
    writeFileSync(file, content, mode);
  };
  if (change.fuses !== undefined) {
    const bytes = readFileSync(at.fused);
    writeFuses(bytes, change.fuses);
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
  const env: Record<string, string> = {
    HOME: join(dir, "user"),
    XDG_CONFIG_HOME: join(dir, "user/.config"),
    XDG_CACHE_HOME: join(dir, "user/.cache"),
    XDG_DATA_HOME: join(dir, "user/.local/share"),
    TMPDIR: join(dir, "tmp"),
    PATH: "/usr/bin:/bin",
    LANG: "C.UTF-8",
  };
  for (const name of ["HOME", "TMPDIR"])
    mkdirSync(env[name] as string, { recursive: true, mode: 0o700 });
  // Where the libraries or the graphics card of this computer need saying, and its display, which
  // drawing uses even while no window is put on it.
  for (const name of ["LD_LIBRARY_PATH", "GALLIUM_DRIVER", "DISPLAY", "XAUTHORITY"]) {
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

/** Starts a program in a process group of its own, and keeps what it prints. */
export function start(program: string, args: string[], env: Record<string, string>): Started {
  const child = spawn(program, args, { env, stdio: ["ignore", "pipe", "pipe"], detached: true });
  let said = "";
  let code: number | string | undefined;
  child.stdout.on("data", (chunk) => {
    said += chunk;
  });
  child.stderr.on("data", (chunk) => {
    said += chunk;
  });
  child.on("exit", (status, signal) => {
    code = status ?? signal ?? "gone";
  });
  return { child, said: () => said, code: () => code };
}

/** Every process that runs a program under `folder` or names it. */
export function processes(folder: string): number[] {
  const listed = execFileSync("ps", ["-axo", "pid=,args="], {
    encoding: "utf8",
    maxBuffer: 1 << 26,
  });
  const found = new Set<number>();
  for (const line of listed.split("\n")) {
    const [, pid, args] = /^\s*(\d+)\s+(.*)$/.exec(line) ?? [];
    if (pid !== undefined && args?.includes(folder)) found.add(Number(pid));
  }
  if (!MAC) {
    for (const name of readdirSync("/proc").filter((entry) => /^\d+$/.test(entry))) {
      try {
        if (readlinkSync(`/proc/${name}/exe`).startsWith(folder)) found.add(Number(name));
      } catch {
        // Gone, or another user's.
      }
    }
  }
  found.delete(process.pid);
  return [...found];
}

/** The program that a process runs. */
export const programOf = (pid: number): string =>
  MAC
    ? execFileSync("ps", ["-o", "comm=", "-p", String(pid)], { encoding: "utf8" }).trim()
    : readlinkSync(`/proc/${pid}/exe`);

/** Ends whatever a case left, so that it cannot answer for the next one. */
export async function end(started: Started, folder: string): Promise<void> {
  const kill = (pid: number) => {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // Gone already.
    }
  };
  if (started.child.pid !== undefined) kill(-started.child.pid);
  await until("the processes to be gone", () => {
    const left = processes(folder);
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
  return [...named(who.home, /^engine\.json|\.lock$/), ...named(who.profile, /^Singleton/)];
}
