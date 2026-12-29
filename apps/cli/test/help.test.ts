// M11.57 (#788): `--help` and `-h` after any command or subcommand print that command's usage and
// do nothing else.

import { existsSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { cli, tempDir } from "./helpers.ts";

const dir = tempDir("tv-help-");
afterAll(() => dir.remove());
/** Never made by a command that only prints its usage. */
const home = join(dir.path, "home");

/** Runs with everything that a command might ask or start failing the test. */
async function run(argv: string[]) {
  const touched: string[] = [];
  const no = (what: string) => async (): Promise<never> => {
    touched.push(what);
    throw new Error(what);
  };
  const result = await cli(argv, {
    cwd: dir.path,
    env: { TASKVILLE_HOME: home, HOME: join(dir.path, "user") },
    stdoutIsTTY: true,
    confirm: no("asked"),
    openUrl: no("opened a browser"),
    buildWeb: no("built"),
  });
  expect(touched).toEqual([]);
  return result;
}

/** A command as typed, and what its usage has to show. */
const FORMS: [string, string[]][] = [
  ["init", ["init [--name <name>]", "[--ask-first]"]],
  ["doctor", ["doctor "]],
  ["start", ["start [--port N] [--no-open]"]],
  ["serve", ["serve --headless"]],
  ["project", ["project add --name", "project list"]],
  ["project add", ["project add --name"]],
  ["project list", ["project list"]],
  ["status", ["status --project <id>"]],
  ["events", ["events ingest", "events follow --project", "events follow --all"]],
  ["events ingest", ["events ingest --file"]],
  ["events follow", ["events follow --project", "events follow --all"]],
  ["requests", ["requests [--project <id>]"]],
  ["import", ["import git|transcripts", "you start it"]],
  ["import git", ["import git|transcripts"]],
  ["import transcripts", ["import git|transcripts"]],
  ["unpair", ["unpair "]],
  ["watch", ["watch on", "watch off | watch status", "watch name"]],
  ["watch on", ["watch on [--relay <url>]", "--keep: again after a restart"]],
  ["watch off", ["watch off | watch status"]],
  ["watch status", ["watch off | watch status"]],
  ["watch name", ["watch name [(--project <id>"]],
  ["watch run", ["watch run [--home <dir>]"]],
  ["install", ["install claude-code|codex"]],
  ["install claude-code", ["install claude-code --scope", "[--otel]", "[--prompt-line]"]],
  ["install codex", ["install codex --scope", "[--prompt-line]"]],
  ["uninstall", ["uninstall claude-code|codex"]],
  ["uninstall claude-code", ["uninstall claude-code --scope", "[--dry-run]"]],
  ["uninstall codex", ["uninstall codex --scope", "[--dry-run]"]],
  ["demo", ["demo run --offline", "demo [start]"]],
  ["demo run", ["demo run --offline"]],
  ["demo start", ["demo [start]", "breaks"]],
];

describe("--help and -h", () => {
  it.each(FORMS)("print the usage of `%s` on stdout and do nothing", async (form, shown) => {
    for (const flag of ["--help", "-h"]) {
      const result = await run([...form.split(" "), flag]);
      expect(result, `${form} ${flag}`).toMatchObject({ code: 0, stderr: "" });
      expect(result.stdout).toContain("Usage: taskville");
      expect(result.stdout).toContain("Global options: --home <dir>, --url <base>, --json");
      for (const each of shown) expect(result.stdout).toContain(each);
    }
    expect(existsSync(home)).toBe(false);
  });

  it("leave out the other commands", async () => {
    const { stdout } = await run(["project", "list", "--help"]);
    expect(stdout).not.toContain("project add");
    expect(stdout).not.toContain("init");
    expect((await run(["status", "-h"])).stdout).not.toContain("watch");
    // An option that only the other one takes.
    expect((await run(["install", "codex", "-h"])).stdout).not.toContain("--otel");
    // What the system starts is told to who asks for it by name.
    expect((await run(["watch", "run", "-h"])).stdout).not.toContain("watch on [");
    for (const wide of [["--help"], ["watch", "--help"]]) {
      expect((await run(wide)).stdout).not.toContain("watch run");
    }
  });

  it.each([
    "start --port 1 --no-open --help",
    "project add --name x --root . -h",
    "watch on --relay http://127.0.0.1:1 --keep --yes --help",
    "install claude-code --scope user --yes -h",
    "events ingest --help --file missing.jsonl",
    "status --bogus --help",
    "--home elsewhere --json doctor --help",
  ])("do so with other options present: %s", async (line) => {
    const result = await run(line.split(" "));
    expect(result).toMatchObject({ code: 0, stderr: "" });
    expect(result.stdout).toContain("Usage: taskville");
    expect(existsSync(home)).toBe(false);
  });

  it.each(["--help", "-h"])("print every command for a bare %s, on stdout", async (flag) => {
    const result = await run([flag]);
    expect(result).toMatchObject({ code: 0, stderr: "" });
    expect(result.stdout).toContain("project add");
    expect(result.stdout).toContain("demo run");
  });

  it("leave unknown options and commands as errors", async () => {
    const option = await run(["status", "--project", "x", "--bogus"]);
    expect(option.code).toBe(1);
    expect(option.stderr).toContain("--bogus");
    const command = await run(["bogus", "--help"]);
    expect(command.code).toBe(1);
    expect(command.stderr).toContain('Unknown command "bogus"');
    expect((await run([])).code).toBe(1);
  });
});
