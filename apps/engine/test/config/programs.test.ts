import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { searchPathOnly } from "../../src/config/programs.ts";
import { runImportGit } from "../../src/importers/git/run.ts";
import { runGit } from "../../src/sources/git/run.ts";

const VARIABLE = "NoDefaultCurrentDirectoryInExePath";

describe("searchPathOnly", () => {
  it("tells Windows to look for programs on PATH only", () => {
    const env: Record<string, string | undefined> = {};
    searchPathOnly(env, "win32");
    expect(env[VARIABLE]).toBe("1");
  });

  it("changes nothing on other systems", () => {
    const env: Record<string, string | undefined> = {};
    searchPathOnly(env, "linux");
    searchPathOnly(env, "darwin");
    expect(env).toEqual({});
  });
});

// Windows looks in the working folder before PATH, and git runs inside project folders: without
// the variable these run the `git.exe` a repository brought with it (here a copy of Node).
describe.runIf(process.platform === "win32")("a git.exe inside a project", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });
  const planted = () => {
    const dir = mkdtempSync(join(tmpdir(), "tv-planted-"));
    dirs.push(dir);
    copyFileSync(process.execPath, join(dir, "git.exe"));
    return dir;
  };

  it("is not what the watcher runs", async () => {
    await expect(runGit(planted(), ["--version"])).resolves.toMatch(/^git version /);
  });

  it("is not what the importer runs", async () => {
    const out = runImportGit(planted(), ["--version"], AbortSignal.timeout(20_000), {
      timeoutMs: 10_000,
      maxOutputBytes: 4096,
    });
    await expect(out).resolves.toMatch(/^git version /);
  });
});
