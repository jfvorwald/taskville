// Which processes the proof of a build may end: its own, and nobody else's.
import { type ChildProcess, spawn } from "node:child_process";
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
import { processes } from "../../scripts/proof/kit.ts";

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
  const leader = windows ? run(process.execPath, WAIT) : run("sleep", ["60"], true);
  // Both copies run, and the system knows of them.
  await expect.poll(() => processes(other.dir), { timeout: 30_000 }).toEqual([beside]);
  await expect.poll(() => processes(ours.dir), { timeout: 30_000 }).toEqual([inside]);
  expect(processes(ours.dir)).not.toContain(reading);
  expect(processes(ours.dir, leader).sort()).toEqual([inside, leader].sort());
}, 120_000);
