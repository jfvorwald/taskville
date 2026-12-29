// M13.03: two rules that only the hook program's Windows side has, tried elsewhere by telling a
// Node that it is on Windows.

import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const HOOK = join(import.meta.dirname, "..", "..", "hooks", "taskville-hook.mjs");
const AS_WINDOWS = "data:text/javascript,Object.defineProperty(process,'platform',{value:'win32'})";
const SID = "S-1-5-21-1-2-3-1001";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function hook(home: string, cwd: string, env: Record<string, string>) {
  const args = ["--import", AS_WINDOWS, HOOK, "claude-code", "tool", home];
  return spawnSync(process.execPath, [...args, "http://127.0.0.1:9", SID], {
    cwd,
    env,
    input: '{"hook_event_name":"Stop","session_id":"s","cwd":"/x"}',
    encoding: "utf8",
  });
}

const temp = () => {
  const dir = mkdtempSync(join(tmpdir(), "tv-windows-rules-"));
  dirs.push(dir);
  return dir;
};

describe.skipIf(process.platform === "win32")("the hook program, told it is on Windows", () => {
  it("makes no home where there is none", () => {
    const root = temp();
    const home = join(root, "home");
    const ran = hook(home, root, {});
    expect([ran.status, existsSync(home)]).toEqual([0, false]);
  });

  it("runs no icacls that a relative SystemRoot would find in the working folder", () => {
    const root = temp();
    const home = join(root, "home");
    mkdirSync(home, { mode: 0o700 });
    const planted = join(root, "planted", "System32");
    mkdirSync(planted, { recursive: true });
    const marker = join(root, "ran");
    writeFileSync(join(planted, "icacls.exe"), `#!/bin/sh\n: > "${marker}"\n`);
    chmodSync(join(planted, "icacls.exe"), 0o755);

    const ran = hook(home, root, { SystemRoot: "planted" });

    expect([ran.status, existsSync(marker)]).toEqual([0, false]);
  });
});
