// The script that starts the app on Linux, run with a stand-in for the app and for the system's
// settings.
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";

const SCRIPT = fileURLToPath(new URL("../../packaged/Taskville.sh", import.meta.url));
const root = mkdtempSync(join(tmpdir(), "tv-launcher-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
let count = 0;

/** A folder as a build has it, on a system whose setting reads `restricted`. */
function build(restricted: string | undefined, profile = false) {
  const folder = join(root, `it's ${++count}`);
  const etc = join(root, `etc-${count}`);
  const tools = join(root, `tools-${count}`);
  for (const dir of [folder, etc, tools]) mkdirSync(dir);
  const setting = join(etc, "restrict");
  if (restricted !== undefined) writeFileSync(setting, `${restricted}\n`);
  if (profile)
    writeFileSync(join(etc, "profile"), `profile taskville ${folder}/taskville-bin {}\n`);
  const script = readFileSync(SCRIPT, "utf8")
    .replace("/proc/sys/kernel/apparmor_restrict_unprivileged_userns", `'${setting}'`)
    .replace("/etc/apparmor.d/*", `'${etc}'/*`);
  writeFileSync(join(folder, "Taskville"), script, { mode: 0o755 });
  writeFileSync(join(folder, "taskville-bin"), '#!/bin/sh\necho "started $*"\n', { mode: 0o755 });
  writeFileSync(join(folder, "chrome-sandbox"), "", { mode: 0o755 });
  // A dialog that only writes down what it was told.
  writeFileSync(join(tools, "zenity"), `#!/bin/sh\nprintf '%s\\n' "$@" > '${etc}/shown'\n`);
  chmodSync(join(tools, "zenity"), 0o755);
  const run = () =>
    spawnSync(join(folder, "Taskville"), ["--home", "/h"], {
      encoding: "utf8",
      env: { PATH: `${tools}:/usr/bin:/bin` },
    });
  return { folder, etc, run };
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

  it("lets a system with a profile for the program be", () => {
    expect(build("1", true).run()).toMatchObject({ status: 0 });
  });
});
