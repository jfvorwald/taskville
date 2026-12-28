import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import type { RunPowerShell } from "@taskville/engine/src/config/private-files.ts";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { powershellQuote } from "../../src/commands/install-settings.ts";
import { cli, freePort, startServe, tempDir } from "../helpers.ts";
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

const ME = "S-1-5-21-1-2-3-1001";
const EVERYONE = "S-1-1-0";
const NODE = realpathSync(process.execPath);

/** A PowerShell that finds everything private, but what `open` says anybody may change. */
function windows(open: (path: string) => boolean = () => false) {
  const made: string[] = [];
  const list = (path: string) => `A;2032127;3;${open(path) ? EVERYONE : ME}`;
  const run: RunPowerShell = (_script, env) => {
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
afterEach(() => sb?.remove());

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
    sb = sandbox();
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
    sb = sandbox();
    expect((await tv(sb, [...claude, "--yes", "--prompt-line"])).code).toBe(0);
    const hooks = hooksOf(sb.projectSettings);
    expect(only(hooks, "UserPromptSubmit").args?.slice(-2)).toEqual([
      "UserPromptSubmit",
      "--prompt-line",
    ]);
    expect(only(hooks, "SessionStart").args?.at(-1)).toBe("SessionStart");
  });

  it("shows the change and writes nothing, not even the Taskville folder", async () => {
    sb = sandbox();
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
    sb = sandbox();
    const check = windows();
    expect((await tv(sb, [...claude, "--yes"], check.run)).code).toBe(0);
    expect(check.made).toEqual([sb.tv]);
  });

  it("says nothing to change the second time", async () => {
    sb = sandbox();
    await tv(sb, [...claude, "--yes"]);
    const again = await tv(sb, [...claude, "--yes"]);
    expect(again.stdout).toContain("Already installed");
  });

  it("installs into the user's folder that USERPROFILE names, never HOME's", async () => {
    sb = sandbox();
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
    sb = sandbox();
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
    sb = sandbox();
    const result = await tv(sb, [...claude, "--yes"], windows(open(sb)).run);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain(EVERYONE);
    expect([existsSync(sb.tv), existsSync(sb.projectSettings)]).toEqual([false, false]);
  });

  it("writes nothing into a Taskville folder that others may open", async () => {
    sb = sandbox();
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
    sb = sandbox();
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
    sb = sandbox();
    const scope = ["--scope", "project", "--yes"];
    await tv(sb, ["install", tool, ...scope]);
    await tv(sb, ["uninstall", tool, ...scope]);
    expect(existsSync(settingsOf(sb, tool))).toBe(false);
  });

  it("removes only Taskville's entries once the file was changed since", async () => {
    sb = sandbox();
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
    sb = sandbox();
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
  const doctor = async (box: Sandbox, check: RunPowerShell = windows().run) => {
    const result = await cli(["doctor", "--json", "--home", box.tv], {
      env: { USERPROFILE: box.home },
      cwd: box.project,
      platform: "win32",
      checkWindows: check,
      doctor: {
        nodeVersion: "26.8.2",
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
    sb = sandbox();
    await tv(sb, [...claude, "--yes"]);
    const checks = await doctor(sb);
    expect([checks.hooks?.status, checks.shim?.status, checks.curl?.status]).toEqual([
      "ok",
      "ok",
      "ok",
    ]);
  });

  it("fails the hooks that are not there", async () => {
    sb = sandbox();
    const checks = await doctor(sb);
    expect([checks.hooks?.status, checks.shim?.status]).toEqual(["fail", "fail"]);
  });

  it("fails the hooks whose Node is gone", async () => {
    sb = sandbox();
    await tv(sb, [...claude, "--yes"]);
    // As JSON writes a path, which on Windows doubles each backslash.
    const inJson = (path: string) => JSON.stringify(path).slice(1, -1);
    const gone = read(sb.projectSettings).replaceAll(inJson(NODE), inJson(join(sb.root, "node")));
    writeFileSync(sb.projectSettings, gone);
    const checks = await doctor(sb);
    expect(checks.hooks?.status).toBe("fail");
    expect(checks.hooks?.message).toContain(join(sb.root, "node"));
  });

  it("says that the hooks send nothing from a folder others may open", async () => {
    sb = sandbox();
    await tv(sb, [...claude, "--yes"]);
    const checks = await doctor(sb, windows((path) => path === sb.tv).run);
    expect(checks.shim?.status).toBe("fail");
    expect(checks.shim?.message).toContain("may be opened by another account");
  });

  it("fails without the hook program", async () => {
    sb = sandbox();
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
    sb = sandbox();
    expect(spawnSync("git", ["init", "-q"], { cwd: sb.project }).status).toBe(0);
    return sb;
  };
  const init = (args: string[], check: RunPowerShell) =>
    cli(["init", ...args, "--home", dir.path, "--url", serve.url], {
      env: { USERPROFILE: sb.home },
      cwd: sb.project,
      platform: "win32",
      checkWindows: check,
    });
  const roots = async () => {
    const listed = await cli(["project", "list", "--json", "--home", dir.path, "--url", serve.url]);
    return (JSON.parse(listed.stdout) as { projects: { roots: string[] }[] }).projects.flatMap(
      (project) => project.roots,
    );
  };
  const unsafe = () => windows((path) => path === NODE).run;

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
