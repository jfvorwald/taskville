// Processes and throwaway folders of the rehearsal (M12.07). Everything is under /var/tmp, on free
// ports of 127.0.0.1, and everything started is stopped again, also when a check fails.

import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

export const ROOT = join(import.meta.dirname, "..", "..", "..", "..");
export const HERE = join(import.meta.dirname, "..");

/** Where the throwaway folders are made. A test of the runner gives a run a folder of its own. */
const TMP = process.env.REHEARSAL_TMP ?? "/var/tmp";

const open = new Set<Stack>();
/** Every throwaway folder of this process. */
const made = new Set<string>();
/** What kills, at once, whatever was started other than by `startProc`. */
const kills = new Set<() => void>();
export const onDrop = (kill: () => void): void => void kills.add(kill);

/** What closes a thing, run in reverse, whatever happened in between. */
export class Stack {
  #closers: (() => unknown)[] = [];
  #closed: Promise<void> | undefined;
  readonly #ending = new AbortController();
  /** Aborted as the closing starts, before anything is taken away. */
  readonly signal = this.#ending.signal;
  constructor() {
    open.add(this);
  }
  /** Whether it is closing or closed: nothing new is started for it then. */
  get closing(): boolean {
    return this.#closed !== undefined;
  }
  add(close: () => unknown): void {
    if (this.closing) {
      void Promise.resolve()
        .then(close)
        .catch(() => {});
    } else {
      this.#closers.push(close);
    }
  }
  /** Every caller waits for the one closing. */
  close(): Promise<void> {
    this.#ending.abort();
    this.#closed ??= this.#run();
    return this.#closed;
  }
  async #run(): Promise<void> {
    // Not before `#closed` is set: what a closer starts must see the stack closing.
    await undefined;
    for (const close of this.#closers.splice(0).reverse()) {
      try {
        await close();
      } catch {
        // The next one is still closed.
      }
    }
    open.delete(this);
  }
}

/** Closes every stack there is, whatever each is in the middle of. */
export const closeAll = async (): Promise<void> => {
  await Promise.all([...open].map((stack) => stack.close()));
};

/**
 * What can be done at once, where there is no time to close in turn: a Vitest that is cancelled
 * may end a worker before anything has been waited for. Every process is killed and every folder
 * removed before this returns, and no stack starts anything after it.
 */
export function dropAll(): void {
  for (const stack of open) void stack.close();
  for (const kill of kills) kill();
  for (const child of running) child.kill("SIGKILL");
  killNaming([...made]);
  for (const path of made) {
    try {
      removeFolder(path);
    } catch {
      // The next one is still removed.
    }
  }
}

/**
 * Removes a folder with all that is in it, also where another process is removing it too. There
 * `rmSync` may find a file gone that it was about to remove, and then returns as if it were done.
 */
export function removeFolder(path: string): void {
  for (let tries = 0; tries < 20 && existsSync(path); tries++) {
    // A process just killed may still be letting go of a file.
    rmSync(path, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
}

/**
 * SIGKILL to every process whose command line names one of `folders`, and to the group it leads.
 * For a browser that hangs: it does not end with its driver, and its group is its own.
 */
function killNaming(folders: string[]): void {
  if (folders.length === 0) return;
  let listed: string;
  try {
    listed = execFileSync("ps", ["-A", "-ww", "-o", "pid=,args="], {
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
    });
  } catch {
    // Without a list the folders are still removed.
    return;
  }
  for (const line of listed.split("\n")) {
    if (!folders.some((folder) => line.includes(folder))) continue;
    const pid = Number.parseInt(line, 10);
    for (const target of [-pid, pid]) {
      try {
        process.kill(target, "SIGKILL");
        break;
      } catch {
        // It leads no group, or has ended.
      }
    }
  }
}

/** Runs `stop` at the first Ctrl-C or its like. `pnpm` passes on a second, which is let by. */
export function onStop(stop: (signal: NodeJS.Signals) => void): void {
  let stopped = false;
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
    process.on(signal, () => {
      if (stopped) return;
      stopped = true;
      stop(signal);
    });
  }
}

const refuseClosing = (stack: Stack): void => {
  if (stack.closing) throw new Error("The rehearsal is ending");
};

/** A folder of this rehearsal alone, removed when the stack closes. */
export function throwaway(stack: Stack): string {
  refuseClosing(stack);
  const path = mkdtempSync(join(TMP, "tv-rehearse-"));
  made.add(path);
  stack.add(() => removeFolder(path));
  return path;
}

/**
 * The environment of a process: no variable of this account is inherited but PATH, and `HOME` and
 * the agents' config folders are throwaway ones, so nothing reads or writes the real ones.
 */
export function childEnv(dir: string, more: Record<string, string> = {}): Record<string, string> {
  const home = join(dir, "userhome");
  // Not the folders above it: one that was removed stays removed.
  if (!existsSync(home)) mkdirSync(home, { mode: 0o700 });
  return {
    PATH: process.env.PATH ?? "",
    HOME: home,
    TMPDIR: "/var/tmp",
    CLAUDE_CONFIG_DIR: join(home, ".claude"),
    CODEX_HOME: join(home, ".codex"),
    GIT_CONFIG_NOSYSTEM: "1",
    ...more,
  };
}

const running = new Set<ChildProcess>();
// Whatever is left when this process ends goes with it.
process.once("exit", () => {
  for (const child of running) child.kill("SIGKILL");
});

export interface Proc {
  child: ChildProcess;
  /** Everything said so far, on standard output and on standard error. */
  out(): string;
  err(): string;
  all(): string;
  ended: Promise<number | null>;
  exited(): boolean;
  /** Waits until the output holds `text`, or fails with what was said. */
  said(text: string | RegExp, timeoutMs?: number): Promise<void>;
  signal(signal: NodeJS.Signals): void;
  /** SIGTERM, then SIGKILL after a few seconds. */
  stop(): Promise<void>;
}

export function startProc(
  stack: Stack,
  args: string[],
  options: { env: Record<string, string>; cwd?: string; input?: string | undefined },
): Proc {
  refuseClosing(stack);
  const child = spawn(process.execPath, args, {
    env: options.env,
    cwd: options.cwd ?? ROOT,
    stdio: ["pipe", "pipe", "pipe"],
  });
  running.add(child);
  let out = "";
  let err = "";
  let all = "";
  child.stdout.on("data", (chunk) => {
    out += chunk;
    all += chunk;
  });
  child.stderr.on("data", (chunk) => {
    err += chunk;
    all += chunk;
  });
  child.stdin.on("error", () => {});
  if (options.input !== undefined) child.stdin.write(options.input);
  let done = false;
  const ended = new Promise<number | null>((resolve) => {
    // Once the output has been read to its end too.
    child.once("close", (code) => {
      done = true;
      running.delete(child);
      resolve(code);
    });
  });
  const stop = async () => {
    if (done) return;
    child.kill("SIGTERM");
    child.kill("SIGCONT");
    const forced = setTimeout(() => child.kill("SIGKILL"), 5_000);
    await ended;
    clearTimeout(forced);
  };
  stack.add(stop);
  return {
    child,
    out: () => out,
    err: () => err,
    all: () => all,
    ended,
    exited: () => done,
    async said(text, timeoutMs = 30_000) {
      const found = () => (typeof text === "string" ? all.includes(text) : text.test(all));
      const deadline = Date.now() + timeoutMs;
      while (!found()) {
        if (done || Date.now() > deadline) {
          throw new Error(`${args.join(" ")} did not say ${text}:\n${all.slice(-2000)}`);
        }
        await sleep(10);
      }
    },
    signal: (signal) => void child.kill(signal),
    stop,
  };
}

/** Runs a program to its end and returns what it said. Fails on another exit code than 0. */
export async function runProc(
  stack: Stack,
  args: string[],
  options: { env: Record<string, string>; input?: string },
): Promise<{ out: string; err: string }> {
  const proc = startProc(stack, args, options);
  proc.child.stdin?.end();
  const code = await proc.ended;
  if (code !== 0) throw new Error(`${args.join(" ")} ended with ${code}:\n${proc.all()}`);
  return { out: proc.out(), err: proc.err() };
}

/** A port that was free a moment ago. */
export function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address !== null ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}

/** Waits until `check` returns something other than undefined or false. */
export async function until<T>(
  what: string,
  check: () => T | Promise<T>,
  timeoutMs = 30_000,
  everyMs = 20,
): Promise<Exclude<T, undefined | false>> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const found = await check();
    if (found !== undefined && found !== false) return found as Exclude<T, undefined | false>;
    if (Date.now() > deadline) throw new Error(`Waited ${timeoutMs} ms for ${what}`);
    await sleep(everyMs);
  }
}
