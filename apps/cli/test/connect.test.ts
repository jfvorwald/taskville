import { spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { cli, freePort, startServe, tempDir } from "./helpers.ts";

// M13.05: what the desktop app runs to connect a project. `init --ask-first` shows the whole
// change, the project too, and writes nothing before the yes. `--piped` lets a program show it and
// answer.

const dirs: { remove: () => void }[] = [];
afterAll(() => {
  for (const d of dirs) d.remove();
});

const SETTINGS = '{\n  "model": "opus"\n}\n';

function sandbox() {
  // Under 20 characters: a longer random name in a Windows path may read as a key.
  const dir = tempDir("tv-connect-");
  dirs.push(dir);
  const repo = join(dir.path, "my-app");
  const home = join(dir.path, "home");
  mkdirSync(join(repo, ".claude"), { recursive: true });
  mkdirSync(home);
  spawnSync("git", ["init", "-q"], { cwd: repo });
  const settings = join(repo, ".claude", "settings.local.json");
  writeFileSync(settings, SETTINGS);
  const top = realpathSync(repo);
  return { repo, top, home, settings: join(top, ".claude", "settings.local.json") };
}

/** Every file below `dir` with its bytes and mode. */
function contents(dir: string): Record<string, string> {
  const found: Record<string, string> = {};
  if (!existsSync(dir)) return found;
  for (const entry of readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const path = join(entry.parentPath, entry.name);
    found[path] = `${statSync(path).mode.toString(8)} ${readFileSync(path, "base64")}`;
  }
  return found;
}

describe("connecting a project", () => {
  const engineHome = tempDir("taskville-connect-engine-");
  dirs.push(engineHome);
  let serve: Awaited<ReturnType<typeof startServe>>;
  let url = "";
  beforeAll(async () => {
    const now = () => new Date("2026-12-28T09:00:00Z");
    serve = await startServe(engineHome.path, await freePort(), now);
    url = serve.url;
  });
  afterAll(async () => {
    await serve.stop();
  });

  const at = () => ["--home", engineHome.path, "--url", url];
  const projects = async () => {
    const r = await cli(["project", "list", "--json", ...at()], { cwd: engineHome.path });
    return (JSON.parse(r.stdout) as { projects: { name: string; roots: string[] }[] }).projects;
  };
  const isAdded = async (top: string) => (await projects()).some((p) => p.roots.includes(top));
  /** The hook programs install copies into the Taskville home. */
  const hooks = () => contents(join(engineHome.path, "hooks"));

  type Sandbox = ReturnType<typeof sandbox>;
  const init = (sb: Sandbox, args: string[], confirm?: (question: string) => Promise<boolean>) =>
    cli(["init", ...args, ...at()], { env: { HOME: sb.home }, cwd: sb.repo, confirm });

  // `core.worktree` in a folder's own `.git/config` tells git that its top is somewhere else.
  it.each([
    ["beside it, under a name that begins the same", ["my-app-2"]],
    ["in another folder", ["other", "there"]],
  ])("writes nothing where git places the repository %s", async (_what, elsewhere) => {
    const sb = sandbox();
    const there = join(sb.repo, "..", ...elsewhere);
    mkdirSync(there, { recursive: true });
    spawnSync("git", ["config", "core.worktree", there], { cwd: sb.repo });
    const all = () => ({ files: contents(join(sb.repo, "..")), there: readdirSync(there) });
    const before = all();
    for (const args of [["--yes"], ["--ask-first"]]) {
      const r = await init(sb, args, async () => true);
      expect(r.code).toBe(1);
      expect(r.stderr).toMatch(/does not hold this folder .*nothing was written/);
    }
    expect(all()).toEqual(before);
    expect(await isAdded(realpathSync(there))).toBe(false);
  });

  describe("init --ask-first", () => {
    it("shows the project, the backup and the diff, and has written nothing when it asks", async () => {
      const sb = sandbox();
      const before = { repo: contents(sb.repo), home: contents(sb.home), hooks: hooks() };
      let when: unknown;
      const asked: string[] = [];
      const r = await init(sb, ["--ask-first"], async (question) => {
        asked.push(question);
        when = {
          repo: contents(sb.repo),
          home: contents(sb.home),
          hooks: hooks(),
          added: await isAdded(sb.top),
        };
        return true;
      });
      expect(r).toMatchObject({ code: 0, stderr: "" });
      expect(when).toEqual({ ...before, added: false });
      expect(asked).toEqual([`Add my-app and write these hooks to ${sb.settings}?`]);
      const [shown = ""] = r.stdout.split("Added project");
      expect(shown).toMatch(/^Project: add my-app \(my-app(-\d+)?\) for /m);
      expect(shown).toContain(` for ${sb.top}\n`);
      expect(shown).toContain(`Backup: keep the file as it is in ${sb.settings}.taskville-backup`);
      expect(shown).toContain("SessionStart");
      expect(await isAdded(sb.top)).toBe(true);
      expect(readFileSync(sb.settings, "utf8")).toContain("SessionStart");
      expect(readFileSync(`${sb.settings}.taskville-backup`, "utf8")).toBe(SETTINGS);
    });

    it("leaves the project, the folder and the home as they are after a no", async () => {
      const sb = sandbox();
      const before = { repo: contents(sb.repo), home: contents(sb.home), hooks: hooks() };
      const r = await init(sb, ["--ask-first"], async () => false);
      expect(r.code).toBe(1);
      expect(r.stderr).toBe("taskville: not confirmed; nothing was written\n");
      expect({ repo: contents(sb.repo), home: contents(sb.home), hooks: hooks() }).toEqual(before);
      expect(await isAdded(sb.top)).toBe(false);
    });

    it("writes nothing where nobody can be asked", async () => {
      const sb = sandbox();
      const r = await init(sb, ["--ask-first"]);
      expect(r.code).toBe(1);
      expect(r.stderr).toContain("nothing was written");
      expect(await isAdded(sb.top)).toBe(false);
      const without = await init(sb, ["--ask-first", "--no-hooks"]);
      expect(without.code).toBe(1);
      expect(await isAdded(sb.top)).toBe(false);
    });

    it("asks for the project alone where no hooks are to be written", async () => {
      const sb = sandbox();
      const asked: string[] = [];
      const yes = async (question: string) => {
        asked.push(question);
        return true;
      };
      expect((await init(sb, ["--ask-first", "--no-hooks"], yes)).code).toBe(0);
      expect(asked).toEqual(["Add my-app?"]);
      expect(await isAdded(sb.top)).toBe(true);
      expect(readFileSync(sb.settings, "utf8")).toBe(SETTINGS);
    });

    it("asks for the project where the hooks are there already", async () => {
      const sb = sandbox();
      const scope = ["--scope", "project", "--project-dir", sb.repo, "--yes", ...at()];
      const io = { env: { HOME: sb.home }, cwd: sb.repo };
      expect((await cli(["install", "claude-code", ...scope], io)).code).toBe(0);
      const no = await init(sb, ["--ask-first"], async () => false);
      expect(no.code).toBe(1);
      expect(await isAdded(sb.top)).toBe(false);
      expect((await init(sb, ["--ask-first"], async () => true)).code).toBe(0);
      expect(await isAdded(sb.top)).toBe(true);
    });

    it("asks for the hooks alone where the project is there already, and then for nothing", async () => {
      const sb = sandbox();
      expect((await init(sb, ["--no-hooks"])).code).toBe(0);
      const asked: string[] = [];
      const yes = async (question: string) => {
        asked.push(question);
        return true;
      };
      const r = await init(sb, ["--ask-first"], yes);
      expect(r.code).toBe(0);
      expect(r.stdout).toContain("my-app is already set up");
      expect((await init(sb, ["--ask-first"], yes)).code).toBe(0);
      expect(asked).toEqual([`Write these hooks to ${sb.settings}?`]);
    });

    it("adds nothing when the settings changed while they were read", async () => {
      const sb = sandbox();
      const other = '{\n  "model": "sonnet"\n}\n';
      const r = await init(sb, ["--ask-first"], async () => {
        writeFileSync(sb.settings, other);
        return true;
      });
      expect(r.code).toBe(1);
      expect(r.stderr).toContain("nothing was written");
      expect(readFileSync(sb.settings, "utf8")).toBe(other);
      expect(await isAdded(sb.top)).toBe(false);
    });

    it("follows no link put in place of the settings folder while they were read", async () => {
      const sb = sandbox();
      const other = sandbox();
      const r = await init(sb, ["--ask-first"], async () => {
        renameSync(join(sb.repo, ".claude"), join(sb.repo, "was"));
        symlinkSync(join(other.repo, ".claude"), join(sb.repo, ".claude"));
        return true;
      });
      expect(r.code).toBe(1);
      expect(r.stderr).toContain("is a symlink");
      expect(contents(join(other.repo, ".claude"))).toEqual({
        [join(other.repo, ".claude", "settings.local.json")]: expect.any(String),
      });
      expect(readFileSync(other.settings, "utf8")).toBe(SETTINGS);
      expect(await isAdded(sb.top)).toBe(false);
    });

    it("keeps what an editor saves while the project is being added", async () => {
      const sb = sandbox();
      const edited = '{\n  "model": "haiku"\n}\n';
      let err = "";
      const code = await cli(["init", "--ask-first", ...at()], {
        env: { HOME: sb.home },
        cwd: sb.repo,
        confirm: async () => true,
        stdout: (text) => {
          if (text.startsWith("Added project")) writeFileSync(sb.settings, edited);
        },
        stderr: (text) => {
          err += text;
        },
      }).then((r) => r.code);
      expect(code).toBe(1);
      expect(err).toContain("changed while waiting; the hooks were not written");
      expect(readFileSync(sb.settings, "utf8")).toBe(edited);
      expect(existsSync(`${sb.settings}.taskville-backup`)).toBe(false);
    });

    it("adds no second project when somebody added the folder meanwhile", async () => {
      const sb = sandbox();
      const r = await init(sb, ["--ask-first"], async () => {
        await cli(["project", "add", "--name", "Early", "--root", sb.top, ...at()], {
          cwd: engineHome.path,
        });
        return true;
      });
      expect(r.code).toBe(0);
      expect(r.stdout).toContain("Early is already set up");
      const mine = (await projects()).filter((p) => p.roots.includes(sb.top));
      expect(mine.map((p) => p.name)).toEqual(["Early"]);
      expect(readFileSync(sb.settings, "utf8")).toContain("SessionStart");
    });

    it("shows everything before it writes with --yes too", async () => {
      const sb = sandbox();
      const r = await init(sb, ["--ask-first", "--yes"]);
      expect(r).toMatchObject({ code: 0, stderr: "" });
      expect(r.stdout.indexOf("SessionStart")).toBeGreaterThan(0);
      expect(r.stdout.indexOf("Added project")).toBeGreaterThan(r.stdout.indexOf("SessionStart"));
      expect(await isAdded(sb.top)).toBe(true);
    });

    // Windows allows no control character in a folder name.
    it.skipIf(process.platform === "win32").each(["a\u001b]52;c;eA==\u0007b", "tab at the end\t"])(
      "prints and adds nothing of a folder with a control character: %j",
      async (name) => {
        const sb = sandbox();
        const odd = join(sb.home, name);
        mkdirSync(odd);
        spawnSync("git", ["init", "-q"], { cwd: odd });
        const at2 = { env: { HOME: sb.home }, cwd: odd, confirm: async () => true };
        const r = await cli(["init", "--ask-first", ...at()], at2);
        expect(r.code).toBe(1);
        // biome-ignore lint/suspicious/noControlCharactersInRegex: they are what is looked for.
        expect(r.stdout + r.stderr).not.toMatch(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/);
        expect(r.stderr).toContain("control character");
      },
    );

    it("writes no hooks when the project cannot be added after the yes", async () => {
      const sb = sandbox();
      const r = await init(sb, ["--ask-first", "--name", "Kite Fen"], async () => {
        // Another command took the ID in the meantime.
        await cli(["project", "add", "--name", "Other", "--id", "kite-fen", ...at()], {
          cwd: engineHome.path,
        });
        return true;
      });
      expect(r.code).toBe(2);
      expect(r.stderr).toContain("already exists");
      expect(readFileSync(sb.settings, "utf8")).toBe(SETTINGS);
      expect(existsSync(`${sb.settings}.taskville-backup`)).toBe(false);
    });
  });

  // The app shows this sentence as it is.
  it("says that git is missing, and not that the folder is no repository", async () => {
    const sb = sandbox();
    const r = await cli(["init", "--ask-first", ...at()], {
      env: { HOME: sb.home, PATH: sb.home },
      cwd: sb.repo,
    });
    expect(r.code).toBe(1);
    expect(r.stderr).toBe("taskville: git was not found. Install Git, then try again.\n");
  });

  describe("--piped", () => {
    /** Runs the program itself, answers its question with `answer`, or ends its input. */
    async function piped(sb: Sandbox, args: string[], answer: string | undefined) {
      const main = join(import.meta.dirname, "..", "src", "main.ts");
      const child = spawn(process.execPath, [main, "--piped", ...args, ...at()], {
        cwd: sb.repo,
        env: { PATH: process.env.PATH, HOME: sb.home },
      });
      const lines: { text?: string; ask?: string }[] = [];
      let out = "";
      let err = "";
      child.stderr.on("data", (chunk) => {
        err += chunk;
      });
      child.stdout.on("data", (chunk) => {
        out += chunk;
        const whole = out.split("\n");
        out = whole.pop() as string;
        for (const line of whole) {
          lines.push(JSON.parse(line));
          if (lines.at(-1)?.ask !== undefined) child.stdin.end(answer);
        }
      });
      const code = await new Promise((resolve) => child.once("close", resolve));
      expect(out).toBe("");
      return { code, lines, err };
    }

    it("gives the text and the question as lines of JSON, and takes yes from its input", async () => {
      const sb = sandbox();
      const r = await piped(sb, ["init", "--ask-first"], "yes\n");
      expect(r).toMatchObject({ code: 0, err: "" });
      const ask = r.lines.findIndex((line) => line.ask !== undefined);
      expect(r.lines[ask]).toEqual({ ask: `Add my-app and write these hooks to ${sb.settings}?` });
      const shown = r.lines.slice(0, ask).map((line) => line.text);
      expect(shown.join("")).toContain("SessionStart");
      expect(await isAdded(sb.top)).toBe(true);
    });

    it.each([
      ["no\n", "a no"],
      ["y\n", "anything but the word yes"],
      ["yes \n", "a yes with something more"],
      ["yes", "a line that was cut off"],
      ["", "the end of its input"],
    ])("takes %j as %s", async (answer) => {
      const sb = sandbox();
      const r = await piped(sb, ["init", "--ask-first"], answer);
      expect(r.code).toBe(1);
      expect(r.err).toBe("taskville: not confirmed; nothing was written\n");
      expect(readFileSync(sb.settings, "utf8")).toBe(SETTINGS);
      expect(await isAdded(sb.top)).toBe(false);
    });

    it("is taken once, and first", async () => {
      const sb = sandbox();
      const r = await piped(sb, ["--piped", "init", "--ask-first"], "yes\n");
      expect(r.code).toBe(1);
      expect(r.err).toContain('Unknown command "--piped"');
    });

    it("works for the hooks of Codex", async () => {
      const sb = sandbox();
      const args = ["install", "codex", "--scope", "project", "--project-dir", sb.repo];
      const no = await piped(sb, args, "no\n");
      expect(no.code).toBe(1);
      expect(existsSync(join(sb.repo, ".codex"))).toBe(false);
      expect((await piped(sb, args, "yes\n")).code).toBe(0);
      expect(existsSync(join(sb.repo, ".codex", "hooks.json"))).toBe(true);
    });
  });
});
