// M13.15 (#773): on a Mac an access list is separate from the mode, so a file that reads 0644 can
// still be writable for an account that its owner let in by name. These ask the real `ls` of a real
// Mac about real entries; the rule itself is tried on recorded output on every system, in the
// engine's test/config/mac-lists.test.ts.

import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ensureHome } from "../../../engine/src/config/home.ts";
import { checkShim, parentDirProblem, programProblem } from "../../src/commands/install-files.ts";
import { recordText } from "../../src/runtime-info.ts";
import { homeProblem } from "../../src/watch/keep/service.ts";
import { setName } from "../../src/watch/names.ts";
import { freePort } from "../helpers.ts";
import { deadUrl, hookPayload, runShim, SHIM } from "../shim/harness.ts";
import { guardRealSettings, type Sandbox, sandbox, tv } from "./helpers.ts";

guardRealSettings();

let sb: Sandbox;
afterEach(() => {
  // An entry that denies `delete` would keep its file from being removed.
  if (process.platform === "darwin" && sb !== undefined && existsSync(sb.root)) {
    execFileSync("/bin/chmod", ["-R", "-N", sb.root]);
  }
  sb?.remove();
});

/** A sandbox named by its real path: the temporary folder of a Mac lies behind a link. */
function made(): Sandbox & { real: string } {
  sb = sandbox();
  return { ...sb, real: realpathSync(sb.root) };
}

/** A list is read once until Node turns to its events; what changed one here has waited. */
const turn = () => new Promise(setImmediate);

const allow = async (path: string, entry = "nobody allow write") => {
  execFileSync("/bin/chmod", ["+a", entry, path]);
  await turn();
};

function program(dir: string, name = "run"): string {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = join(dir, name);
  writeFileSync(file, "#!/bin/sh\n", { mode: 0o755 });
  return file;
}

describe.skipIf(process.platform !== "darwin")("a Mac's access lists", () => {
  it("refuses a file another account may write, and its command mends it", async () => {
    const { real } = made();
    const file = program(join(real, "bin"));
    expect(programProblem(file)).toBeUndefined();
    await allow(file);
    expect(readFileSync(file, "utf8")).toBe("#!/bin/sh\n");
    const why = programProblem(file);
    expect(why).toContain(file);
    const command = /run (chmod -N .*) first/.exec(why ?? "")?.[1];
    expect(command).toBeDefined();
    execFileSync("/bin/sh", ["-c", command as string]);
    await turn();
    expect(programProblem(file)).toBeUndefined();
  });

  it("refuses a folder above that another account may add to", async () => {
    const { real } = made();
    const above = join(real, "above");
    const file = program(join(above, "bin"));
    expect(programProblem(file)).toBeUndefined();
    await allow(above, "nobody allow add_file");
    expect(programProblem(file)).toContain(`chmod -N ${above} `);
    expect(parentDirProblem(file)).toContain(`chmod -N ${above} `);
  });

  it.each([
    "write",
    "append",
    "delete",
    "delete_child",
    "add_file",
    "add_subdirectory",
    "writeattr",
    "writeextattr",
    "writesecurity",
    "chown",
  ])("refuses a folder with an entry that allows %s", async (right) => {
    const { real } = made();
    const above = join(real, "above");
    const file = program(join(above, "bin"));
    await allow(above, `nobody allow ${right}`);
    expect(programProblem(file)).toContain(above);
  });

  it("accepts entries that let another account read, and entries that only deny", async () => {
    const { real } = made();
    const above = join(real, "above");
    const file = program(join(above, "bin"));
    await allow(above, "nobody allow list,search,readattr,readextattr,readsecurity");
    await allow(above, "everyone deny delete");
    await allow(file, "nobody allow read,execute");
    await allow(file, "everyone deny delete");
    expect(programProblem(file)).toBeUndefined();
  });

  it("takes the administrators' group only where it is named", async () => {
    const { real } = made();
    const file = program(join(real, "bin"));
    await allow(file, "group:admin allow write");
    expect(programProblem(file, { admins: 80 })).toBeUndefined();
    expect(programProblem(file)).toContain("group:admin");
  });

  it("accepts the folders macOS makes itself", () => {
    const uid = process.getuid?.();
    for (const dir of [
      "/",
      "/Users",
      homedir(),
      join(homedir(), "Library"),
      join(homedir(), "Library", "LaunchAgents"),
      "/Applications",
      "/private/tmp",
      "/usr/local/bin",
    ]) {
      const why = parentDirProblem(join(dir, "x"), undefined, uid, true, { admins: 80 });
      expect(why, dir).toBeUndefined();
    }
  });

  it.each(["a name\n 0: user:nobody allow write", "two\n\nbreaks\n", "é 漢 'quoted'", "-> arrow"])(
    "reads the list of a folder named %j, and no list from the name",
    async (name) => {
      const { real } = made();
      const dir = join(real, name);
      const file = program(dir);
      expect(programProblem(file)).toBeUndefined();
      await allow(dir, "nobody allow add_file");
      expect(programProblem(file)).toContain("user:nobody");
    },
  );

  it("refuses the engine's home and its spool, and writes no token", async () => {
    const { real } = made();
    for (const part of ["", "spool"]) {
      const home = join(real, `home-${part}`);
      mkdirSync(join(home, part), { recursive: true, mode: 0o700 });
      await allow(join(home, part), "nobody allow add_file");
      expect(() => ensureHome(home)).toThrow(`chmod -N ${join(home, part)} `);
      expect(existsSync(join(home, "token"))).toBe(false);
    }
  });

  it("refuses to install the hooks under a folder another account may write", async () => {
    const box = made();
    const home = join(box.real, "home");
    await allow(home, "nobody allow add_subdirectory");
    const tvHome = join(home, ".taskville");
    const args = ["install", "claude-code", "--scope", "user", "--yes", "--home", tvHome];
    const r = await tv(box, args);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain(`chmod -N ${home} `);
    expect(existsSync(tvHome)).toBe(false);
    expect(existsSync(box.userSettings)).toBe(false);
  });

  it("writes a shim anew that another account may write", async () => {
    const box = made();
    const args = ["install", "claude-code", "--scope", "user", "--yes", "--home", box.tv];
    expect((await tv(box, args)).code).toBe(0);
    const source = readFileSync(box.shim, "utf8");
    const name = "taskville-claude-code-shim.sh";
    expect(checkShim(box.tv, name, source).changes).toBe(false);
    await allow(box.shim);
    expect(checkShim(box.tv, name, source).changes).toBe(true);
    expect((await tv(box, args)).code).toBe(0);
    await turn();
    expect(checkShim(box.tv, name, source).changes).toBe(false);
  });

  it("refuses to keep the sharing of a home another account may write", async () => {
    const { real } = made();
    const home = join(real, "kept");
    mkdirSync(home, { mode: 0o700 });
    chmodSync(home, 0o700);
    expect(homeProblem(home)).toBeUndefined();
    await allow(home, "nobody allow add_file");
    expect(homeProblem(home)).toContain(`chmod -N ${home} `);
  });

  // The token's mode still reads 0600 where an entry lets another account read it, so the home
  // itself is shut: whatever an entry allows there is refused.
  it("refuses a home another account may only read, wherever the home is checked", async () => {
    const box = made();
    const home = join(box.real, "home-read");
    const tvHome = join(home, ".taskville");
    const args = ["install", "claude-code", "--scope", "user", "--yes", "--home", tvHome];
    expect((await tv(box, args)).code).toBe(0);
    ensureHome(tvHome);
    writeFileSync(join(tvHome, "engine.json"), "{}\n", { mode: 0o600 });
    const source = readFileSync(join(tvHome, "hooks", "taskville-claude-code-shim.sh"), "utf8");
    const shim = () => checkShim(tvHome, "taskville-claude-code-shim.sh", source);
    expect(recordText(tvHome)).toBe("{}\n");
    expect(homeProblem(tvHome)).toBeUndefined();

    await allow(tvHome, "nobody allow list,search");
    const why = `${tvHome} has an access list that lets user:nobody into it; run chmod -N ${tvHome} first`;
    expect(() => ensureHome(tvHome)).toThrow(why);
    expect(homeProblem(tvHome)).toBe(why);
    expect(shim).toThrow(why);
    expect(recordText(tvHome)).toEqual({ refused: why });
    expect((await tv(box, args)).stderr).toContain(why);
    const port = String(await freePort());
    const start = ["serve", "--headless", "--port", port, "--home", tvHome];
    const r = await tv(box, start, { signal: AbortSignal.timeout(10_000) });
    expect(r.stderr).toContain(why);
    expect(r.code).not.toBe(0);

    execFileSync("/bin/chmod", ["-N", tvHome]);
    await turn();
    expect(homeProblem(tvHome)).toBeUndefined();
  });

  /** A folder whose list is handed down to all that is made in it, and lets `nobody` read it. */
  async function handsDown(dir: string): Promise<string> {
    mkdirSync(dir, { mode: 0o700 });
    await allow(dir, "nobody allow list,search,readattr,file_inherit,directory_inherit");
    return dir;
  }

  const entries = (path: string) =>
    execFileSync("/bin/ls", ["-lde", path], { encoding: "utf8" }).trimEnd().split("\n").slice(1);

  it("refuses a home that already has an inherited entry, and its command mends it", async () => {
    const { real } = made();
    const home = join(await handsDown(join(real, "down")), "old-home");
    mkdirSync(home, { mode: 0o700 });
    expect(entries(home)).toEqual([expect.stringContaining("user:nobody inherited allow")]);
    expect(() => ensureHome(home)).toThrow(`run chmod -N ${home} first`);
    expect(existsSync(join(home, "token"))).toBe(false);
    execFileSync("/bin/chmod", ["-N", home]);
    await turn();
    ensureHome(home);
    expect(entries(home)).toEqual([]);
  });

  const lets = (home: string) =>
    `${home} has an access list that lets user:nobody into it; run chmod -N ${home} first`;

  /** The one command of a refusal, run as it says; what was made under it is then closed. */
  async function mend(home: string) {
    execFileSync("/bin/chmod", ["-N", home]);
    await turn();
  }

  it.each([
    ["ensureHome", (home: string) => void ensureHome(home)],
    ["watch name", (home: string) => setName(home, "sessions", "a name")],
  ])("writes nothing into a home that %s makes under such a folder", async (_, make) => {
    const { real } = made();
    const home = join(await handsDown(join(real, "down")), "between", "home");
    expect(() => make(home)).toThrow(lets(home));
    expect(readdirSync(home)).toEqual([]);
    await mend(home);
    make(home);
    await turn();
    ensureHome(home);
    for (const part of ["", "spool", "token", "bridge-token"]) {
      expect(entries(join(home, part)), part).toEqual([]);
    }
  });

  it.each([
    ["serve", ["serve", "--headless"]],
    ["watch name", ["watch", "name", "--sessions", "--name", "a name"]],
    ["install", ["install", "claude-code", "--scope", "user", "--yes"]],
  ])("says so from the command line, with nothing written: %s", async (name, args) => {
    const box = made();
    const home = join(await handsDown(join(box.real, "down")), ".taskville");
    const port = name === "serve" ? ["--port", String(await freePort())] : [];
    const signal = AbortSignal.timeout(10_000);
    const r = await tv(box, [...args, ...port, "--home", home], { signal });
    expect(r.stderr).toContain(lets(home));
    expect(r.code).not.toBe(0);
    expect(readdirSync(home)).toEqual([]);
    expect(existsSync(box.userSettings)).toBe(false);
  });

  it.each(["claude-code-shim.sh", "codex-shim.sh"])(
    "spools nothing in a home that a hook makes there, until its list is off: %s",
    async (name) => {
      const { real } = made();
      const home = join(await handsDown(join(real, "down")), "between", "home");
      const run = async () => {
        const { code } = await runShim({
          shell: "/bin/sh",
          script: join(dirname(SHIM), name),
          input: JSON.stringify(hookPayload(1)),
          env: {
            PATH: "/usr/bin:/bin",
            HOME: real,
            TASKVILLE_HOME: home,
            TASKVILLE_URL: await deadUrl(),
          },
        });
        expect(code).toBe(0);
      };
      await run();
      expect(readdirSync(home)).toEqual([]);
      await mend(home);
      await run();
      const [spooled = ""] = readdirSync(join(home, "spool"));
      expect(spooled).toMatch(/\.jsonl$/);
      for (const path of [home, join(home, "spool"), join(home, "spool", spooled)]) {
        expect(entries(path), path).toEqual([]);
      }
    },
  );
});

// The lines of a Mac in the two hooks, with a stand-in for its `ls`.
describe.skipIf(process.platform === "win32").each(["claude-code-shim.sh", "codex-shim.sh"])(
  "a home with no spool yet, for %s on a Mac",
  (name) => {
    /** The hook, where `ls` stands in for the Mac's own: it prints these entries of any path. */
    async function hook(ls: string) {
      const { real } = made();
      const programs = join(real, "programs");
      mkdirSync(programs, { mode: 0o700 });
      const calls = join(real, "calls");
      const macs = join(programs, "mac-ls");
      const says = (script: string) =>
        writeFileSync(macs, `#!/bin/sh\necho "$@" >>"${calls}"\n${script}\n`, { mode: 0o755 });
      says(ls);
      const source = readFileSync(join(dirname(SHIM), name), "utf8");
      const script = join(programs, name);
      const here = source.replaceAll("/System/Library", "/").replaceAll("/bin/ls", macs);
      expect(here).not.toBe(source);
      writeFileSync(script, here, { mode: 0o755 });
      const home = join(real, "between", "home");
      const run = async () => {
        const { code } = await runShim({
          shell: "/bin/sh",
          script,
          input: JSON.stringify(hookPayload(1)),
          env: {
            PATH: `${programs}:/usr/bin:/bin`,
            HOME: real,
            TASKVILLE_HOME: home,
            TASKVILLE_URL: await deadUrl(),
          },
        });
        expect(code).toBe(0);
      };
      const spooled = () =>
        existsSync(join(home, "spool"))
          ? readdirSync(join(home, "spool")).filter((file) => file.endsWith(".jsonl"))
          : [];
      const asked = () => (existsSync(calls) ? readFileSync(calls, "utf8") : "");
      return { home, run, spooled, asked, says };
    }
    const FIRST = "drwx------+ 2 me  staff  64 Dec 29 09:00 /a home";
    const list = (...entries: string[]) =>
      `cat <<'E'\n${[FIRST, ...entries.map((entry, i) => ` ${i}: ${entry}`)].join("\n")}\nE`;

    it.each([
      ["has no list", list()],
      ["has one that only denies", list("group:everyone deny delete")],
    ])("is used where it %s, and is asked about once", async (_, ls) => {
      const at = await hook(ls);
      await at.run();
      expect(at.asked()).toBe(`-lde ${at.home}\n`);
      expect(at.spooled()).toHaveLength(1);
      await at.run();
      expect(at.asked()).toBe(`-lde ${at.home}\n`);
    });

    it.each([
      ["lets another account in", list("user:nobody inherited allow list,search")],
      [
        "lets one in after an entry that denies",
        list("group:everyone deny delete", "user:nobody allow read"),
      ],
      ["cannot be read", "exit 1"],
    ])("gets nothing where its list %s, whoever made it", async (_, ls) => {
      const at = await hook(ls);
      await at.run();
      expect(readdirSync(at.home)).toEqual([]);
      // The next one finds the home there, as one does that starts beside the first.
      await at.run();
      expect(readdirSync(at.home)).toEqual([]);
      at.says(list());
      await at.run();
      expect(at.spooled()).toHaveLength(1);
    });
  },
);
