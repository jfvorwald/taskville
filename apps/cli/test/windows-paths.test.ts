import { spawnSync } from "node:child_process";
import { mkdirSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { cli, freePort, startServe, tempDir } from "./helpers.ts";

// M13.02: `project add`, `init` and `doctor` with Windows paths. `io.platform` picks the rules, so
// the first two groups run everywhere. Those that need a real engine run where one starts, which
// on this branch Windows is not.

const dirs: { remove: () => void }[] = [];
const engineHome = tempDir("taskville-winpaths-");
dirs.push(engineHome);
let serve: Awaited<ReturnType<typeof startServe>> | undefined;
let url = "http://127.0.0.1:1";
const at = () => ["--home", engineHome.path, "--url", url];
const engineStarts = process.platform !== "win32";

beforeAll(async () => {
  if (!engineStarts) return;
  serve = await startServe(
    engineHome.path,
    await freePort(),
    () => new Date("2026-12-28T09:00:00Z"),
  );
  url = serve.url;
});
afterAll(async () => {
  await serve?.stop();
  for (const d of dirs) d.remove();
});

const roots = async (id: string) => {
  const list = await cli(["project", "list", "--json", ...at()]);
  return (JSON.parse(list.stdout) as { projects: { id: string; roots: string[] }[] }).projects.find(
    (p) => p.id === id,
  )?.roots;
};

describe.runIf(engineStarts)("project add on Windows", () => {
  const add = (id: string, root: string, cwd: string) =>
    cli(["project", "add", "--name", id, "--root", root, ...at()], { cwd, platform: "win32" });

  it("takes a drive path as it is and a relative one from the folder it was typed in", async () => {
    expect((await add("abs", "C:/work/app", "D:\\elsewhere")).code).toBe(0);
    expect(await roots("abs")).toEqual(["C:\\work\\app"]);
    expect((await add("rel", ".\\sub", "C:\\work")).code).toBe(0);
    expect(await roots("rel")).toEqual(["C:\\work\\sub"]);
  });

  it("gives a root without a drive the drive of the folder it was typed in", async () => {
    expect((await add("rooted", "\\code\\x", "D:\\work")).code).toBe(0);
    expect(await roots("rooted")).toEqual(["D:\\code\\x"]);
  });

  it("judges a whole path as it was typed, before . and .. are resolved", async () => {
    // Behind \\?\ Windows takes .. literally, and "app." is not the folder "app" everywhere.
    for (const root of ["\\\\?\\C:\\work\\other\\..\\app", "C:\\work\\app.\\..", "//?/C:/work"]) {
      const result = await add("typed-form", root, "C:\\work");
      expect(result.code, root).toBe(1);
      expect(result.stderr, root).toContain("cannot be matched");
    }
    expect(await roots("typed-form")).toBeUndefined();
  });

  it("does not repeat the root it refuses, which may hold a secret", async () => {
    for (const root of ["C:\\work\\hunter2:x", "hunter2.\\"]) {
      const result = await add("quiet", root, "C:\\work");
      expect(result.code, root).toBe(1);
      expect(result.stderr, root).not.toContain("hunter2");
    }
  });

  it("refuses a root that no session folder could be matched against", async () => {
    for (const root of ["C:\\work\\app.", "\\\\.\\C:\\work", "C:\\work\\a:b"]) {
      const result = await add("odd", root, "C:\\work");
      expect(result.code, root).toBe(1);
      expect(result.stderr, root).toContain("cannot be matched");
    }
    expect(await roots("odd")).toBeUndefined();
  });
});

describe("doctor on Windows", () => {
  it("finds the project of a folder typed in another case", async () => {
    const result = await cli(["doctor", "--json", ...at()], {
      cwd: "c:\\WORK\\app\\src",
      platform: "win32",
      doctor: {
        listProjects: async () => [{ id: "app", name: "app", roots: ["C:\\work\\app"] }],
        webClientBuilt: () => true,
        engineHealthy: async () => true,
        onPath: () => true,
      },
    });
    const checks = JSON.parse(result.stdout) as { id: string; status: string }[];
    expect(checks.find((c) => c.id === "project")?.status).toBe("ok");
  });
});

describe.runIf(engineStarts && process.platform === "win32")("init on Windows", () => {
  it("knows a project that was added with the letters in another case", async () => {
    const dir = tempDir("taskville-winpaths-init-");
    dirs.push(dir);
    const repo = join(realpathSync(dir.path), "Repo");
    mkdirSync(repo);
    expect(spawnSync("git", ["init", "-q"], { cwd: repo }).status).toBe(0);
    const added = await cli([
      "project",
      "add",
      "--name",
      "typed",
      "--root",
      repo.toLowerCase(),
      ...at(),
    ]);
    expect(added.code, added.stderr).toBe(0);
    const result = await cli(["init", "--no-hooks", ...at()], { cwd: repo });
    expect(result.stdout).toContain("already set up (project typed");
  });
});
