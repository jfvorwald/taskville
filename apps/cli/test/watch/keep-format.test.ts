// What `watch on --keep` writes for each system (M12.10): the file reads back to the very words the
// service is started with, whatever the paths hold, or nothing is written at all.

import { describe, expect, it } from "vitest";
import {
  pathProblem,
  plistText,
  shellWord,
  taskText,
  unitText,
} from "../../src/watch/keep/format.ts";

/** Spaces, both quotes, percent signs, dollars, a backslash and what XML takes for markup. */
const NASTY = `/var/tmp/a b/it's "x" 100% %h %% $HOME \${X} <&> c\\d ; #e`;
const words = (home: string) => ["/opt/node/bin/node", "--flag=8", "/src/main.ts", "--home", home];

/** As systemd reads `ExecStart`: quoted words, C escapes, specifiers, then `$$` in arguments. */
function fromUnit(text: string): string[] {
  const line = text.split("\n").find((l) => l.startsWith("ExecStart=")) as string;
  const quoted = [...line.slice("ExecStart=".length).matchAll(/"((?:\\.|[^"\\])*)"/g)];
  expect(`ExecStart=${quoted.map((m) => m[0]).join(" ")}`).toBe(line);
  return quoted.map((m, at) => {
    const word = (m[1] as string).replace(/\\(.)/g, "$1");
    // A specifier is one `%` alone: none may be left.
    expect(word.replaceAll("%%", "")).not.toContain("%");
    const plain = word.replaceAll("%%", "%");
    // Variables are put into the arguments, not into the program's own path.
    if (at === 0) return plain;
    expect(plain.replaceAll("$$", "")).not.toContain("$");
    return plain.replaceAll("$$", () => "$");
  });
}

const fromXml = (text: string): string =>
  text
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&apos;", "'")
    .replaceAll("&amp;", "&");

describe("a systemd user unit", () => {
  it("starts exactly the words it was given", () => {
    expect(fromUnit(unitText(words(NASTY)))).toEqual(words(NASTY));
  });

  it("starts the publisher once, with no environment and no restart", () => {
    const text = unitText(words("/h"));
    expect(text).toContain("Restart=no\n");
    expect(text).toContain("WantedBy=default.target\n");
    expect(text).not.toMatch(/^Environment/m);
    expect(text.match(/^Exec/gm)).toEqual(["Exec"]);
  });

  it.each(["\n", "\r", "\t", "\u0001", "\u2028", "\u202e", "\ud800", "\ufffd"])(
    "refuses a path that holds %j, for every system",
    (bad) => {
      for (const platform of ["linux", "darwin", "win32"]) {
        for (const at of ["node", "script", "home"] as const) {
          const paths = { node: "/n", script: "/s", home: "/h", [at]: `/a${bad}b` };
          expect(pathProblem(platform, paths)).toMatch(/cannot be kept/);
        }
      }
    },
  );

  it.each(['"', "'", "\\", "*", "?", "[", "$"])(
    "refuses a Node whose path holds %s, which systemd does not start",
    (bad) => {
      const paths = { node: `/a${bad}b/node`, script: "/s", home: "/h" };
      expect(pathProblem("linux", paths)).toMatch(/Node.*cannot be kept/);
      expect(pathProblem("darwin", paths)).toBeUndefined();
    },
  );

  it("takes what can be escaped", () => {
    expect(
      pathProblem("linux", { node: "/a b/%/node", script: NASTY, home: NASTY }),
    ).toBeUndefined();
    expect(pathProblem("darwin", { node: NASTY, script: NASTY, home: NASTY })).toBeUndefined();
  });
});

describe("a launchd agent", () => {
  const text = plistText("taskville-watch-test", words(NASTY));
  const strings = [...text.matchAll(/<string>(.*?)<\/string>/gs)].map((m) =>
    fromXml(m[1] as string),
  );

  it("starts exactly the words it was given, under its label", () => {
    expect(strings).toEqual(["taskville-watch-test", ...words(NASTY)]);
  });

  it("runs at login, is not started again, and holds no environment", () => {
    expect(text).toMatch(/<key>RunAtLoad<\/key>\s*<true\/>/);
    expect(text).not.toContain("KeepAlive");
    expect(text).not.toContain("EnvironmentVariables");
  });
});

describe("a task of the Windows scheduler", () => {
  const text = taskText(
    [
      "C:\\Program Files\\nodejs\\node.exe",
      "--flag=8",
      "C:\\t v\\main.ts",
      "--home",
      "D:\\a & b\\",
    ],
    "PC\\some one",
  );
  const tag = (name: string) =>
    fromXml(new RegExp(`<${name}>(.*?)</${name}>`, "s").exec(text)?.[1] ?? "");

  it("starts the program with each argument quoted as Windows reads them", () => {
    expect(tag("Command")).toBe("C:\\Program Files\\nodejs\\node.exe");
    expect(tag("Arguments")).toBe('"--flag=8" "C:\\t v\\main.ts" "--home" "D:\\a & b\\\\"');
  });

  it("runs at this user's logon only, without raised rights or a time limit", () => {
    expect(text).toMatch(/<LogonTrigger>.*<UserId>PC\\some one<\/UserId>.*<\/LogonTrigger>/s);
    expect(tag("RunLevel")).toBe("LeastPrivilege");
    expect(tag("LogonType")).toBe("InteractiveToken");
    expect(tag("ExecutionTimeLimit")).toBe("PT0S");
    expect(text).not.toContain("RestartOnFailure");
  });

  it.each(["%", "$(", '"'])(
    "refuses a path that holds %s, which the scheduler would change",
    (bad) => {
      for (const at of ["node", "script", "home"] as const) {
        const paths = { node: "C:\\n", script: "C:\\s", home: "C:\\h", [at]: `C:\\a${bad}b` };
        expect(pathProblem("win32", paths)).toMatch(/cannot be kept/);
      }
    },
  );
});

describe("a command shown for a shell", () => {
  it("is left as it is where the shell takes it so, and quoted where not", () => {
    expect(shellWord("--user")).toBe("--user");
    expect(shellWord("gui/501/taskville-watch-1")).toBe("gui/501/taskville-watch-1");
    expect(shellWord("/a b/it's")).toBe("'/a b/it'\\''s'");
    expect(shellWord("")).toBe("''");
  });
});
