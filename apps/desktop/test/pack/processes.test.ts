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
import { afterAll, describe, expect, it } from "vitest";
import { processes } from "../../scripts/proof/kit.ts";

const root = realpathSync(mkdtempSync(join(tmpdir(), "tv-processes-")));
const started: ChildProcess[] = [];
afterAll(() => {
  for (const child of started) child.kill("SIGKILL");
  rmSync(root, { recursive: true, force: true });
});

function run(program: string, args: string[], detached = false): number {
  const child = spawn(program, args, { stdio: "ignore", detached });
  started.push(child);
  return child.pid as number;
}

/** A folder with a program of its own in it: a copy of this Node, which then waits. */
function folder(name: string): { dir: string; program: () => number } {
  const dir = join(root, name);
  mkdirSync(dir);
  const node = join(dir, "node");
  copyFileSync(process.execPath, node);
  chmodSync(node, 0o755);
  return { dir, program: () => run(node, ["-e", "setInterval(() => {}, 1000)"]) };
}

describe.skipIf(process.platform === "win32")("the processes of a proof", () => {
  it("are those that run a program under its folder, and those of the group it started", async () => {
    const ours = folder("prove-123");
    const other = folder("prove-1234");
    const inside = ours.program();
    const beside = other.program();
    const log = join(ours.dir, "log");
    writeFileSync(log, "");
    const reading = run("tail", ["-f", log]);
    const leader = run("sleep", ["60"], true);
    // Both copies run, and `ps` knows of them.
    await expect.poll(() => processes(other.dir), { timeout: 10_000 }).toEqual([beside]);
    await expect.poll(() => processes(ours.dir), { timeout: 10_000 }).toEqual([inside]);
    expect(processes(ours.dir)).not.toContain(reading);
    expect(processes(ours.dir, leader).sort()).toEqual([inside, leader].sort());
  });
});
