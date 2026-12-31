// The script that starts the app on Linux, run with a stand-in for the app and for the system's
// settings.
import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { DROPPED } from "../../scripts/pack/environment.ts";

const SCRIPT = fileURLToPath(new URL("../../packaged/Taskville.sh", import.meta.url));
const root = mkdtempSync(join(tmpdir(), "tv-launcher-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
let count = 0;

/** A folder as a build has it, on a system whose setting reads `restricted`. */
function build(restricted: string | undefined, profile = false, name = "it's") {
  const above = join(root, `above-${++count}`);
  const folder = join(above, `${name}-${count}`);
  const etc = join(root, `etc-${count}`);
  const tools = join(root, `tools-${count}`);
  for (const dir of [above, folder, etc, tools]) mkdirSync(dir);
  // Whatever the umask of whoever runs the tests.
  for (const dir of [above, folder]) chmodSync(dir, 0o755);
  const setting = join(etc, "restrict");
  if (restricted !== undefined) writeFileSync(setting, `${restricted}\n`);
  if (profile)
    writeFileSync(join(etc, "profile"), `profile taskville ${folder}/taskville-bin {}\n`);
  const script = readFileSync(SCRIPT, "utf8")
    .replace("/proc/sys/kernel/apparmor_restrict_unprivileged_userns", `'${setting}'`)
    .replace("/etc/apparmor.d/*", `'${etc}'/*`);
  writeFileSync(join(folder, "Taskville"), script, { mode: 0o755 });
  const app = `#!/bin/sh\necho "started $*"\nenv > '${etc}/env'\n`;
  writeFileSync(join(folder, "taskville-bin"), app, { mode: 0o755 });
  writeFileSync(join(folder, "chrome-sandbox"), "");
  chmodSync(join(folder, "chrome-sandbox"), 0o755);
  // A dialog that only writes down what it was told.
  writeFileSync(join(tools, "zenity"), `#!/bin/sh\nprintf '%s\\n' "$@" > '${etc}/shown'\n`);
  chmodSync(join(tools, "zenity"), 0o755);
  const run = (env: Record<string, string> = {}) =>
    spawnSync(join(folder, "Taskville"), ["--home", "/h"], {
      encoding: "utf8",
      env: { ...env, PATH: `${tools}:/usr/bin:/bin` },
    });
  return { above, folder, etc, tools, run };
}

describe.skipIf(process.platform !== "linux")("the start script", () => {
  it("is plain sh", () => {
    execFileSync("sh", ["-n", SCRIPT]);
  });

  it("starts the app with what it was given", () => {
    expect(build(undefined).run()).toMatchObject({ status: 0, stdout: "started --home /h\n" });
    expect(build("0").run()).toMatchObject({ status: 0, stdout: "started --home /h\n" });
  });

  it("says what to run once where the system allows no sandbox, also in a dialog", () => {
    const { folder, etc, run } = build("1");
    const done = run();
    expect(done).toMatchObject({ status: 1, stdout: "" });
    const helper = join(folder, "chrome-sandbox").replace("'", "'\\''");
    expect(done.stderr).toContain(
      `sudo chown root:root '${helper}' && sudo chmod 4755 '${helper}'`,
    );
    expect(done.stderr.trim().split("\n")).toHaveLength(1);
    expect(readFileSync(join(etc, "shown"), "utf8")).toContain("sudo chmod 4755");
  });

  it("prints a command that runs", () => {
    const { folder, run } = build("1");
    const command = /run once in a terminal: (.*)\n/.exec(run().stderr)?.[1] as string;
    const words = command
      .replaceAll("sudo chown root:root", "ls")
      .replaceAll("sudo chmod 4755", "ls");
    expect(execFileSync("sh", ["-c", words], { encoding: "utf8" })).toContain(folder);
  });

  /** The commands of the message, each with `sudo ...` swapped for `ls`, run by the shell. */
  function commandsRun(stderr: string): string {
    const command = /run once in a terminal: ([\s\S]*)\n$/.exec(stderr)?.[1] as string;
    const words = command
      .replaceAll("sudo chown root:root", "ls")
      .replaceAll("sudo chmod 4755", "ls");
    return execFileSync("sh", ["-c", words], { encoding: "utf8" });
  }

  it("quotes a folder with a quote and a newline in its name", () => {
    const { folder, run } = build("1", false, "it's\nnew");
    const done = run();
    expect(done.status).toBe(1);
    expect(commandsRun(done.stderr)).toContain(folder);
  });

  type Built = ReturnType<typeof build>;
  const helper = (at: Built) => join(at.folder, "chrome-sandbox");
  it.each<[string, (at: Built) => void]>([
    ["its folder is open to the group", (at) => chmodSync(at.folder, 0o775)],
    ["its folder is open to others", (at) => chmodSync(at.folder, 0o757)],
    ["a folder above is open to all", (at) => chmodSync(at.above, 0o777)],
    ["the helper is open to the group", (at) => chmodSync(helper(at), 0o775)],
    [
      "the helper is a link",
      (at) => {
        renameSync(helper(at), join(at.etc, "helper"));
        symlinkSync(join(at.etc, "helper"), helper(at));
      },
    ],
    [
      "it belongs to another account",
      (at) => writeFileSync(join(at.tools, "id"), "#!/bin/sh\necho 61234\n", { mode: 0o755 }),
    ],
  ])("shows no command where %s", (_what, change) => {
    for (const name of ["it's", "it's\nnew"]) {
      const at = build("1", false, name);
      change(at);
      const done = at.run();
      expect(done).toMatchObject({ status: 1, stdout: "" });
      expect(done.stderr).not.toContain("sudo");
      expect(done.stderr).toContain(
        "move the Taskville folder to a place that only you can change, such as your home folder.",
      );
      expect(done.stderr.trim().split("\n")).toHaveLength(1);
      expect(readFileSync(join(at.etc, "shown"), "utf8")).toContain("move the Taskville folder");
    }
  });

  it("shows them below a folder that is open to all but keeps each one's own to them", () => {
    const { above, run } = build("1");
    chmodSync(above, 0o1777);
    expect(run().stderr).toContain("sudo chmod 4755");
  });

  // Chromium takes the helper's path apart at each space, so with one the two commands would be run
  // for nothing: the app ends all the same. Seen on GitHub's Ubuntu 26.04.
  it("shows no command where a space is in its path, but where to move it", () => {
    const root = (at: Built) =>
      writeFileSync(join(at.tools, "stat"), "#!/bin/sh\necho 0 4755\n", { mode: 0o755 });
    for (const change of [() => {}, root]) {
      const at = build("1", false, "my tools");
      change(at);
      const done = at.run();
      expect(done).toMatchObject({ status: 1, stdout: "" });
      expect(done.stderr).toBe(
        "Taskville cannot start here, because this system starts its sandbox only from a folder without a space in its path: move the Taskville folder to such a place, for example to your home folder.\n",
      );
      expect(readFileSync(join(at.etc, "shown"), "utf8")).toContain("without a space");
    }
  });

  it("starts from a folder with a space where no helper is needed", () => {
    expect(build("0", false, "my tools").run()).toMatchObject({ status: 0 });
    expect(build(undefined, false, "my tools").run()).toMatchObject({ status: 0 });
    expect(build("1", true, "my tools").run()).toMatchObject({ status: 0 });
  });

  it("takes from the app what names code to load, the same list as the app drops", () => {
    const listed = /^unset (.*)$/m.exec(readFileSync(SCRIPT, "utf8"))?.[1]?.split(" ");
    expect(listed).toEqual([...DROPPED]);
    const { etc, run } = build(undefined);
    const set = Object.fromEntries(DROPPED.map((name) => [name, "/elsewhere"]));
    expect(run({ ...set, KEPT: "yes" }).status).toBe(0);
    const got = readFileSync(join(etc, "env"), "utf8").split("\n");
    expect(got).toContain("KEPT=yes");
    expect(got.filter((line) => DROPPED.some((name) => line.startsWith(`${name}=`)))).toEqual([]);
  });

  it("takes away what would switch the sandbox off, so the app starts with it", () => {
    const { etc, run } = build(undefined);
    expect(run({ ELECTRON_DISABLE_SANDBOX: "1" }).status).toBe(0);
    expect(readFileSync(join(etc, "env"), "utf8")).not.toContain("ELECTRON_DISABLE_SANDBOX");
  });

  it("lets a system with a profile for the program be", () => {
    expect(build("1", true).run()).toMatchObject({ status: 0 });
  });
});
