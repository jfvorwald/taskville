// Processes and throwaway folders of the rehearsal (M12.07). Everything is under /var/tmp, on free
// ports of 127.0.0.1, and everything started is stopped again, also when a check fails.

import { type ChildProcess, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

export const ROOT = join(import.meta.dirname, "..", "..", "..", "..");
export const HERE = join(import.meta.dirname, "..");

/** What closes a thing, run in reverse, whatever happened in between. */
export class Stack {
  #closers: (() => unknown)[] = [];
  add(close: () => unknown): void {
    this.#closers.push(close);
  }
  async close(): Promise<void> {
    for (const close of this.#closers.splice(0).reverse()) {
      try {
        await close();
      } catch {
        // The next one is still closed.
      }
    }
  }
}

/** A folder of this rehearsal alone, removed when the stack closes. */
export function throwaway(stack: Stack): string {
  const path = mkdtempSync("/var/tmp/tv-rehearse-");
  stack.add(() => rmSync(path, { recursive: true, force: true }));
  return path;
}

/**
 * The environment of a process: no variable of this account is inherited but PATH, and `HOME` and
 * the agents' config folders are throwaway ones, so nothing reads or writes the real ones.
 */
export function childEnv(dir: string, more: Record<string, string> = {}): Record<string, string> {
  const home = join(dir, "userhome");
  mkdirSync(home, { recursive: true, mode: 0o700 });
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
