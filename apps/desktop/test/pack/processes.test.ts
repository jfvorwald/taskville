// Which processes the proof of a build may end: its own, and nobody else's.
import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, it } from "vitest";
import { byParent, groups, type Led, led, processes } from "../../scripts/proof/kit.ts";

const windows = process.platform === "win32";
const root = realpathSync.native(mkdtempSync(join(tmpdir(), "tv-processes-")));
const started: ChildProcess[] = [];
afterAll(() => {
  for (const child of started) child.kill("SIGKILL");
  // Windows lets go of an ended program's file a moment late.
  rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 });
});

function run(program: string, args: string[], detached = false): number {
  const child = spawn(program, args, { stdio: "ignore", detached });
  started.push(child);
  return child.pid as number;
}

/** As `run`, for what the proof starts and follows. */
function lead(program: string, args: string[], detached = false): ChildProcess {
  const child = spawn(program, args, { stdio: "ignore", detached });
  started.push(child);
  led(child);
  return child;
}

const WAIT = ["-e", "setInterval(() => {}, 1000)"];

/** A folder with a program of its own in it: a copy of this Node, which then waits. */
function folder(name: string): { dir: string; program: () => number } {
  const dir = join(root, name);
  mkdirSync(dir);
  const node = join(dir, windows ? "node.exe" : "node");
  copyFileSync(process.execPath, node);
  chmodSync(node, 0o755);
  return { dir, program: () => run(node, WAIT) };
}

// On Windows each look asks PowerShell, which takes a moment.
it("the processes of a proof are those of its folder and of what it started there", async () => {
  // A space and a letter outside ASCII, as in the folder the proof works in.
  const ours = folder("prove \u00fc 123");
  const other = folder("prove \u00fc 1234");
  const inside = ours.program();
  const beside = other.program();
  const log = join(ours.dir, "log");
  writeFileSync(log, "");
  // It only names the folder.
  const reading = windows ? run(process.execPath, [...WAIT, log]) : run("tail", ["-f", log]);
  const leader = (windows ? lead(process.execPath, WAIT) : lead("sleep", ["60"], true))
    .pid as number;
  // Both copies run, and the system knows of them.
  await expect.poll(() => processes(other.dir), { timeout: 30_000 }).toEqual([beside]);
  await expect.poll(() => processes(ours.dir), { timeout: 30_000 }).toEqual([inside]);
  expect(processes(ours.dir)).not.toContain(reading);
  expect(processes(ours.dir, leader).sort()).toEqual([inside, leader].sort());
}, 120_000);

// Windows keeps a process's parent by its number, also after the parent ended, and gives numbers
// out again: an old orphan may name our number, and so may what a later holder of it starts.
const made = (pid: number, of: number, at: number) => ({ pid, of, program: undefined, made: at });
const found = (all: ReturnType<typeof made>[], own: Led = { made: 1000 }) =>
  [...byParent(10, own, all)].sort((a, b) => a - b);

it("on Windows, what we started and runs has the children made while it has its number", () => {
  const all = [
    made(10, 1, 1000),
    made(11, 10, 1100),
    made(12, 11, 1200),
    // Was there before we started anything: the desktop's shell is such a one.
    made(20, 10, 50),
    made(21, 20, 60),
    // Names a child of ours, and is older than it: that number had another holder.
    made(30, 11, 70),
  ];
  expect(found(all)).toEqual([10, 11, 12]);
});

it("on Windows, what we started and has ended has only what was made before it ended", () => {
  const all = [
    made(11, 10, 1100),
    // Our number again, held by somebody else's process, and what that one started.
    made(10, 1, 3000),
    made(40, 10, 3100),
    made(41, 40, 3200),
  ];
  expect(found(all, { made: 1000, till: 2000 })).toEqual([11]);
});

it("on Windows, whoever has our number and was not made with ours is somebody else", () => {
  // Ours has ended, and nobody has told us yet.
  const all = [made(11, 10, 1100), made(10, 1, 3000), made(40, 10, 3100), made(41, 40, 3200)];
  expect(found(all)).toEqual([11]);
});

it("on Windows, a child that is not later than its parent is somebody else's", () => {
  // The number's last holder made it, a moment before the number was ours, or in the same one.
  const others = [made(20, 10, 999.9995), made(21, 20, 1000.5), made(22, 10, 1000)];
  expect(found([made(10, 1, 1000), ...others, made(11, 10, 1000.001)])).toEqual([10, 11]);
  expect(found([...others, made(11, 10, 1000.001)], { made: 1000, till: 2000 })).toEqual([11]);
});

it("on Windows, with no time for what we started nothing is ours by its parent", () => {
  expect(found([made(10, 1, 3000), made(11, 10, 3100)], {})).toEqual([]);
});

it.runIf(windows)("on Windows, what had ended before we asked has no time", async () => {
  const child = spawn(process.execPath, ["-e", ""], { stdio: "ignore" });
  await once(child, "exit");
  // Its number may be somebody else's by now.
  led(child);
  expect(groups.get(child.pid as number)).toEqual({});
});

it.runIf(windows)(
  "on Windows, knows by the times which children are ours",
  { timeout: 120_000 },
  async () => {
    const ours = folder("children 1");
    const from = Date.now();
    // Its child outlives it: not one of the job that ends with the parent.
    const child = lead(process.execPath, [
      "-e",
      `require("node:child_process").spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { detached: true, stdio: "ignore" }); setInterval(() => {}, 1000)`,
    ]);
    const leader = child.pid as number;
    await expect.poll(() => processes(ours.dir, leader).length, { timeout: 30_000 }).toBe(2);
    const both = processes(ours.dir, leader);
    const orphan = both.find((pid) => pid !== leader) as number;
    try {
      child.kill("SIGKILL");
      await expect.poll(() => processes(ours.dir, leader), { timeout: 30_000 }).toEqual([orphan]);
      // Had it held the number only before that child was made, the child would not be its own.
      groups.set(leader, { made: from - 60_000, till: from - 30_000 });
      expect(processes(ours.dir, leader)).toEqual([]);
    } finally {
      process.kill(orphan);
    }
  },
);
