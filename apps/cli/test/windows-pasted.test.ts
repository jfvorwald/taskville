// M11.57 (#788): a command that is printed on Windows is pasted into the Command Prompt or into
// PowerShell. Both real shells have to hand every word on as it was. Everything is invented.

import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { windowsWord } from "../src/commands/import.ts";
import { realTempDir } from "./helpers.ts";

const WORDS = [
  "plain",
  "C:\\work\\app",
  "C:\\My Projects\\demo",
  "C:\\ends in one\\",
  "it's mine",
  "my r\u00e9po (1)",
  "@scope",
  "a,b=c #1 ~x [y] {z}",
];

it("quotes a word only where it has to, with the marks that both shells know", () => {
  expect(WORDS.map(windowsWord)).toEqual([
    "plain",
    "C:\\work\\app",
    '"C:\\My Projects\\demo"',
    '"C:\\ends in one\\\\"',
    '"it\'s mine"',
    '"my r\u00e9po (1)"',
    '"@scope"',
    '"a,b=c #1 ~x [y] {z}"',
  ]);
});

describe.runIf(process.platform === "win32")("pasted on Windows", { timeout: 60_000 }, () => {
  const dir = realTempDir("tv-pasted-");
  const script = join(dir.path, "words.cjs");
  beforeAll(() => {
    writeFileSync(script, "process.stdout.write(JSON.stringify(process.argv.slice(2)));");
  });
  afterAll(() => dir.remove());
  const line = () => `"${process.execPath}" "${script}" ${WORDS.map(windowsWord).join(" ")}`;

  it.each([
    [
      "the Command Prompt",
      () =>
        spawnSync("cmd.exe", ["/d", "/s", "/c", `"${line()}"`], {
          windowsVerbatimArguments: true,
          encoding: "utf8",
        }),
    ],
    [
      "PowerShell",
      () => {
        const encoded = Buffer.from(`& ${line()}`, "utf16le").toString("base64");
        const args = ["-NoProfile", "-NonInteractive", "-EncodedCommand", encoded];
        return spawnSync("powershell.exe", args, { encoding: "utf8" });
      },
    ],
  ])("reaches a program word by word from %s", (_, run) => {
    const { stdout, stderr } = run();
    expect(JSON.parse(stdout || "null"), stderr).toEqual(WORDS);
  });
});
