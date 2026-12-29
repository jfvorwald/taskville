// M13.15 (#773): on a Mac an access list is separate from the mode, so a file that reads 0644 can
// still be writable for an account that its owner let in by name. These ask the real `ls` of a real
// Mac about real entries; the rule itself is tried on recorded output on every system, in the
// engine's test/config/mac-lists.test.ts.

import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ensureHome } from "../../../engine/src/config/home.ts";
import { checkShim, parentDirProblem, programProblem } from "../../src/commands/install-files.ts";
import { homeProblem } from "../../src/watch/keep/service.ts";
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
});
