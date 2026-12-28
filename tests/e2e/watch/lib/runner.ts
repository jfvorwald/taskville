// The runner as a person starts it, for the tests of how it ends.

import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { expect } from "vitest";
import { HERE, onDrop, ROOT, type Stack, throwaway, until } from "./proc.ts";

const MAIN = join(HERE, "main.ts");

/** The runner, in a process group of its own, with its throwaway folders in one of its own. */
export function run(
  stack: Stack,
  args: string[],
  env: Record<string, string> = {},
  before: string[] = [],
) {
  const tmp = throwaway(stack);
  const child: ChildProcess = spawn(process.execPath, [...before, MAIN, ...args], {
    cwd: ROOT,
    detached: true,
    // Not the marks of the Vitest this runs in: a run may start one of its own.
    env: {
      ...Object.fromEntries(
        Object.entries(process.env).filter(([name]) => !name.startsWith("VITEST")),
      ),
      ...env,
      REHEARSAL_TMP: tmp,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let out = "";
  child.stdout?.on("data", (chunk) => (out += chunk));
  child.stderr?.on("data", (chunk) => (out += chunk));
  let code: number | null | undefined;
  child.once("close", (value) => (code = value));
  // Its group is its own, so a Ctrl-C on the tests does not reach it. Where the tests are gone,
  // this one's input ends and it presses Ctrl-C for them.
  spawn("sh", ["-c", `cat >/dev/null; kill -INT -- -${child.pid} 2>/dev/null`], {
    detached: true,
    stdio: ["pipe", "ignore", "ignore"],
  }).unref();
  /** The key press of a terminal: the whole group gets it. */
  const signal = (name: NodeJS.Signals) => process.kill(-(child.pid as number), name);
  // Ctrl-C and no harder: the runner passes it to what it runs in a group of its own.
  const kill = () => {
    try {
      signal("SIGINT");
    } catch {
      // Gone already.
    }
  };
  // Before its folder goes, which is registered first and so run after.
  stack.add(async () => {
    if (code !== undefined) return;
    kill();
    await until("it gone", () => code !== undefined, 15_000).catch(() => signal("SIGKILL"));
  });
  onDrop(kill);
  return {
    tmp,
    signal,
    /** A signal to the runner's own process and no other. */
    alone: (name: NodeJS.Signals) => process.kill(child.pid as number, name),
    out: () => out,
    ended: () => until("the runner ended", () => code !== undefined && { code }, 30_000),
    said: (text: string) =>
      until(
        `"${text}" in:\n${out}`,
        () => {
          if (code !== undefined) throw new Error(`It ended with ${code}:\n${out}`);
          return out.includes(text);
        },
        60_000,
      ),
  };
}

/** Command lines of processes that name `folder`. */
export const processes = (folder: string): string[] =>
  execFileSync("ps", ["-eo", "args"], { encoding: "utf8" })
    .split("\n")
    .filter((line) => line.includes(folder));

export const nothingLeft = async (tmp: string) => {
  await until("no process left", () => processes(tmp).length === 0, 10_000);
  expect(readdirSync(tmp)).toEqual([]);
};
