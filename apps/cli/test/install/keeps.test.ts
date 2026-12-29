import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  backupBytes,
  readState,
  removeBackup,
  writeBackup,
} from "../../src/commands/install-files.ts";
import { realTempDir } from "../helpers.ts";
import { guardRealSettings, read, type Sandbox, sandbox, tv, WINDOWS } from "./helpers.ts";

// M11.56 (#787): installing the hooks keeps the settings file and its way back.

guardRealSettings();

let sb: Sandbox;
afterEach(() => {
  vi.restoreAllMocks();
  sb?.remove();
});

const write = (path: string, text: string) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
};
const backupOf = (path: string) => `${path}.taskville-backup`;

const TOOLS = ["claude-code", "codex"] as const;
type Tool = (typeof TOOLS)[number];
const userFile = (box: Sandbox, tool: Tool) =>
  tool === "codex" ? join(box.home, ".codex", "hooks.json") : box.userSettings;

const run = (verb: "install" | "uninstall", tool: Tool, env: Record<string, string> = {}) =>
  tv(sb, [verb, tool, "--scope", "user", "--yes"], { env: { HOME: sb.home, ...env } });

async function done(verb: "install" | "uninstall", tool: Tool, env: Record<string, string> = {}) {
  const r = await run(verb, tool, env);
  expect(r.code, r.stderr).toBe(0);
  return r;
}

/** Numbers a parse and a write spell another way, or cannot hold at all. */
const NUMBERS = [
  "9007199254740993",
  "-9007199254740993",
  "12345678901234567890",
  "1e400",
  "-1e400",
  "1e-400",
  "1.0",
  "-0",
  "-0.0",
  "1E5",
  "1.50",
  "0.1000000000000000055511151231257827",
  "100000000000000000000000",
];
const ODD = `{\n  "pluginConfig": {\n${NUMBERS.map((n, i) => `    "n${i}": ${n}`).join(",\n")}\n  },\n  "list": [${NUMBERS.join(", ")}]\n}\n`;

/** What is after `"n<i>": ` and between the brackets of `list`, as the file spells it. */
function spelled(text: string) {
  const named = NUMBERS.map((_, i) => new RegExp(`"n${i}": ([^,\\s}]+)`).exec(text)?.[1]);
  const list = /"list": \[([^\]]*)\]/.exec(text)?.[1]?.split(",");
  return { named, list: list?.map((x) => x.trim()) };
}
const AS_WRITTEN = { named: NUMBERS, list: NUMBERS };

describe.each(TOOLS)("numbers in the settings of %s", (tool) => {
  it("are written as they were spelled", async () => {
    sb = sandbox();
    const file = userFile(sb, tool);
    write(file, ODD);
    const installed = await done("install", tool);
    expect(spelled(read(file))).toEqual(AS_WRITTEN);
    // The diff shows none of them as a change.
    expect(installed.stdout).not.toMatch(/^[-+] {4}"n\d+"/m);
    await done("uninstall", tool);
    expect(read(file)).toBe(ODD);
  });

  it("are written as they were spelled by an uninstall that cannot restore the backup", async () => {
    sb = sandbox();
    const file = userFile(sb, tool);
    write(file, ODD);
    await done("install", tool);
    writeFileSync(file, read(file).replace('"list"', '"mine": 2.00,\n  "list"'));
    await done("uninstall", tool);
    expect(spelled(read(file))).toEqual(AS_WRITTEN);
    expect(read(file)).toContain('"mine": 2.00');
    expect(read(file)).not.toContain("taskville");
  });
});

describe.each(TOOLS)("what a %s install keeps of everything else", (tool) => {
  it.each([
    ["a key named __proto__", `{"__proto__": {"a": 1}, "env": {"__proto__": "x"}}\n`],
    ["escapes and lone surrogates", `{"a": "\\u0041\\/\\ud800", "\\u0062": "\\u2028"}\n`],
    ["keys that look like numbers", `{"a": 1, "10": 2, "2": 3}\n`],
    ["empty hooks of the user's", `{"hooks": {"Stop": [], "Other": []}, "env": {}}\n`],
  ])("keeps the meaning of %s, and uninstall gives the bytes back", async (_name, original) => {
    sb = sandbox();
    const file = userFile(sb, tool);
    write(file, original);
    await done("install", tool);
    const written = JSON.parse(read(file)) as Record<string, unknown>;
    const { hooks: _hooks, ...rest } = written;
    const { hooks: _before, ...before } = JSON.parse(original) as Record<string, unknown>;
    expect(rest).toStrictEqual(before);
    await done("uninstall", tool);
    expect(read(file)).toBe(original);
  });

  // Node 26.8.2 now and then reads a key of one escaped mark as a backslash (#729), which cannot
  // be brought about at will: here the reading of this one file is made to do what it does.
  it.each([
    ["a key", String.raw`{"\n":1}`, String.raw`{"\\":1}`],
    ["an event", String.raw`{"hooks":{"\n":[]}}`, String.raw`{"hooks":{"\\":[]}}`],
  ])("writes nothing where Node reads %s as another one (#729)", async (_name, text, misread) => {
    sb = sandbox();
    const file = userFile(sb, tool);
    const original = `${text}\n`;
    write(file, original);
    const real = JSON.parse;
    vi.spyOn(JSON, "parse").mockImplementation((given, reviver) =>
      real(given === original ? misread : given, reviver),
    );
    const r = await run("install", tool);
    expect(r.code).toBe(1);
    expect(r.stderr).toMatch(/cannot be rewritten without changing.*nothing was written/);
    expect(read(file)).toBe(original);
    expect(existsSync(backupOf(file))).toBe(false);
    expect(existsSync(sb.tv)).toBe(false);
  });
});

describe.each(TOOLS)("the backup of a %s install", (tool) => {
  const mine = `{ "mine": true }\r\n`;

  it.each([
    ["an empty marker, over a file that says nothing", "", "{ }\r\n"],
    ["an empty marker, over a file with settings", "", mine],
    ["a copy with other contents", `{"old": 1}\n`, mine],
  ])("is taken only once %s is moved away", async (_name, left, original) => {
    sb = sandbox();
    const file = userFile(sb, tool);
    write(backupOf(file), left);
    write(file, original);
    const r = await run("install", tool);
    expect(r.code).toBe(1);
    expect(r.stderr).toMatch(/taskville-backup is there.*nothing was written.*move it away/);
    expect(read(backupOf(file))).toBe(left);
    expect(read(file)).toBe(original);
    expect(existsSync(sb.tv)).toBe(false);
    rmSync(backupOf(file));
    await done("install", tool);
    expect(read(backupOf(file))).toBe(original);
    await done("uninstall", tool);
    expect(read(file)).toBe(original);
    expect(existsSync(backupOf(file))).toBe(false);
  });

  // The steps of an install: the scripts, the backup, the settings file.
  describe.each([
    ["the scripts", false],
    ["the backup", true],
  ])("after an install stopped behind %s", (_step, backedUp) => {
    /** The state such an install leaves: the scripts, and perhaps the backup of `before`. */
    async function stopped(before: string | undefined) {
      sb = sandbox();
      const file = userFile(sb, tool);
      if (before !== undefined) write(file, before);
      await done("install", tool);
      await done("uninstall", tool);
      if (backedUp) writeBackup(file, { ...readState(file), backup: backupBytes(file) });
      return file;
    }

    it.each([
      ["no file, then one of the person's", undefined, "{}\n"],
      ["no file, then one with settings", undefined, mine],
      ["a file, then another", `{"old": 1}\n`, mine],
      ["a file, left as it was", mine, mine],
    ])("gives the bytes back: %s", async (_name, before, after) => {
      const file = await stopped(before);
      write(file, after);
      if (backedUp && before !== after) {
        expect((await run("install", tool)).code).toBe(1);
        rmSync(backupOf(file));
      }
      await done("install", tool);
      await done("uninstall", tool);
      expect(read(file)).toBe(after);
      expect(existsSync(backupOf(file))).toBe(false);
    });

    it("leaves no file where there was none", async () => {
      const file = await stopped(undefined);
      await done("install", tool);
      await done("uninstall", tool);
      expect(existsSync(file)).toBe(false);
      expect(existsSync(backupOf(file))).toBe(false);
    });
  });

  it("is of the first install after an install stopped behind the settings file", async () => {
    sb = sandbox();
    const file = userFile(sb, tool);
    write(file, mine);
    await done("install", tool);
    await done("install", tool);
    expect(read(backupOf(file))).toBe(mine);
    await done("uninstall", tool);
    expect(read(file)).toBe(mine);
  });

  it("stays the first one's when an install over our own hooks changes them", async () => {
    sb = sandbox();
    const file = userFile(sb, tool);
    write(file, mine);
    await done("install", tool);
    const again = await tv(sb, [
      "install",
      tool,
      "--scope",
      "user",
      "--yes",
      "--url",
      "http://127.0.0.1:5123",
    ]);
    expect(again.code, again.stderr).toBe(0);
    expect(read(backupOf(file))).toBe(mine);
  });

  describe.each(["install", "uninstall"] as const)("that changes while %s waits", (verb) => {
    it.each([
      ["written", undefined, "theirs\n"],
      ["written anew", mine, "theirs\n"],
      ["taken away", mine, undefined],
    ])("is left as it is when %s, with the settings file", async (_name, before, now) => {
      sb = sandbox();
      const file = userFile(sb, tool);
      const put = (text: string | undefined) =>
        text === undefined ? rmSync(backupOf(file), { force: true }) : write(backupOf(file), text);
      write(file, mine);
      if (verb === "uninstall") await done("install", tool);
      put(before);
      const settings = read(file);
      const r = await tv(sb, [verb, tool, "--scope", "user"], {
        confirm: async () => {
          put(now);
          return true;
        },
      });
      expect(r.code).toBe(1);
      expect(r.stderr).toMatch(/backup .* changed while waiting; nothing was written/);
      expect(existsSync(backupOf(file)) ? read(backupOf(file)) : undefined).toBe(now);
      expect(read(file)).toBe(settings);
      if (verb === "install") expect(existsSync(sb.tv)).toBe(false);
    });
  });

  it.each(["install", "uninstall"] as const)(
    "that a folder takes the place of while %s waits stops it before anything is written",
    async (verb) => {
      sb = sandbox();
      const file = userFile(sb, tool);
      write(file, mine);
      if (verb === "uninstall") {
        await done("install", tool);
        rmSync(backupOf(file));
      }
      const settings = read(file);
      const r = await tv(sb, [verb, tool, "--scope", "user"], {
        confirm: async () => {
          mkdirSync(backupOf(file));
          return true;
        },
      });
      expect(r.code).toBe(1);
      expect(r.stderr).toMatch(/is not a regular file.*move it away/);
      expect(read(file)).toBe(settings);
      if (verb === "install") expect(existsSync(sb.tv)).toBe(false);
    },
  );

  it("that comes as it is written is left as it is", () => {
    sb = sandbox();
    const file = userFile(sb, tool);
    write(file, mine);
    const state = { ...readState(file), backup: backupBytes(file) };
    write(backupOf(file), "theirs\n");
    expect(() => writeBackup(file, state)).toThrow(/changed while waiting.*hooks were not written/);
    expect(read(backupOf(file))).toBe("theirs\n");
  });

  it.each([
    ["came", undefined],
    ["changed", "older\n"],
  ])("that %s as an uninstall ends is not removed", (_name, before) => {
    sb = sandbox();
    const file = userFile(sb, tool);
    write(backupOf(file), "theirs\n");
    const was = before === undefined ? undefined : Buffer.from(before);
    expect(removeBackup(file, was)).toBe(backupOf(file));
    expect(read(backupOf(file))).toBe("theirs\n");
    expect(readdirSync(dirname(file))).toHaveLength(1);
    expect(removeBackup(file, Buffer.from("theirs\n"))).toBeUndefined();
    expect(readdirSync(dirname(file))).toEqual([]);
    expect(removeBackup(file, undefined)).toBeUndefined();
  });

  it("that is no regular file stops the uninstall before the yes", async () => {
    sb = sandbox();
    const file = userFile(sb, tool);
    write(file, mine);
    await done("install", tool);
    rmSync(backupOf(file));
    mkdirSync(backupOf(file));
    const settings = read(file);
    const r = await run("uninstall", tool);
    expect(r.code).toBe(1);
    expect(r.stderr).toMatch(/is not a regular file.*move it away/);
    expect(read(file)).toBe(settings);
  });

  it("that is no regular file stops the install before the yes", async () => {
    sb = sandbox();
    const file = userFile(sb, tool);
    write(file, mine);
    mkdirSync(backupOf(file));
    const r = await run("install", tool);
    expect(r.code).toBe(1);
    expect(r.stderr).toMatch(/is not a regular file.*move it away/);
    expect(r.stdout).not.toContain("+++");
    expect(read(file)).toBe(mine);
  });

  it.skipIf(WINDOWS)("that is a link is not written through", async () => {
    sb = sandbox();
    const file = userFile(sb, tool);
    const elsewhere = join(sb.root, "elsewhere");
    write(elsewhere, "keep\n");
    write(file, mine);
    symlinkSync(elsewhere, backupOf(file));
    const r = await run("install", tool);
    expect(r.code).toBe(1);
    expect(r.stderr).toMatch(/is not a regular file/);
    expect(read(elsewhere)).toBe("keep\n");
    expect(read(file)).toBe(mine);
  });

  it("is gone: uninstall takes its entries out and removes no file", async () => {
    sb = sandbox();
    const file = userFile(sb, tool);
    await done("install", tool);
    rmSync(backupOf(file));
    const r = await done("uninstall", tool);
    expect(r.stdout).not.toMatch(/so it is removed/);
    expect(read(file)).toBe("{}\n");
  });
});

describe("the folder Codex keeps its hooks in (CODEX_HOME)", () => {
  const other = `{"hooks":{"Stop":[{"hooks":[{"type":"command","command":"echo original"}]}]}}`;
  const standard = () => join(sb.home, ".codex", "hooks.json");

  it("is the one CODEX_HOME names", async () => {
    sb = sandbox();
    const named = join(sb.root, "codex-home");
    write(join(named, "hooks.json"), other);
    await done("install", "codex", { CODEX_HOME: named });
    expect(read(join(named, "hooks.json"))).toContain("taskville");
    expect(existsSync(standard())).toBe(false);
    await done("uninstall", "codex", { CODEX_HOME: named });
    expect(read(join(named, "hooks.json"))).toBe(other);
  });

  it("is ~/.codex where CODEX_HOME is empty", async () => {
    sb = sandbox();
    await done("install", "codex", { CODEX_HOME: "" });
    expect(read(standard())).toContain("taskville");
  });

  it("is taken from the folder the command runs in where the name is not a full path", async () => {
    sb = sandbox();
    const named = join(sb.project, "rel");
    mkdirSync(named);
    const r = await done("install", "codex", { CODEX_HOME: "rel" });
    expect(r.stdout).toMatch(/CODEX_HOME is not a full path/);
    expect(read(join(named, "hooks.json"))).toContain("taskville");
    expect(existsSync(standard())).toBe(false);
  });

  it.skipIf(WINDOWS)("is where its links lead, as Codex resolves them", async () => {
    sb = sandbox();
    const real = join(sb.root, "real", "codex");
    mkdirSync(real, { recursive: true });
    symlinkSync(real, join(sb.root, "link"));
    // Codex resolves the link before the `..`, so this is `real`, not the sandbox.
    await done("install", "codex", { CODEX_HOME: `${sb.root}/link/../codex` });
    expect(read(join(real, "hooks.json"))).toContain("taskville");
    expect(existsSync(join(sb.root, "codex"))).toBe(false);
  });

  it.each([
    ["does not exist", () => join(sb.root, "nowhere"), /does not exist.*unset CODEX_HOME/],
    [
      "is not a folder",
      () => {
        write(join(sb.root, "file"), "x");
        return join(sb.root, "file");
      },
      /is not a folder.*unset CODEX_HOME/,
    ],
  ])("is refused where CODEX_HOME %s", async (_name, make, why) => {
    sb = sandbox();
    const named = make();
    for (const verb of ["install", "uninstall"] as const) {
      const r = await run(verb, "codex", { CODEX_HOME: named });
      expect(r.code, verb).toBe(1);
      expect(r.stderr).toContain(named);
      expect(r.stderr).toMatch(why);
    }
    expect(existsSync(standard())).toBe(false);
    expect(existsSync(sb.tv)).toBe(false);
  });

  it("is not asked for a project", async () => {
    sb = sandbox();
    const r = await tv(sb, ["install", "codex", "--scope", "project", "--yes"], {
      env: { HOME: sb.home, CODEX_HOME: join(sb.root, "nowhere") },
    });
    expect(r.code, r.stderr).toBe(0);
    expect(existsSync(join(sb.project, ".codex", "hooks.json"))).toBe(true);
  });
});

describe.each([
  ["claude-code", "CLAUDE_CONFIG_DIR", "settings.json"],
  ["codex", "CODEX_HOME", "hooks.json"],
] as const)("uninstall %s with another %s than install had", (tool, variable, name) => {
  it("says where it looked and why, when the variable was set for install alone", async () => {
    sb = sandbox();
    const named = join(sb.root, "named");
    mkdirSync(named);
    await done("install", tool, { [variable]: named });
    const r = await done("uninstall", tool);
    expect(r.stdout).toContain(`not installed in ${userFile(sb, tool)}`);
    expect(r.stdout).toContain(`${variable} is not set`);
    expect(read(join(named, name))).toContain("taskville");
  });

  it("says where it looked and why, when the variable was not set for install", async () => {
    // Codex follows links to its folder, and a Mac's temporary folder is behind one.
    sb = sandbox(undefined, realTempDir);
    const named = join(sb.root, "named");
    mkdirSync(named);
    await done("install", tool);
    const r = await done("uninstall", tool, { [variable]: named });
    expect(r.stdout).toContain(`not installed in ${join(named, name)}`);
    expect(r.stdout).toContain(`${variable} is set to ${named}`);
    expect(read(userFile(sb, tool))).toContain("taskville");
  });
});

describe("the folder Claude Code keeps its settings in (CLAUDE_CONFIG_DIR)", () => {
  it("is ~/.claude where CLAUDE_CONFIG_DIR is empty", async () => {
    sb = sandbox();
    await done("install", "claude-code", { CLAUDE_CONFIG_DIR: "" });
    expect(read(sb.userSettings)).toContain("taskville");
  });

  it("is taken from the folder the command runs in, by install and doctor alike", async () => {
    sb = sandbox();
    const named = relative(sb.project, join(sb.root, "named"));
    // Without TASKVILLE_HOME, `doctor` would look in the real home of whoever runs this.
    const env = { HOME: sb.home, TASKVILLE_HOME: sb.tv, CLAUDE_CONFIG_DIR: named };
    const r = await done("install", "claude-code", { CLAUDE_CONFIG_DIR: named });
    expect(r.stdout).toMatch(/CLAUDE_CONFIG_DIR is not a full path/);
    const doctor = await tv(sb, ["doctor", "--json"], { env });
    const checks = JSON.parse(doctor.stdout) as { id: string; status: string; message: string }[];
    expect(checks.find((c) => c.id === "hooks")).toMatchObject({ status: "ok" });
  });
});

// A stopped install may leave its own temporary files; nothing else is added beside the settings.
describe("the folder of the settings file", () => {
  it.skipIf(WINDOWS)("holds the file and its backup alone after an install", async () => {
    sb = sandbox();
    write(sb.userSettings, "{}\n");
    chmodSync(sb.userSettings, 0o400);
    await done("install", "claude-code");
    expect(readdirSync(dirname(sb.userSettings)).sort()).toEqual([
      "settings.json",
      "settings.json.taskville-backup",
    ]);
  });
});
