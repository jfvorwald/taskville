// Open at login (M13.06): the Linux autostart file, and what is started.
import { describe, expect, it } from "vitest";
import { desktopEntry, loginCommand, readEntry } from "../src/rules/autostart.ts";

describe("the autostart file", () => {
  const entry = desktopEntry(["/opt/node/bin/node", "/home/a b/desktop.ts", "--home", "/h"]);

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
    ["[Desktop Entry]\nName=Taskville\nExec=something-else\n", "theirs"],
    ["", "theirs"],
  ])("reads %j", (text, state) => {
    expect(readEntry(text)).toBe(state);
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

  it("is the app itself where it is built, the AppImage where it is one", () => {
    const built = { ...checkout, packaged: true, node: undefined };
    expect(loginCommand(built)).toEqual(["/x/electron", "--home", "/h"]);
    expect(loginCommand({ ...built, appImage: "/a/T.AppImage" })?.[0]).toBe("/a/T.AppImage");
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
