// M11.57 (#788): where `import` cannot take a folder, it names commands that work. Each is run here
// as it was printed, against a real engine. Everything is invented and lives in a temporary folder.

import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { runImportGit } from "@taskville/engine/src/importers/git/run.ts";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { cli, freePort, realTempDir, startServe } from "./helpers.ts";

vi.mock("@taskville/engine/src/importers/git/run.ts", async (original) => {
  const run = await original<typeof import("@taskville/engine/src/importers/git/run.ts")>();
  return { ...run, runImportGit: vi.fn(run.runImportGit) };
});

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

/** Adds a project that has no root, which the engine takes and the command does not offer. */
async function rootless(id: string) {
  const token = readFileSync(join(home, "token"), "utf8").trim();
  const made = await fetch(`${engine.url}/v1/projects`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ id, name: id, roots: [] }),
  });
  expect(made.status).toBe(201);
}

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
    const [added, imported] = await follow(refused.stderr.split("\nOr if ")[1] as string);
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
    await follow(refused.stderr.split("\nOr if ")[1] as string);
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

  it("offers one for a folder whose name is cut in the middle of a pair", async () => {
    const long = repository(`${"a".repeat(99)}\u{1F600}b`);
    const refused = await run(["import", "git", "--project", "configured", "--root", long]);
    expect(refused.stderr).not.toContain("no project can be made");
    expect(await follow(refused.stderr.split("\nOr if ")[1] as string)).toHaveLength(2);
  });

  it("asks Git about no root that the message does not need, and about none twice", async () => {
    const owned = repository("asked-about");
    const plain = join(dir.path, "asked-plain");
    mkdirSync(join(plain, "inside"), { recursive: true });
    const add = (id: string, root: string) =>
      run(["project", "add", "--id", id, "--name", id, "--root", root]);
    expect((await add("asked", owned)).code).toBe(0);
    expect((await add("asked-plain", plain)).code).toBe(0);
    mkdirSync(join(owned, "inside"));
    const asked = vi.mocked(runImportGit);
    const about = async (project: string, root: string) => {
      asked.mockClear();
      await run(["import", "git", "--project", project, "--root", root]);
      return asked.mock.calls.map(([path]) => path);
    };

    // Each that does not answer takes ten seconds.
    expect(await about("configured", join(owned, "inside"))).toEqual([owned]);
    expect(await about("asked-plain", join(plain, "inside"))).toEqual([plain]);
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

  // A line break in a name would put a line of its own, which reads as a command, into the message.
  it.each([
    ["a line feed", "odd\n  taskville unpair"],
    ["a line separator", "odd\u2028  taskville unpair"],
    ["a mark that turns the text round", "odd\u202ename"],
  ])("prints no command for a folder whose name holds %s", async (_, name) => {
    const odd = repository(name);
    // One that has nothing odd in it is printed all the same.
    const named = await run(["import", "git", "--project", "configured", "--root", odd]);
    expect(commands(named.stderr)).toEqual([
      `taskville import git --project configured --root ${configured}`,
    ]);
    expect(named.stderr).not.toMatch(/[\p{Cf}\p{Zl}\p{Zp}]/u);
    await rootless(`no-root-${Buffer.from(name).toString("hex").slice(0, 24)}`);
    for (const [argv, cwd] of [
      [["import", "git", "--root", odd], nowhere],
      [["import", "git"], odd],
    ] as const) {
      const refused = await run([...argv], cwd);
      expect(refused.code).toBe(1);
      expect(commands(refused.stderr)).toEqual([]);
      expect(refused.stderr).toContain("holds a character that cannot be pasted safely");
      expect(refused.stderr).toContain(`${join(dir.path, "repos")}/odd\ufffd`);
      // One line, with nothing in it that breaks or turns it.
      expect(refused.stderr.slice(0, -1)).not.toMatch(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u);
    }
  });

  // Alone on the line, such a name would ask `project add` for its usage instead.
  it.each(["-h", "--help"])("names commands that work for a folder called %s", async (name) => {
    const other = repository(name);
    const refused = await run(["import", "git", "--project", "configured", "--root", other]);
    const [added, imported] = await follow(refused.stderr.split("\nOr if ")[1] as string);
    expect(added).toContain(`(${name})`);
    expect(imported).toContain("Import done");
  });

  it("names the first root that is still a folder, and none where no root is", async () => {
    const gone = repository("was-here");
    const stays = repository("stays");
    const other = repository("fourth");
    const add = ["project", "add", "--id", "two", "--name", "two", "--root", gone];
    expect((await run([...add, "--root", stays])).code).toBe(0);
    const one = repository("was-alone");
    expect(
      (await run(["project", "add", "--id", "one", "--name", "one", "--root", one])).code,
    ).toBe(0);
    rmSync(gone, { recursive: true });
    rmSync(one, { recursive: true });

    const refused = await run(["import", "git", "--project", "two", "--root", other]);
    expect(commands(refused.stderr)[0]).toBe(`taskville import git --project two --root ${stays}`);
    expect(await follow(`  ${commands(refused.stderr)[0]}`)).toHaveLength(1);

    const none = await run(["import", "git", "--project", "one", "--root", other]);
    expect(refused.stderr).toContain("Import a root of the project");
    expect(none.stderr).not.toContain("Import a root of the project");
    expect(none.stderr).not.toContain(one);
  });

  it("takes a link into a repository for a folder of that repository", async () => {
    const inside = join(repository("linked-to"), "inside");
    mkdirSync(inside);
    const link = join(dir.path, "link");
    symlinkSync(inside, link);
    const refused = await run(["import", "git", "--project", "configured", "--root", link]);
    const [added, imported] = await follow(refused.stderr.split("\nOr if ")[1] as string);
    expect(added).toContain("Added project");
    expect(imported).toContain("Import done");
  });

  it("takes a link into a repository for that too where the command is typed in it", async () => {
    const top = repository("typed-in");
    mkdirSync(join(top, "inside"));
    const link = join(dir.path, "typed-in-link");
    symlinkSync(join(top, "inside"), link);
    const refused = await run(["import", "git"], link);
    expect(commands(refused.stderr)[0]).toContain(`--root ${top}`);
    expect(await follow(refused.stderr)).toHaveLength(2);
  });

  it("offers no import for a folder with no `.git` at it or above", async () => {
    const plain = join(dir.path, "no-repository");
    mkdirSync(plain);
    const refused = await run(["import", "git", "--project", "configured", "--root", plain]);
    expect(refused.stderr).toContain(`${plain} is in no Git repository`);
    expect(refused.stderr).not.toContain("project add");
  });

  it("says that it does not know where only a `.git` is there, and what it offers works", async () => {
    const hollow = join(dir.path, "hollow");
    mkdirSync(join(hollow, ".git"), { recursive: true });
    const refused = await run(["import", "git", "--project", "configured", "--root", hollow]);
    expect(refused.stderr).toContain(`Or if ${hollow} is a Git repository, give it a project`);

    const whole = repository("holds-hollow");
    const inside = join(whole, "inside");
    mkdirSync(join(inside, ".git"), { recursive: true });
    const taken = await run(["import", "git"], inside);
    expect(commands(taken.stderr)[0]).toContain(`--root ${inside}`);
    expect(await follow(taken.stderr)).toHaveLength(2);
  });

  // A command is pasted into PowerShell or the Command Prompt, and nothing says which. To the
  // second an apostrophe quotes nothing: a space then splits the path, and `&` starts what follows.
  it.each([
    ["an ampersand", "one & echo two", undefined],
    ["a percent sign", "one %OS% two", undefined],
    ["a caret", "one ^ two", undefined],
    ["a space and other letters", "my répo (1)", '"'],
    ["an apostrophe", "it's mine", '"'],
    ["a dollar sign", "one $HOME two", undefined],
  ])(
    "on Windows prints a command for a name with %s only where both shells take it",
    async (_, name, quote) => {
      const odd = repository(name);
      const id = `shell-${Buffer.from(name).toString("hex").slice(0, 24)}`;
      expect((await run(["project", "add", "--id", id, "--name", id, "--root", odd])).code).toBe(0);
      mkdirSync(join(odd, "inside"));
      const refused = await cli(
        ["import", "git", "--project", "configured", "--root", join(odd, "inside")].concat([
          "--home",
          home,
          "--url",
          engine.url,
        ]),
        { cwd: nowhere, platform: "win32" },
      );
      expect(refused.code).toBe(1);
      if (quote !== undefined) {
        expect(commands(refused.stderr)[0]).toContain(`--root ${quote}${odd}${quote}`);
        return;
      }
      expect(commands(refused.stderr)).toEqual([]);
      expect(refused.stderr).toContain("holds a character that cannot be pasted safely");
    },
  );

  it("on Windows keeps the command for the folder's own project where another's name is odd", async () => {
    const add = (id: string, root: string) =>
      run(["project", "add", "--id", id, "--name", id, "--root", root]);
    expect((await add("odd-root", repository("this & that"))).code).toBe(0);
    const owned = repository("plainly-named");
    expect((await add("plainly", owned)).code).toBe(0);
    const refused = await cli(
      ["import", "git", "--project", "odd-root", "--root", owned, "--home", home],
      { cwd: nowhere, platform: "win32" },
    );
    expect(commands(refused.stderr)).toEqual([
      `taskville import git --project plainly --root ${owned} --home ${home}`,
    ]);
  });

  // A `.git` file names a folder, on Windows maybe one on another computer, and Git looks there.
  it("starts Git in no folder that no project has", async () => {
    const loose = repository("loose-too");
    const inside = join(loose, "inside");
    mkdirSync(inside);
    const asked = vi.mocked(runImportGit);
    const refusals = [];
    for (const kind of ["git", "transcripts"]) {
      for (const [argv, cwd] of [
        [[], inside],
        [["--root", loose], nowhere],
        [["--project", "configured", "--root", loose], nowhere],
        [["--project", "configured", "--root", inside], nowhere],
      ] as const) {
        asked.mockClear();
        const refused = await run(["import", kind, ...argv], cwd);
        expect(refused.code).toBe(1);
        refusals.push([kind, commands(refused.stderr).length]);
        // Of a project's own root it is asked, and the import would ask it too.
        const roots = new Set(asked.mock.calls.map(([path]) => path));
        const named = argv.includes("--project" as never) && kind === "git";
        expect([...roots], `${kind} ${argv.join(" ")}`).toEqual(named ? [configured] : []);
      }
    }
    expect(refusals).toEqual([
      ["git", 2],
      ["git", 2],
      ["git", 3],
      ["git", 3],
      // Any folder that a command is typed in could be the home.
      ["transcripts", 0],
      ["transcripts", 2],
      ["transcripts", 3],
      ["transcripts", 3],
    ]);
  });

  // There a look alone signs in to the computer that the path names.
  it("on Windows does not look at a network path that no project has", async () => {
    const share = "\\\\server\\share\\repo";
    for (const [kind, more, offered] of [
      ["transcripts", ["--project", "configured"], 1],
      ["git", ["--project", "configured"], 1],
      ["git", [], 0],
    ] as const) {
      const argv = ["import", kind, ...more, "--root", share, "--home", home, "--url", engine.url];
      const refused = await cli([...argv], { cwd: nowhere, platform: "win32" });
      expect(refused.code).toBe(1);
      expect(refused.stderr).toContain(`${share} is on the network and in no project`);
      expect(refused.stderr).not.toContain("There is no folder");
      expect(commands(refused.stderr)).toHaveLength(offered);
    }
  });

  it("on Windows says of a folder no session could be matched against what is wrong with it", async () => {
    for (const [kind, more, offered] of [
      ["transcripts", ["--project", "configured"], 1],
      ["git", ["--project", "configured"], 1],
      ["git", [], 0],
    ] as const) {
      for (const odd of [
        "C:\\invented-secret.",
        "C:\\invented-secret \\repo",
        "C:\\invented|secret",
      ]) {
        const argv = ["import", kind, ...more, "--root", odd, "--home", home, "--url", engine.url];
        const refused = await cli([...argv], { cwd: nowhere, platform: "win32" });
        expect(refused.code).toBe(1);
        expect(refused.stderr).not.toContain("on the network");
        expect(refused.stderr).toContain(
          "name a folder on a drive or a network share, without a name ending in a dot or a space",
        );
        // As `project add` does it: a folder's name may be a secret.
        expect(refused.stderr).not.toContain("secret");
        expect(commands(refused.stderr)).toHaveLength(offered);
      }
    }
  });

  it("says that it does not know of an odd one either, and waits for none", async () => {
    const asking = (root: string) =>
      run(["import", "git", "--project", "configured", "--root", root]);
    // A head with nothing in it, beside all that belongs to one.
    const headless = join(dir.path, "headless");
    for (const name of ["objects", "refs"]) {
      mkdirSync(join(headless, ".git", name), { recursive: true });
    }
    writeFileSync(join(headless, ".git", "HEAD"), "");
    // A pipe that nobody writes to: whoever just reads it waits for good.
    const piped = join(dir.path, "piped");
    mkdirSync(piped);
    if (process.platform !== "win32") execFileSync("mkfifo", [join(piped, ".git")]);
    for (const root of [headless, piped]) {
      const refused = await asking(root);
      expect(refused.stderr).toContain(`if ${root} is a Git repository`);
    }
    // A bare one has a history and no folder of files.
    const bare = join(dir.path, "only-history.git");
    execFileSync("git", ["clone", "-q", "--bare", repository("to-be-bare"), bare]);
    expect(await follow((await asking(bare)).stderr.split("\nOr if ")[1] as string)).toHaveLength(
      2,
    );
  });

  it("offers it too where it is asked for in it, by a project without a root", async () => {
    const plain = join(dir.path, "plain-workspace");
    mkdirSync(plain);
    const add = ["project", "add", "--id", "plain", "--name", "plain", "--root", plain];
    expect((await run(add)).code).toBe(0);
    const inner = join(plain, "repo");
    execFileSync("cp", ["-R", repository("to-be-asked-in"), inner]);
    mkdirSync(join(inner, "src"));
    await rootless("without-root");

    const refused = await run(["import", "git", "--project", "without-root"], join(inner, "src"));

    expect(commands(refused.stderr)[0]).toContain(`--root ${inner}`);
    expect(await follow(refused.stderr)).toHaveLength(2);
  });

  it("names the project's own root for a folder of it that lies in the project's repository", async () => {
    const top = repository("has-a-workspace");
    const plain = join(top, "workspace");
    mkdirSync(join(plain, "inside"), { recursive: true });
    const add = ["project", "add", "--id", "nested", "--name", "nested"];
    expect((await run([...add, "--root", plain, "--root", top])).code).toBe(0);

    const refused = await run([
      ...["import", "git", "--project", "nested"],
      ...["--root", join(plain, "inside")],
    ]);

    // No other project for what this one has. Git takes the workspace for a part of the repository.
    expect(commands(refused.stderr)).toEqual([
      `taskville import git --project nested --root ${plain}`,
    ]);
    await follow(refused.stderr);
  });

  it("names the repository above a folder that is only a part of it", async () => {
    const top = repository("has-parts");
    const part = join(top, "part");
    mkdirSync(part);

    const refused = await run(["import", "git", "--project", "configured", "--root", part]);

    expect(refused.stderr).toContain(`if ${part} is part of the Git repository at ${top}, `);
    expect(refused.stderr).not.toContain(`${part} is a Git repository`);
    expect(await follow(refused.stderr.split("\nOr if ")[1] as string)).toHaveLength(2);
  });

  it("offers a repository in a root that is none a project of its own", async () => {
    const workspace = join(dir.path, "workspace");
    mkdirSync(workspace);
    const add = ["project", "add", "--id", "workspace", "--name", "workspace"];
    expect((await run([...add, "--root", workspace])).code).toBe(0);
    const inner = join(workspace, "repo");
    execFileSync("cp", ["-R", repository("to-be-inside"), inner]);

    const refused = await run(["import", "git", "--project", "workspace", "--root", inner]);

    expect(refused.stderr).toContain(`${workspace} is in no Git repository`);
    const [added, imported] = await follow(refused.stderr);
    expect(added).toContain("Added project");
    expect(imported).toContain("Import done");
  });

  it("takes a linked worktree and a submodule's folder for repositories", async () => {
    const whole = repository("has-worktree");
    const git = (...args: string[]) =>
      execFileSync("git", args, {
        cwd: whole,
        env: { PATH: process.env.PATH, HOME: nowhere, GIT_CONFIG_GLOBAL: "/dev/null" },
        stdio: "pipe",
      });
    const beside = join(dir.path, "worktree-beside");
    git("worktree", "add", "-q", beside);
    // As a submodule has it: a `.git` file that names its folder by a relative path.
    const inner = join(dir.path, "separate");
    mkdirSync(inner);
    execFileSync("cp", ["-R", join(whole, ".git"), join(dir.path, "separate.git")]);
    writeFileSync(join(inner, ".git"), "gitdir: ../separate.git\n");
    for (const root of [beside, inner]) {
      const refused = await run(["import", "git", "--project", "configured", "--root", root]);
      expect(await follow(refused.stderr.split("\nOr if ")[1] as string)).toHaveLength(2);
    }
  });

  it("names the project that has the folder where the named one has no root", async () => {
    const owned = repository("owned-by-another");
    const add = (id: string, ...rest: string[]) =>
      run(["project", "add", "--id", id, "--name", id, ...rest]);
    expect((await add("another", "--root", owned)).code).toBe(0);
    await rootless("rootless");
    mkdirSync(join(owned, "inside"));

    for (const kind of ["git", "transcripts"]) {
      const refused = await run(["import", kind, "--project", "rootless"], join(owned, "inside"));
      expect(commands(refused.stderr)).toEqual([
        `taskville import ${kind} --project another --root ${owned}`,
      ]);
    }
  });

  it("offers no root for `import git` that is in no Git repository", async () => {
    const plain = join(dir.path, "plain");
    mkdirSync(join(plain, "inside"), { recursive: true });
    const stays = repository("in-git");
    const other = repository("fifth");
    const add = (id: string, ...roots: string[]) =>
      run(["project", "add", "--id", id, "--name", id, ...roots.flatMap((r) => ["--root", r])]);
    expect((await add("mixed", plain, stays)).code).toBe(0);
    const bare = join(dir.path, "bare");
    mkdirSync(join(bare, "inside"), { recursive: true });
    expect((await add("bare", bare)).code).toBe(0);
    const asking = (kind: string, project: string, root: string) =>
      run(["import", kind, "--project", project, "--root", root]);

    // The first root is passed over for one that has a history.
    const mixed = await asking("git", "mixed", other);
    expect(commands(mixed.stderr)[0]).toBe(`taskville import git --project mixed --root ${stays}`);
    const none = await asking("git", "bare", other);
    expect(none.stderr).not.toContain("Import a root of the project");
    expect(commands(none.stderr).join("\n")).not.toContain("--project bare");
    // Nor the root above a folder.
    const inside = await asking("git", "bare", join(bare, "inside"));
    expect(commands(inside.stderr)).toEqual([]);
    expect(inside.stderr).toContain(`${bare} is in no Git repository`);
    // Another project's own root in it is imported there.
    const owned = join(bare, "repo");
    execFileSync("cp", ["-R", stays, owned]);
    expect((await add("owner", owned)).code).toBe(0);
    const others = await asking("git", "bare", owned);
    expect(commands(others.stderr)).toEqual([
      `taskville import git --project owner --root ${owned}`,
    ]);
    await follow(others.stderr);
    // And a folder inside that root by the root that has a history.
    mkdirSync(join(owned, "inside"));
    expect(commands((await asking("git", "bare", join(owned, "inside"))).stderr)).toEqual([
      `taskville import git --project owner --root ${owned}`,
    ]);
    // Where neither has one, a root of the named project that has.
    const fallback = await asking("git", "mixed", join(plain, "inside"));
    expect(fallback.stderr).toContain(`${plain} is in no Git repository`);
    expect(commands(fallback.stderr)).toEqual([
      `taskville import git --project mixed --root ${stays}`,
    ]);
    await follow(fallback.stderr);
    // Transcripts need none.
    const transcripts = await asking("transcripts", "bare", join(bare, "inside"));
    expect(commands(transcripts.stderr)).toEqual([
      `taskville import transcripts --project bare --root ${bare}`,
    ]);
  });
});
