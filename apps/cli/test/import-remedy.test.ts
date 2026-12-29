// M11.57 (#788): where `import` cannot take a folder, it names commands that work. Each is run here
// as it was printed, against a real engine. Everything is invented and lives in a temporary folder.

import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { cli, freePort, realTempDir, startServe } from "./helpers.ts";

const dir = realTempDir("tv-import-remedy-");
const home = join(dir.path, "home");
/** Outside every repository, so that no command finds one above it. */
const nowhere = join(dir.path, "nowhere");
let engine: Awaited<ReturnType<typeof startServe>>;

/** A Git repository with one commit. */
function repository(name: string): string {
  const path = join(dir.path, "repos", name);
  mkdirSync(path, { recursive: true });
  const env = { PATH: process.env.PATH, HOME: nowhere, GIT_CONFIG_GLOBAL: "/dev/null" };
  const git = (...args: string[]) => execFileSync("git", args, { cwd: path, env });
  git("init", "-q");
  writeFileSync(join(path, "a.txt"), "synthetic\n");
  git("add", ".");
  git("-c", "user.name=T", "-c", "user.email=t@example.invalid", "commit", "-qm", "one");
  return path;
}

const run = (argv: string[], cwd = nowhere) =>
  cli(argv, { cwd, importPollMs: 20, env: { TASKVILLE_HOME: home } });

/** The words of a printed command, as a shell takes them. */
const words = (command: string): string[] =>
  execFileSync("/bin/sh", ["-c", `printf '%s\\0' ${command}`], { encoding: "utf8" })
    .split("\0")
    .slice(0, -1);

/** The commands that a message prints, one to a line. */
const commands = (message: string): string[] =>
  message
    .split("\n")
    .filter((line) => line.startsWith("  taskville "))
    .map((line) => line.trim());

/** Runs every command of a message, in order, as printed. */
async function follow(message: string, cwd = nowhere) {
  const done: string[] = [];
  for (const command of commands(message)) {
    const [name, ...argv] = words(command);
    expect(name).toBe("taskville");
    const result = await run(argv, cwd);
    expect(result.code, `${command}\n${result.stderr}`).toBe(0);
    done.push(result.stdout);
  }
  return done;
}

let configured: string;

beforeAll(async () => {
  mkdirSync(nowhere, { recursive: true });
  configured = repository("configured");
  engine = await startServe(home, await freePort(), () => new Date());
  const added = await run([
    "project",
    "add",
    "--id",
    "configured",
    "--name",
    "configured",
    "--root",
    configured,
  ]);
  expect(added.code, added.stderr).toBe(0);
});
afterAll(async () => {
  await engine?.stop();
  dir.remove();
});

describe.skipIf(process.platform === "win32")("import of a folder the project lacks", () => {
  it("names commands that add it as a project of its own and import it", async () => {
    // A name that a shell would take apart.
    const other = repository("Jo's other repo");
    const refused = await run(["import", "git", "--project", "configured", "--root", other]);
    expect(refused.code).toBe(1);
    expect(refused.stderr).toContain("no command changes a project's roots");
    // The one that failed: it wants a name, and refuses an ID that is there.
    expect(refused.stderr).not.toContain("project add --root");
    const [added, imported] = await follow(refused.stderr.split("Or give")[1] as string);
    expect(added).toContain("Added project");
    expect(imported).toContain("Import done");
  });

  it("names a root that the project has, which works too", async () => {
    const other = repository("second");
    const refused = await run(["import", "git", "--project", "configured", "--root", other]);
    const first = commands(refused.stderr)[0] as string;
    expect(first).toBe(`taskville import git --project configured --root ${configured}`);
    expect(await follow(`  ${first}`)).toEqual([expect.stringContaining("Import done")]);
  });

  it("takes an ID that is free where the folder's name is another project's", async () => {
    const other = repository(join("elsewhere", "configured"));
    const refused = await run(["import", "git", "--project", "configured", "--root", other]);
    expect(refused.stderr).toContain("--id configured-2");
    await follow(refused.stderr.split("Or give")[1] as string);
  });

  it("names the root above a folder that lies inside one", async () => {
    const inside = join(configured, "inside");
    mkdirSync(inside, { recursive: true });
    const refused = await run(["import", "git", "--project", "configured", "--root", inside]);
    expect(refused.code).toBe(1);
    expect(commands(refused.stderr)).toEqual([
      `taskville import git --project configured --root ${configured}`,
    ]);
    await follow(refused.stderr);
  });

  it("names the project that has the folder", async () => {
    const owned = repository("owned");
    await run(["project", "add", "--id", "owned", "--name", "owned", "--root", owned]);
    const refused = await run(["import", "git", "--project", "configured", "--root", owned]);
    expect(refused.code).toBe(1);
    expect(commands(refused.stderr)).toEqual([
      `taskville import git --project owned --root ${owned}`,
    ]);
    await follow(refused.stderr);
  });

  it("names the same commands where no project holds the folder", async () => {
    const loose = repository("loose");
    const refused = await run(["import", "git"], loose);
    expect(refused.code).toBe(1);
    expect(refused.stderr).toContain("No project root contains");
    const [added, imported] = await follow(refused.stderr, loose);
    expect(added).toContain("Added project loose");
    expect(imported).toContain("Import done");
  });

  it("carries the --home that was given into the commands", async () => {
    const other = repository("third");
    const refused = await cli(
      ["import", "git", "--project", "configured", "--root", other, "--home", home],
      { cwd: nowhere, env: {} },
    );
    for (const command of commands(refused.stderr)) expect(command).toContain(`--home ${home}`);
    expect(commands(refused.stderr).length).toBeGreaterThan(0);
  });

  it("names a pair that the list shows where the folder is in no repository", async () => {
    const refused = await run(["import", "git"]);
    expect(refused.code).toBe(1);
    expect(refused.stderr).toContain("Pass --project <id> and --root <path>");
    expect(refused.stderr).not.toContain("project add");
    const listed = (await run(["project", "list"])).stdout.split("\n");
    const [id, , root] = (listed.find((line) => line.startsWith("configured\t")) ?? "").split("\t");
    const result = await run([
      "import",
      "git",
      "--project",
      id as string,
      "--root",
      root as string,
    ]);
    expect(result.code, result.stderr).toBe(0);
  });

  it("offers no project that the engine would refuse", async () => {
    const tabbed = repository("bell\u0007here");
    const refused = await run(["import", "git", "--project", "configured", "--root", tabbed]);
    expect(refused.stderr).toContain("contains a control character");
    expect(refused.stderr).not.toContain("project add");
    expect(refused.stderr).not.toContain("\u0007");
    const [first] = await follow(refused.stderr);
    expect(first).toContain("Import done");
  });

  it("says that there is no such folder, and names no project to add for it", async () => {
    const gone = join(dir.path, "gone");
    const refused = await run(["import", "git", "--project", "configured", "--root", gone]);
    expect(refused.code).toBe(1);
    expect(refused.stderr).toContain(`There is no folder at ${gone}`);
    expect(refused.stderr).not.toContain("project add");
    await follow(refused.stderr);
  });
});
