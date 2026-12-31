import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import type { RunPowerShell } from "@taskville/engine/src/config/private-files.ts";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { powershellQuote } from "../../src/commands/install-settings.ts";
import { cli, freePort, realTempDir, startServe, tempDir } from "../helpers.ts";
import {
  BRIDGE_ENV,
  bridgeHook,
  EVENTS,
  guardRealSettings,
  json,
  read,
  type Sandbox,
  sandbox,
} from "./helpers.ts";

// M13.03 (#713): the installer on Windows. The platform is passed in, so these run on Linux with a
// stand-in for the PowerShell that reads the access lists; the real one is tried in the engine's
// tests (test/config/private-files.test.ts).

guardRealSettings();

/** Where the file system refuses, by a part of the path. */
const broken = vi.hoisted(() => ({ mkdir: "", open: "", rename: "" }));
vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();
  const check = (path: unknown, part: string) => {
    if (part !== "" && String(path).includes(part)) {
      throw Object.assign(new Error("EPERM: operation not permitted"), { code: "EPERM" });
    }
  };
  return {
    ...fs,
    mkdirSync: ((path: string, options?: never) => {
      check(path, broken.mkdir);
      return fs.mkdirSync(path, options);
    }) as typeof fs.mkdirSync,
    openSync: ((path: string, flags: string, mode?: number) => {
      check(path, broken.open);
      return fs.openSync(path, flags, mode);
    }) as typeof fs.openSync,
    // As where the right to delete the old file is refused.
    renameSync: ((from: string, to: string) => {
      check(to, broken.rename);
      return fs.renameSync(from, to);
    }) as typeof fs.renameSync,
  };
});

const ME = "S-1-5-21-1-2-3-1001";
const EVERYONE = "S-1-1-0";
const NODE = realpathSync(process.execPath);
/** What a file has from its folder. */
const INHERITED = `A;2032127;16;${ME}`;

interface Stands {
  /** What `open` paths give everybody; everything unless said. */
  mask?: number;
  /** Files with an access list of their own. */
  own?: (path: string) => boolean;
  /** The entries of a file, where they are not all the folder's. */
  entries?: (path: string) => string | undefined;
  /** What kind of drive every drive letter is. */
  drive?: string;
}

/** A PowerShell that finds everything private, but what `open` says anybody may change. */
function windows(open: (path: string) => boolean = () => false, stands: Stands = {}) {
  const { mask = 2032127, own = () => false, drive = "Fixed", entries } = stands;
  const made: string[] = [];
  const list = (path: string) =>
    open(path) ? `A;2032127;3;${ME},A;${mask};3;${EVERYONE}` : `A;2032127;3;${ME}`;
  const run: RunPowerShell = (_script, env) => {
    if (env.TASKVILLE_DRIVE !== undefined) return drive;
    const file = env.TASKVILLE_LIST_FILE;
    if (file !== undefined)
      return `${own(file) ? "True" : "False"}\t${entries?.(file) ?? INHERITED}`;
    const dir = env.TASKVILLE_CHECK_DIR ?? "";
    if (env.TASKVILLE_CHECK_SET === "1") {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      made.push(dir);
    }
    const lines = [`me\t${ME}`, "volume\tFixed\tNTFS"];
    for (const above of (env.TASKVILLE_CHECK_ABOVE ?? "").split("\n")) {
      if (above !== "") lines.push(`above\tplain\t${ME}\t${list(above)}\t${above}`);
    }
    const found = statSync(dir, { throwIfNoEntry: false });
    if (found !== undefined) {
      lines.push(`item\t${found.isDirectory() ? "folder" : "file"}\t${ME}\t${list(dir)}\t`);
    }
    lines.push(`end\t${lines.length - 2}`);
    return `${lines.join("\n")}\n`;
  };
  return { run, made };
}

let sb: Sandbox;
afterEach(() => {
  broken.mkdir = "";
  broken.open = "";
  broken.rename = "";
  sb?.remove();
});

/** The CLI as on Windows, where `USERPROFILE` names the user's folder and `HOME` is often unset. */
function tv(box: Sandbox, argv: string[], check: RunPowerShell = windows().run) {
  return cli(argv, {
    env: { USERPROFILE: box.home, TASKVILLE_HOME: box.tv },
    cwd: box.project,
    platform: "win32",
    checkWindows: check,
  });
}

type Handler = {
  type: string;
  command: string;
  args?: string[];
  async?: boolean;
  timeout?: number;
};
type Hooks = Record<string, { matcher?: string; hooks: Handler[] }[]>;
const hooksOf = (path: string) => json(path).hooks as Hooks;
const only = (hooks: Hooks, event: string): Handler => {
  expect(hooks[event]).toHaveLength(1);
  return hooks[event]?.[0]?.hooks[0] as Handler;
};
const script = (box: Sandbox) => join(box.tv, "hooks", "taskville-hook.mjs");
const URL_DEFAULT = "http://127.0.0.1:4807";

const claude = ["install", "claude-code", "--scope", "project"];
const codex = ["install", "codex", "--scope", "project"];
const settingsOf = (box: Sandbox, tool: "claude-code" | "codex") =>
  tool === "codex" ? join(box.project, ".codex", "hooks.json") : box.projectSettings;

function write(path: string, text: string) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

describe("install claude-code on Windows", () => {
  it("writes one hook per event that runs Node with no shell", async () => {
    sb = sandbox(undefined, realTempDir);
    const result = await tv(sb, [...claude, "--yes"]);
    expect(result.code, result.stderr).toBe(0);

    const hooks = hooksOf(sb.projectSettings);
    for (const event of EVENTS) {
      const context = event === "SessionStart" || event === "UserPromptSubmit";
      const args = [
        script(sb),
        "claude-code",
        context ? "context" : "tool",
        sb.tv,
        URL_DEFAULT,
        ME,
      ];
      expect(only(hooks, event)).toEqual({
        type: "command",
        command: NODE,
        args: context ? [...args, event] : args,
        async: true,
      });
    }
    expect(hooks.PermissionRequest).toEqual([{ hooks: [bridgeHook()] }]);
    expect(readdirSync(join(sb.tv, "hooks")).sort()).toEqual([
      "context-filter.mjs",
      "taskville-hook.mjs",
    ]);
    const source = new URL("../../hooks/taskville-hook.mjs", import.meta.url);
    expect(read(script(sb))).toBe(readFileSync(source, "utf8"));
  });

  it("asks for the prompt line only where --prompt-line was given", async () => {
    sb = sandbox(undefined, realTempDir);
    expect((await tv(sb, [...claude, "--yes", "--prompt-line"])).code).toBe(0);
    const hooks = hooksOf(sb.projectSettings);
    expect(only(hooks, "UserPromptSubmit").args?.slice(-2)).toEqual([
      "UserPromptSubmit",
      "--prompt-line",
    ]);
    expect(only(hooks, "SessionStart").args?.at(-1)).toBe("SessionStart");
  });

  it("shows the change and writes nothing, not even the Taskville folder", async () => {
    sb = sandbox(undefined, realTempDir);
    const check = windows();
    const result = await tv(sb, [...claude, "--dry-run"], check.run);
    expect(result.code, result.stderr).toBe(0);
    expect(result.stdout).toContain("taskville-hook.mjs");
    expect(result.stdout).toContain(`+      {`);
    expect(result.stdout).toContain("2.1.139");
    expect(result.stdout).toContain("Dry run: nothing was written.");
    expect([existsSync(sb.tv), existsSync(sb.projectSettings), check.made]).toEqual([
      false,
      false,
      [],
    ]);
  });

  it("makes the Taskville folder with its access list before anything goes into it", async () => {
    sb = sandbox(undefined, realTempDir);
    const check = windows();
    expect((await tv(sb, [...claude, "--yes"], check.run)).code).toBe(0);
    expect(check.made).toEqual([sb.tv]);
  });

  it("says nothing to change the second time", async () => {
    sb = sandbox(undefined, realTempDir);
    const once = await tv(sb, [...claude, "--yes"]);
    const again = await tv(sb, [...claude, "--yes"]);
    expect(again.stdout).toContain("Already installed");
    // How to start Claude Code with the token is said again: every launch needs it (M13.20).
    const hint = once.stdout.split("\n").find((line) => line.includes("in PowerShell: $env:"));
    expect(hint).toBeDefined();
    expect(again.stdout.split("\n")).toContain(hint);
  });

  it("installs into the user's folder that USERPROFILE names, never HOME's", async () => {
    sb = sandbox(undefined, realTempDir);
    const other = tempDir();
    const result = await cli(["install", "claude-code", "--scope", "user", "--yes"], {
      env: { USERPROFILE: sb.home, HOME: other.path, TASKVILLE_HOME: sb.tv },
      cwd: sb.project,
      platform: "win32",
      checkWindows: windows().run,
    });
    expect(result.code, result.stderr).toBe(0);
    expect([existsSync(sb.userSettings), readdirSync(other.path)]).toEqual([true, []]);
    other.remove();
  });

  it("refuses --otel, whose helper is a shell script", async () => {
    sb = sandbox(undefined, realTempDir);
    const result = await tv(sb, [...claude, "--yes", "--otel"]);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("--otel is not available on Windows yet");
    expect([existsSync(sb.tv), existsSync(sb.projectSettings)]).toEqual([false, false]);
  });

  it.each<[string, (box: Sandbox) => (path: string) => boolean]>([
    ["the folder that will hold the Taskville folder", (box) => (path) => path === box.home],
    ["the Node program", () => (path) => path === NODE],
    ["the folder of the Node program", () => (path) => path === dirname(NODE)],
  ])("writes nothing when another account may change %s", async (_name, open) => {
    sb = sandbox(undefined, realTempDir);
    const result = await tv(sb, [...claude, "--yes"], windows(open(sb)).run);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain(EVERYONE);
    expect([existsSync(sb.tv), existsSync(sb.projectSettings)]).toEqual([false, false]);
  });

  it("refuses a Node whose folder can be made anew beside it", async () => {
    sb = sandbox(undefined, realTempDir);
    // Adding folders, and nothing else, to the folder that holds the Node program's folder.
    const check = windows((path) => path === dirname(dirname(NODE)), { mask: 0x4 });
    const result = await tv(sb, [...claude, "--yes"], check.run);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain(`${dirname(dirname(NODE))} lets another account`);
    expect(existsSync(sb.projectSettings)).toBe(false);
  });

  const ownWords = (box: Sandbox, more: string[] = []) => [
    script(box),
    "claude-code",
    "tool",
    box.tv,
    URL_DEFAULT,
    ME,
    ...more,
  ];
  it.each<[string, (box: Sandbox) => { command: string; args: string[] }]>([
    ["a wrapper of the user's own", (box) => ({ command: "/opt/wrap", args: ownWords(box) })],
    ["one argument more", (box) => ({ command: NODE, args: ownWords(box, ["--mine"]) })],
    [
      "a program elsewhere than under its home",
      (box) => ({
        command: NODE,
        args: [join(box.root, "hooks", "taskville-hook.mjs"), ...ownWords(box).slice(1)],
      }),
    ],
    [
      "a URL the installer does not write",
      (box) => ({
        command: NODE,
        args: ownWords(box).map((w) => (w === URL_DEFAULT ? "http://example.com" : w)),
      }),
    ],
    // Written by hand: the installer writes the home and the program in full.
    [
      "a relative program and home",
      () => ({
        command: NODE,
        args: ["./hooks/taskville-hook.mjs", "claude-code", "tool", ".", URL_DEFAULT, ME],
      }),
    ],
    [
      "a home written another way than the installer does",
      (box) => ({
        command: NODE,
        args: ownWords(box).map((w) => (w === box.tv ? `${box.tv}/.` : w)),
      }),
    ],
    [
      "a home with a slash behind it",
      (box) => ({ command: NODE, args: ownWords(box).map((w) => (w === box.tv ? `${w}/` : w)) }),
    ],
  ])("leaves a hook with %s alone", async (_name, mine) => {
    sb = sandbox(undefined, realTempDir);
    const handler = { type: "command", ...mine(sb) };
    write(sb.projectSettings, JSON.stringify({ hooks: { Stop: [{ hooks: [handler] }] } }));

    expect((await tv(sb, [...claude, "--yes"])).code).toBe(0);
    expect(hooksOf(sb.projectSettings).Stop?.[0]?.hooks).toEqual([handler]);
    await tv(sb, ["uninstall", "claude-code", "--scope", "project", "--yes"]);
    expect(hooksOf(sb.projectSettings).Stop?.[0]?.hooks).toEqual([handler]);
  });

  it("takes a hook that another Node runs for its own", async () => {
    sb = sandbox(undefined, realTempDir);
    const handler = { type: "command", command: "/opt/node-24/bin/node", args: ownWords(sb) };
    write(sb.projectSettings, JSON.stringify({ hooks: { Stop: [{ hooks: [handler] }] } }));
    expect((await tv(sb, [...claude, "--yes"])).code).toBe(0);
    expect(only(hooksOf(sb.projectSettings), "Stop").command).toBe(NODE);
  });

  it.each(["claude-code", "codex"] as const)(
    "leaves a %s settings file with its own access list, and writes no copy of it",
    async (tool) => {
      sb = sandbox(undefined, realTempDir);
      const path = settingsOf(sb, tool);
      write(path, "{}\n");
      const check = windows(() => false, { own: (file) => file === path });
      const result = await tv(sb, ["install", tool, "--scope", "project", "--yes"], check.run);
      expect(result.code).toBe(1);
      expect(result.stderr).toContain("a rewritten file would not have");
      expect([read(path), readdirSync(dirname(path))]).toEqual(["{}\n", [basename(path)]]);
      expect(existsSync(sb.tv)).toBe(false);
    },
  );

  it.each(["claude-code", "codex"] as const)(
    "does not rewrite such a %s file to uninstall either",
    async (tool) => {
      sb = sandbox(undefined, realTempDir);
      const path = settingsOf(sb, tool);
      write(path, '{ "model": "opus" }\n');
      const scope = ["--scope", "project", "--yes"];
      expect((await tv(sb, ["install", tool, ...scope])).code).toBe(0);
      const installed = read(path);
      const check = windows(() => false, { own: (file) => file === path });
      const result = await tv(sb, ["uninstall", tool, ...scope], check.run);
      expect(result.code).toBe(1);
      expect(result.stderr).toContain("a rewritten file would not have");
      expect(read(path)).toBe(installed);
    },
  );

  it.each(["claude-code", "codex"] as const)(
    "leaves a %s settings file with a deny of its own, and writes no copy of it",
    async (tool) => {
      sb = sandbox(undefined, realTempDir);
      const path = settingsOf(sb, tool);
      write(path, "{}\n");
      const entries = (file: string) =>
        file === path ? `D;2032127;0;${EVERYONE},${INHERITED}` : undefined;
      const check = windows(() => false, { entries });
      const result = await tv(sb, ["install", tool, "--scope", "project", "--yes"], check.run);
      expect(result.code).toBe(1);
      expect(result.stderr).toContain("a rewritten file would not have");
      expect([read(path), readdirSync(dirname(path))]).toEqual(["{}\n", [basename(path)]]);
      expect(existsSync(sb.tv)).toBe(false);
    },
  );

  const EXTRA = `A;1179785;16;${EVERYONE}`;
  const DENY = `D;2;16;${EVERYONE}`;
  // The old file's list, and the list its folder gives a new file.
  it.each<[string, string, string]>([
    ["that lets fewer in than a new file would", INHERITED, `${INHERITED},${EXTRA}`],
    ["that lets more in than a new file would", `${INHERITED},${EXTRA}`, INHERITED],
    ["with an allow of its own", `A;1179785;0;S-1-5-32-545,${INHERITED}`, INHERITED],
    ["with its entries in another order", `${DENY},${INHERITED}`, `${INHERITED},${DENY}`],
    ["with other rights", INHERITED, `A;1179785;16;${ME}`],
    ["with a condition, which is not read", `X;1;16;${ME}`, `X;1;16;${ME}`],
  ])("leaves a settings file %s, and writes no copy of it", async (_what, old, next) => {
    sb = sandbox(undefined, realTempDir);
    write(sb.projectSettings, "{}\n");
    const entries = (file: string) => (file === sb.projectSettings ? old : next);
    const result = await tv(sb, [...claude, "--yes"], windows(() => false, { entries }).run);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain(`icacls ${powershellQuote(sb.projectSettings)} /reset`);
    expect(result.stderr).toContain("nothing was written");
    const folder = readdirSync(dirname(sb.projectSettings));
    expect([read(sb.projectSettings), folder]).toEqual(["{}\n", ["settings.local.json"]]);
  });

  it("rewrites a file whose list a new one has entry for entry", async () => {
    sb = sandbox(undefined, realTempDir);
    write(sb.projectSettings, "{}\n");
    const entries = () => `${DENY},${INHERITED},${EXTRA}`;
    const result = await tv(sb, [...claude, "--yes"], windows(() => false, { entries }).run);
    expect(result.code, result.stderr).toBe(0);
  });

  const LONG_AGO = new Date("2026-01-01T00:00:00Z");
  /** A folder in which nothing was made or removed keeps the time set on it. */
  const age = (folder: string) => utimesSync(folder, LONG_AGO, LONG_AGO);
  const untouched = (folder: string) => statSync(folder).mtimeMs === LONG_AGO.getTime();

  it.each(["claude-code", "codex"] as const)(
    "makes no file and removes none before the yes, installing for %s",
    async (tool) => {
      sb = sandbox(undefined, realTempDir);
      const path = settingsOf(sb, tool);
      const args = ["install", tool, "--scope", "project"];
      const no = async () => false;
      const attempt = async (more: string[], confirm?: () => Promise<boolean>) => {
        const io = { env: { USERPROFILE: sb.home, TASKVILLE_HOME: sb.tv }, cwd: sb.project };
        const windowsIo = { platform: "win32", checkWindows: windows().run };
        await cli([...args, ...more], { ...io, ...windowsIo, ...(confirm ? { confirm } : {}) });
      };

      age(sb.project);
      await attempt(["--dry-run"]);
      await attempt([], no);
      expect(untouched(sb.project)).toBe(true);

      write(path, "{}\n");
      age(dirname(path));
      await attempt(["--dry-run"]);
      await attempt([], no);
      expect(untouched(dirname(path))).toBe(true);
    },
  );

  it("says of a file that is not UTF-8 what writes such files on Windows", async () => {
    sb = sandbox(undefined, realTempDir);
    write(sb.projectSettings, "");
    writeFileSync(sb.projectSettings, Buffer.from('{ "model": "caf\u00e9" }\n', "latin1"));
    const result = await tv(sb, [...claude, "--yes"]);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("is not UTF-8 text");
    expect(result.stderr).toContain("PowerShell 5.1");
  });

  it("writes nothing into a Taskville folder that others may open", async () => {
    sb = sandbox(undefined, realTempDir);
    mkdirSync(sb.tv, { recursive: true, mode: 0o700 });
    const result = await tv(sb, [...claude, "--yes"], windows((path) => path === sb.tv).run);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("may be opened by another account");
    expect([readdirSync(sb.tv), existsSync(sb.projectSettings)]).toEqual([[], false]);
  });
});

describe("uninstall on Windows gives the old file back byte for byte", () => {
  const before =
    '{\r\n  "model": "opus",\r\n  "hooks": {\r\n    "Stop": [{ "hooks": [{ "type": "command", "command": "echo Grüße ✓" }] }]\r\n  }\r\n}\r\n';

  it.each(["claude-code", "codex"] as const)("%s, with CRLF line ends kept", async (tool) => {
    sb = sandbox(undefined, realTempDir);
    const path = settingsOf(sb, tool);
    write(path, before);
    const scope = ["--scope", "project", "--yes"];
    expect((await tv(sb, ["install", tool, ...scope])).code).toBe(0);
    expect(read(path).replaceAll("\r\n", "")).not.toContain("\n");
    expect(read(path)).toContain("echo Grüße ✓");

    const removed = await tv(sb, ["uninstall", tool, ...scope]);
    expect(removed.stdout).toContain("byte for byte");
    expect(read(path)).toBe(before);
  });

  it.each(["claude-code", "codex"] as const)("%s, when install made the file", async (tool) => {
    sb = sandbox(undefined, realTempDir);
    const scope = ["--scope", "project", "--yes"];
    await tv(sb, ["install", tool, ...scope]);
    await tv(sb, ["uninstall", tool, ...scope]);
    expect(existsSync(settingsOf(sb, tool))).toBe(false);
  });

  it("removes only Taskville's entries once the file was changed since", async () => {
    sb = sandbox(undefined, realTempDir);
    await tv(sb, [...claude, "--yes"]);
    const changed = json(sb.projectSettings);
    changed.model = "sonnet";
    writeFileSync(sb.projectSettings, JSON.stringify(changed));
    await tv(sb, ["uninstall", "claude-code", "--scope", "project", "--yes"]);
    expect(json(sb.projectSettings)).toEqual({ model: "sonnet" });
  });
});

describe("install codex on Windows", () => {
  const command = (box: Sandbox, words: string[]) =>
    `& ${[NODE, script(box), "codex", ...words].map(powershellQuote).join(" ")}`;

  it("writes commands for the PowerShell that Codex runs hooks with", async () => {
    sb = sandbox(undefined, realTempDir);
    const result = await tv(sb, [...codex, "--yes"]);
    expect(result.code, result.stderr).toBe(0);
    const hooks = hooksOf(settingsOf(sb, "codex"));
    const words = [sb.tv, URL_DEFAULT, ME];
    expect(only(hooks, "PreToolUse")).toEqual({
      type: "command",
      command: command(sb, ["tool", ...words]),
      async: true,
    });
    expect(only(hooks, "UserPromptSubmit").command).toBe(
      command(sb, ["context", ...words, "UserPromptSubmit"]),
    );
    expect(only(hooks, "SessionEnd")).toEqual({
      type: "command",
      command: command(sb, ["tool", ...words]),
      timeout: 3,
    });
    expect(only(hooks, "PermissionRequest")).toEqual({
      type: "command",
      command: command(sb, ["permission", ...words]),
      timeout: 10,
    });
    expect((await tv(sb, [...codex, "--yes"])).stdout).toContain("Already installed");
  });

  it("leaves a command that runs a wrapper of the user's own", async () => {
    sb = sandbox(undefined, realTempDir);
    const words = ["/opt/wrap", script(sb), "codex", "tool", sb.tv, URL_DEFAULT, ME];
    const mine = { type: "command", command: `& ${words.map(powershellQuote).join(" ")}` };
    const path = settingsOf(sb, "codex");
    write(path, JSON.stringify({ hooks: { Stop: [{ hooks: [mine] }] } }));
    expect((await tv(sb, [...codex, "--yes"])).code).toBe(0);
    await tv(sb, ["uninstall", "codex", "--scope", "project", "--yes"]);
    expect(hooksOf(path).Stop?.[0]?.hooks).toEqual([mine]);
  });

  it("leaves a command with a relative program and home", async () => {
    sb = sandbox(undefined, realTempDir);
    const words = [NODE, "./hooks/taskville-hook.mjs", "codex", "tool", ".", URL_DEFAULT, ME];
    const mine = { type: "command", command: `& ${words.map(powershellQuote).join(" ")}` };
    const path = settingsOf(sb, "codex");
    write(path, JSON.stringify({ hooks: { Stop: [{ hooks: [mine] }] } }));
    expect((await tv(sb, [...codex, "--yes"])).code).toBe(0);
    await tv(sb, ["uninstall", "codex", "--scope", "project", "--yes"]);
    expect(hooksOf(path).Stop?.[0]?.hooks).toEqual([mine]);
  });

  it("quotes every mark that PowerShell takes for a single quote", () => {
    expect(powershellQuote("a'b\u2018c\u2019d\u201Ae\u201Bf &%$` g")).toBe(
      "'a''b\u2018\u2018c\u2019\u2019d\u201A\u201Ae\u201B\u201Bf &%$` g'",
    );
  });

  it("finds its hooks again in a folder with such marks in its name", async () => {
    sb = sandbox("taskville it's & 100% Grüße’ ");
    await tv(sb, [...codex, "--yes"]);
    expect((await tv(sb, [...codex, "--yes"])).stdout).toContain("Already installed");
    await tv(sb, ["uninstall", "codex", "--scope", "project", "--yes"]);
    expect(existsSync(settingsOf(sb, "codex"))).toBe(false);
  });
});

describe("doctor on Windows", () => {
  const doctor = async (box: Sandbox, check: RunPowerShell = windows().run, url?: string) => {
    const args = ["doctor", "--json", "--home", box.tv, ...(url ? ["--url", url] : [])];
    const result = await cli(args, {
      env: { USERPROFILE: box.home },
      cwd: box.project,
      platform: "win32",
      checkWindows: check,
      doctor: {
        nodeVersion: "26.15.1",
        webClientBuilt: () => true,
        engineHealthy: async () => true,
        onPath: () => false,
        listProjects: async () => [{ id: "p", name: "p", roots: [box.project] }],
      },
    });
    const checks = JSON.parse(result.stdout) as { id: string; status: string; message: string }[];
    return Object.fromEntries(checks.map((c) => [c.id, c]));
  };

  it("finds the hooks and the hook program, and does not ask for curl", async () => {
    sb = sandbox(undefined, realTempDir);
    await tv(sb, [...claude, "--yes"]);
    const checks = await doctor(sb);
    expect([checks.hooks?.status, checks.shim?.status, checks.curl?.status]).toEqual([
      "ok",
      "ok",
      "ok",
    ]);
  });

  it("fails the hooks that are not there", async () => {
    sb = sandbox(undefined, realTempDir);
    const checks = await doctor(sb);
    expect([checks.hooks?.status, checks.shim?.status]).toEqual(["fail", "fail"]);
  });

  it("fails the hooks whose Node is gone", async () => {
    sb = sandbox(undefined, realTempDir);
    await tv(sb, [...claude, "--yes"]);
    // As JSON writes a path, which on Windows doubles each backslash.
    const inJson = (path: string) => JSON.stringify(path).slice(1, -1);
    const gone = read(sb.projectSettings).replaceAll(inJson(NODE), inJson(join(sb.root, "node")));
    writeFileSync(sb.projectSettings, gone);
    const checks = await doctor(sb);
    expect(checks.hooks?.status).toBe("fail");
    expect(checks.hooks?.message).toContain(join(sb.root, "node"));
  });

  /** Project settings whose hooks run `program`, as a repository could bring them. */
  const project = (box: Sandbox, program: string) => {
    const args = [script(box), "claude-code", "tool", box.tv, URL_DEFAULT, ME];
    const hooks = { Stop: [{ hooks: [{ type: "command", command: program, args }] }] };
    write(box.projectSettings, JSON.stringify({ hooks }));
  };

  it.each([
    ["a share", "\\\\server\\share\\node.exe"],
    ["a device path", "\\\\?\\C:\\node.exe"],
  ])("fails a program on %s without looking it up", async (_what, program) => {
    sb = sandbox(undefined, realTempDir);
    project(sb, program);
    const checks = await doctor(sb);
    expect(checks.hooks?.status).toBe("fail");
    expect(checks.hooks?.message).toContain("not looked up");
  });

  it("fails a program that a link leads to on a share", async () => {
    sb = sandbox(undefined, realTempDir);
    const link = join(sb.project, "bin");
    // Said to be a folder, so that Windows makes the link without asking the share.
    symlinkSync("//server/share", link, "dir");
    project(sb, join(link, "node"));
    expect((await doctor(sb)).hooks?.message).toContain("not looked up");
  });

  it("fails a program on a mapped drive", async () => {
    sb = sandbox(undefined, realTempDir);
    project(sb, "Z:\\node.exe");
    const checks = await doctor(sb, windows(() => false, { drive: "Network" }).run);
    expect(checks.hooks?.message).toContain("not looked up");
  });

  it("names each program that is gone, with the settings that run it", async () => {
    sb = sandbox(undefined, realTempDir);
    await tv(sb, ["install", "claude-code", "--scope", "user", "--yes"]);
    await tv(sb, [...claude, "--yes"]);
    // The user's hooks are fine: the project's still have to be looked at.
    project(sb, join(sb.root, "gone", "node"));
    const one = (await doctor(sb)).hooks;
    expect(one?.status).toBe("fail");
    expect(one?.message).toContain(`project settings run ${join(sb.root, "gone", "node")}`);
    expect(one?.message).not.toContain("user settings run");

    const inJson = (path: string) => JSON.stringify(path).slice(1, -1);
    const user = read(sb.userSettings).replaceAll(inJson(NODE), inJson(join(sb.root, "node")));
    writeFileSync(sb.userSettings, user);
    const both = (await doctor(sb)).hooks?.message;
    expect(both).toContain(`user settings run ${join(sb.root, "node")}`);
    expect(both).toContain(`project settings run ${join(sb.root, "gone", "node")}`);
  });

  it("says that the hooks send nothing from a folder others may open", async () => {
    sb = sandbox(undefined, realTempDir);
    await tv(sb, [...claude, "--yes"]);
    const checks = await doctor(sb, windows((path) => path === sb.tv).run);
    expect(checks.shim?.status).toBe("fail");
    expect(checks.shim?.message).toContain("may be opened by another account");
  });

  it.each(["http://localhost:4807", "http://127.0.0.1:4807/", "http://localhost:4807/"])(
    "takes %s for the engine that the hooks name",
    async (url) => {
      sb = sandbox(undefined, realTempDir);
      await tv(sb, [...claude, "--yes"]);
      expect((await doctor(sb, windows().run, url)).hooks?.status).toBe("ok");
    },
  );

  it("takes another port for another engine", async () => {
    sb = sandbox(undefined, realTempDir);
    await tv(sb, [...claude, "--yes"]);
    expect((await doctor(sb, windows().run, "http://localhost:4808")).hooks?.status).toBe("fail");
  });

  it("fails a folder where the program should be", async () => {
    sb = sandbox(undefined, realTempDir);
    const program = join(sb.root, "node.exe");
    mkdirSync(program);
    project(sb, program);
    const { hooks } = await doctor(sb);
    expect(hooks?.status).toBe("fail");
    expect(hooks?.message).toContain(`${program}, which is not a file`);
  });

  it("fails a folder where the hook program should be", async () => {
    sb = sandbox(undefined, realTempDir);
    await tv(sb, [...claude, "--yes"]);
    rmSync(script(sb));
    mkdirSync(script(sb));
    const { hooks } = await doctor(sb);
    expect(hooks?.status).toBe("fail");
    expect(hooks?.message).toContain(`${script(sb)}, which is not a file`);
  });

  it.each([
    ["is gone", (filter: string) => rmSync(filter), "which is not there"],
    [
      "is a folder",
      (filter: string) => {
        rmSync(filter);
        mkdirSync(filter);
      },
      "which is not a file",
    ],
    [
      "is a link to a share",
      (filter: string) => {
        rmSync(filter);
        // Said to be a file, so that Windows makes the link without asking the share.
        symlinkSync("//server/share/context-filter.mjs", filter, "file");
      },
      "which is not on a local drive, so it was not looked up",
    ],
  ])("fails the hooks whose context filter %s", async (_what, spoil, why) => {
    sb = sandbox(undefined, realTempDir);
    await tv(sb, [...claude, "--yes"]);
    const filter = join(sb.tv, "hooks", "context-filter.mjs");
    spoil(filter);
    const { hooks } = await doctor(sb);
    expect(hooks?.status).toBe("fail");
    expect(hooks?.message).toContain(`${filter}, ${why}`);
  });

  it("fails without the hook program", async () => {
    sb = sandbox(undefined, realTempDir);
    await tv(sb, [...claude, "--yes"]);
    rmSync(script(sb));
    expect((await doctor(sb)).shim?.status).toBe("fail");
  });
});

describe("init on Windows", () => {
  const dir = tempDir("taskville-init-windows-");
  let serve: Awaited<ReturnType<typeof startServe>>;

  beforeAll(async () => {
    serve = await startServe(dir.path, await freePort(), () => new Date("2026-12-28T09:00:00Z"));
  });
  afterAll(async () => {
    await serve.stop();
    dir.remove();
  });

  const repository = () => {
    sb = sandbox(undefined, realTempDir);
    expect(spawnSync("git", ["init", "-q"], { cwd: sb.project }).status).toBe(0);
    return sb;
  };
  const init = (args: string[], check: RunPowerShell, confirm?: () => Promise<boolean>) =>
    cli(["init", ...args, "--home", dir.path, "--url", serve.url], {
      env: { USERPROFILE: sb.home },
      cwd: sb.project,
      platform: "win32",
      checkWindows: check,
      ...(confirm ? { confirm } : {}),
    });
  const roots = async () => {
    const listed = await cli(["project", "list", "--json", "--home", dir.path, "--url", serve.url]);
    return (JSON.parse(listed.stdout) as { projects: { roots: string[] }[] }).projects.flatMap(
      (project) => project.roots,
    );
  };
  const unsafe = () => windows((path) => path === NODE).run;

  it.each([
    ["the folder for the settings cannot be made", { mkdir: ".claude", open: "" }],
    ["no file can be made in it", { mkdir: "", open: join(".claude", ".taskville-probe-") }],
  ])("adds no project and leaves nothing where %s", async (_why, refused) => {
    repository();
    Object.assign(broken, refused);
    const result = await init(["--yes"], windows().run);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("nothing was written");
    expect(result.stderr).toContain("run: taskville init --no-hooks");
    expect(await roots()).not.toContain(realpathSync(sb.project));
    expect(existsSync(join(sb.project, ".claude"))).toBe(false);
  });

  it("names no way without hooks where the engine does not add the project", async () => {
    repository();
    const own = tempDir("taskville-init-gone-");
    const engine = await startServe(own.path, await freePort(), () => new Date());
    const result = await cli(["init", "--home", own.path, "--url", engine.url], {
      env: { USERPROFILE: sb.home },
      cwd: sb.project,
      platform: "win32",
      checkWindows: windows().run,
      confirm: async () => {
        await engine.stop();
        return true;
      },
    });
    own.remove();
    expect(result.code).not.toBe(0);
    expect(result.stderr).not.toContain("--no-hooks");
  });

  it.each([
    ["yes", true],
    ["no", false],
  ])("adds the project after the answer %s to the hooks", async (_answer, answer) => {
    repository();
    const asked: boolean[] = [];
    const result = await init([], windows().run, async () => {
      asked.push((await roots()).includes(realpathSync(sb.project)));
      return answer;
    });
    expect(result.code, result.stderr).toBe(0);
    expect(asked).toEqual([false]);
    expect(await roots()).toContain(realpathSync(sb.project));
    expect(existsSync(sb.projectSettings)).toBe(answer);
  });

  it.each([[["--yes"]], [["--ask-first", "--yes"]]])(
    "says first that the hooks cannot work, and adds no project (%s)",
    async (args) => {
      repository();
      const result = await init(args, unsafe());
      expect(result.code).toBe(1);
      expect(result.stderr).toContain("nothing was added");
      expect(result.stderr).toContain("--no-hooks");
      expect(result.stdout).not.toContain("Added project");
      expect(await roots()).not.toContain(realpathSync(sb.project));
    },
  );

  it.skipIf(process.getuid?.() === 0).each<[string, (box: Sandbox) => RunPowerShell]>([
    [
      "cannot be written",
      (box) => {
        write(box.projectSettings, "{}\n");
        chmodSync(box.projectSettings, 0o400);
        return windows().run;
      },
    ],
    [
      "a rewritten file would not have",
      (box) => {
        write(box.projectSettings, "{}\n");
        return windows(() => false, { own: () => true }).run;
      },
    ],
  ])("adds no project where the settings file %s", async (why, set) => {
    const check = set(repository());
    const result = await init(["--yes"], check);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("nothing was added");
    expect(result.stderr).toContain(why);
    expect(await roots()).not.toContain(realpathSync(sb.project));
  });

  it.each([[["--yes"]], [["--ask-first", "--yes"]]])(
    "says what is done where the settings file cannot be replaced at the end (%s)",
    async (args) => {
      repository();
      write(sb.projectSettings, "{}\n");
      broken.rename = "settings.local.json";
      const result = await init(args, windows().run);
      expect(result.code).toBe(1);
      expect(result.stderr).toContain("was added as a project, but its hooks were not installed");
      expect(result.stderr).toContain(
        `taskville install claude-code --scope project --project-dir ${powershellQuote(realpathSync(sb.project))}`,
      );
      expect(await roots()).toContain(realpathSync(sb.project));
      expect(read(sb.projectSettings)).toBe("{}\n");
    },
  );

  it("adds the project without hooks where only they cannot work", async () => {
    repository();
    const result = await init(["--no-hooks"], unsafe());
    expect(result.code, result.stderr).toBe(0);
    expect(await roots()).toContain(realpathSync(sb.project));
  });

  it("adds the project and the hooks where they can", async () => {
    repository();
    const result = await init(["--yes"], windows().run);
    expect(result.code, result.stderr).toBe(0);
    expect(await roots()).toContain(realpathSync(sb.project));
    expect(json(sb.projectSettings).hooks).toBeDefined();
    expect(result.stdout).toContain(BRIDGE_ENV);
  });
});

// The stand-in above answers as this script was written to; here it runs, in Windows PowerShell.
describe.runIf(process.platform === "win32")("install on a real Windows", () => {
  const icacls = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "icacls.exe");
  const real = (argv: string[]) =>
    cli(argv, {
      env: { USERPROFILE: sb.home, TASKVILLE_HOME: sb.tv },
      cwd: sb.project,
      platform: "win32",
    });

  it("installs nothing from a home that other accounts may change", async () => {
    sb = sandbox(undefined, realTempDir);
    mkdirSync(sb.tv);
    execFileSync(icacls, [sb.tv, "/grant", `*${EVERYONE}:(OI)(CI)(M)`]);
    const refused = await real([...claude, "--yes"]);
    expect(refused.code, refused.stderr).toBe(1);
    expect(refused.stderr).toContain("Taskville does not start");
    expect(existsSync(sb.projectSettings)).toBe(false);
    expect(readdirSync(sb.tv)).toEqual([]);
  });

  it("rewrites a file that has its folder's list, and leaves one with an entry of its own", async () => {
    sb = sandbox(undefined, realTempDir);
    write(sb.projectSettings, "{}\n");
    const first = await real([...claude, "--yes"]);
    expect(first.code, first.stderr).toBe(0);
    const installed = read(sb.projectSettings);
    const remove = ["uninstall", "claude-code", "--scope", "project", "--yes"];

    execFileSync(icacls, [sb.projectSettings, "/grant", `*${EVERYONE}:(R)`]);
    const refused = await real(remove);
    expect(refused.code, refused.stderr).toBe(1);
    expect(refused.stderr).toContain("a rewritten file would not have");
    expect(refused.stderr).toContain("/reset");
    expect(read(sb.projectSettings)).toBe(installed);

    execFileSync(icacls, [sb.projectSettings, "/reset"]);
    const removed = await real(remove);
    expect(removed.code, removed.stderr).toBe(0);
    expect(read(sb.projectSettings)).toBe("{}\n");
  });
});
