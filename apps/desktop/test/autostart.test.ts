// Open at login (M13.06): the Linux autostart file, and what is started.
import { execFileSync } from "node:child_process";
import { chmodSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import {
  desktopEntry,
  loginCommand,
  readEntry,
  startFiles,
  startProblem,
} from "../src/rules/autostart.ts";

describe("the autostart file", () => {
  const command = ["/opt/node/bin/node", "/home/a b/desktop.ts", "--home", "/h"];
  const entry = desktopEntry(command);

  it("starts the command, each word quoted", () => {
    expect(entry).toContain("[Desktop Entry]\nType=Application\nName=Taskville\n");
    expect(entry).toContain('\nExec="/opt/node/bin/node" "/home/a b/desktop.ts" "--home" "/h"\n');
    expect(entry.endsWith("\n")).toBe(true);
  });

  // The quoting of the Desktop Entry Specification: once for Exec, once for a string value.
  it.each([
    ['say "x"', '"say \\\\"x\\\\""'],
    ["$HOME `id`", '"\\\\$HOME \\\\`id\\\\`"'],
    ["a\\b", '"a\\\\\\\\b"'],
    ["100%", '"100%%"'],
  ])("keeps %j a plain word", (word, written) => {
    expect(desktopEntry([word])).toContain(`\nExec=${written}\n`);
  });

  it.each([
    [undefined, "none"],
    [entry, "on"],
    [`${entry}Hidden=true\n`, "off"],
    [`${entry}X-GNOME-Autostart-enabled=false\n`, "off"],
    // Written by an app that has moved since, or for another home: it does not start this one.
    [desktopEntry(["/opt/node/bin/node", "/home/old/desktop.ts", "--home", "/h"]), "off"],
    ["[Desktop Entry]\nName=Taskville\nExec=something-else\n", "theirs"],
    ["", "theirs"],
  ])("reads %j", (text, state) => {
    expect(readEntry(text, command)).toBe(state);
  });
});

describe("what is started at login", () => {
  const checkout = {
    platform: "linux" as NodeJS.Platform,
    packaged: false,
    exe: "/x/electron",
    node: "/opt/node/bin/node",
    launcher: "/src/apps/desktop/scripts/desktop.ts",
    home: "/h",
    port: undefined as string | undefined,
  };

  it("is this checkout's launcher, with its Node, by full paths", () => {
    expect(loginCommand(checkout)).toEqual([
      "/opt/node/bin/node",
      "/src/apps/desktop/scripts/desktop.ts",
      "--home",
      "/h",
    ]);
    expect(loginCommand({ ...checkout, port: "4900" })?.slice(-2)).toEqual(["--port", "4900"]);
  });

  const built = { ...checkout, packaged: true, node: undefined };

  // A built Linux folder's program passes by the script that says what Chromium's sandbox needs.
  it("is the start script beside the program where a Linux app is built", () => {
    expect(loginCommand({ ...built, exe: "/a b/Taskville-1.0/taskville-bin" })).toEqual([
      "/a b/Taskville-1.0/Taskville",
      "--home",
      "/h",
    ]);
  });

  it.each(["darwin", "win32"] as const)("is the program itself where built on %s", (platform) => {
    expect(loginCommand({ ...built, platform })).toEqual(["/x/electron", "--home", "/h"]);
  });

  // What is started at login is checked before the entry is written, as the hooks' Node is.
  it("is checked as Node and the launcher in a checkout, only Node being run itself", () => {
    expect(startFiles(checkout)).toEqual([
      { path: "/opt/node/bin/node", run: true },
      { path: "/src/apps/desktop/scripts/desktop.ts", run: false },
    ]);
  });

  it("is checked as the start script and the program where a Linux app is built", () => {
    expect(startFiles({ ...built, exe: "/a/T/taskville-bin" })).toEqual([
      { path: "/a/T/Taskville", run: true },
      { path: "/a/T/taskville-bin", run: true },
    ]);
  });

  it.each(["darwin", "win32"] as const)("is checked as the program built on %s", (platform) => {
    expect(startFiles({ ...built, platform })).toEqual([{ path: "/x/electron", run: true }]);
  });

  // The temporary folder itself is anybody's on Linux, but this account's alone on a Mac.
  it.skipIf(process.platform === "win32")("says why a place others can write is refused", () => {
    const open = mkdtempSync(join(tmpdir(), "taskville-open-"));
    onTestFinished(() => rmSync(open, { recursive: true }));
    chmodSync(open, 0o777);
    const node = join(open, "no-such-node");
    expect(startProblem([{ path: node, run: true }], "linux")).toMatch(
      /is writable by other accounts/,
    );
    expect(startProblem([], "linux")).toBeUndefined();
  });

  // An access list opens a file whose mode does not (M13.15): a real one, so only on a Mac.
  it.runIf(process.platform === "darwin")("refuses a file an access list opens", () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "taskville-login-")));
    const file = join(dir, "start");
    writeFileSync(file, "", { mode: 0o755 });
    execFileSync("/bin/chmod", ["+a", "nobody allow write", file]);
    expect(startProblem([{ path: file, run: true }], "darwin")).toContain(`chmod -N ${file} `);
    rmSync(dir, { recursive: true });
  });

  it.each([
    ["a checkout on macOS", { platform: "darwin" as const }],
    ["a checkout with no Node named", { node: undefined }],
    ["a Node not named by its full path", { node: "node" }],
    ["a path that breaks a line", { home: "/h\nExec=other" }],
  ])("is nothing for %s", (_what, more) => {
    expect(loginCommand({ ...checkout, ...more })).toBeUndefined();
  });
});
