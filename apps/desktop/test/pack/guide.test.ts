// The lines of the guide that give a build's command line its name. The proof of a build runs them;
// this holds them to what a build holds, on every system.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { hookCommand, powershellCommand } from "../../../cli/src/commands/install-settings.ts";
import { GUIDE, guideLines, macLine, TRUST } from "../../scripts/proof/guide.ts";
import { runsNode } from "../../scripts/proof/kit.ts";

const guide = readFileSync(GUIDE, "utf8");
const installer = readFileSync(
  new URL("../../../cli/src/commands/install-codex.ts", import.meta.url),
  "utf8",
);

it("a hook's command is known by the Node it runs, whatever quotes the path has", () => {
  const windows = process.platform === "win32";
  const node = windows ? "C:\\it\u2019s o'neil\\node.exe" : "/home/o'neil/it\u2019s/node";
  const command = windows
    ? powershellCommand([node, "C:\\hook.mjs"])
    : hookCommand({ shimPath: node });
  expect(runsNode({ type: "command", command }, node)).toBe(true);
  expect(runsNode({ type: "command", command }, node.replace("neil", "hara"))).toBe(false);
});

describe("the guide's lines for the command of a build", () => {
  it("run the Node and the command line that the build brings, on each system", () => {
    const { define } = guideLines(guide);
    const run = (root: string, node: string) =>
      new RegExp(`"\\$T/${root}${node}" "\\$T/${root}app/engine/bin/taskville\\.js" "\\$@"`);
    expect(define.Linux).toMatch(run("resources/", "node/bin/node"));
    expect(define.macOS).toContain('T="/Applications/Taskville.app/Contents/Resources";');
    expect(define.macOS).toMatch(run("", "node/bin/node"));
    expect(define.Windows).toContain(
      '& "$T\\resources\\node\\node.exe" "$T\\resources\\app\\engine\\bin\\taskville.js" @args',
    );
  });

  it("connect Codex and remove the hooks of both tools", () => {
    expect(guideLines(guide).commands).toEqual([
      "taskville install codex --scope project",
      "taskville uninstall claude-code --scope project",
      "taskville uninstall codex --scope project",
    ]);
  });

  it("say what the installer says once it has written Codex's hooks", () => {
    expect(installer).toContain(TRUST);
    expect(guide.replaceAll("`", "")).toContain(TRUST);
  });

  it("are found with the line ends that Git gives a file on Windows, too", () => {
    const unix = guide.replaceAll("\r\n", "\n");
    expect(guideLines(unix.replaceAll("\n", "\r\n"))).toEqual(guideLines(unix));
  });

  it.skipIf(process.platform === "win32")("name an app on a Mac wherever it lies", () => {
    const line = macLine(guideLines(guide).define.macOS, "/tmp/tv \u00fc it's $HOME/Taskville.app");
    const T = execFileSync("/bin/sh", ["-c", `${line}\nprintf %s "$T"`], { encoding: "utf8" });
    expect(T).toBe("/tmp/tv \u00fc it's $HOME/Taskville.app/Contents/Resources");
  });

  it("are asked for by name where one is missing", () => {
    expect(() => guideLines("# The desktop app\n")).toThrow("no line for Linux");
  });
});
