// M13.15 (#773): the rigs' folder on a Mac, where an access list can open what the mode does not.
// The rule for what a list says is the engine's (test/config/mac-lists.test.ts).

import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ownFolder, UntrustedError } from "../src/node/owned.ts";

const made: string[] = [];
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function folder(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "taskville-rigs-")));
  made.push(dir);
  return dir;
}

/** What `ls -lde` prints of `path`, with `nobody` let in where `open`. */
const listed = (path: string, open: boolean, right = "add_file") =>
  `drwx------+ 2 me  staff  64 Dec 29 09:00 ${path}\n${open ? ` 0: user:nobody allow ${right}\n` : ""}`;

describe.skipIf(process.platform === "win32")("the rigs' folder and its access list", () => {
  it("is refused where the list opens it, each time, with the command that mends it", () => {
    const dir = folder();
    const open = (path: string) => listed(path, true);
    for (let i = 0; i < 2; i++) {
      expect(() => ownFolder(dir, false, open)).toThrow(UntrustedError);
      expect(() => ownFolder(dir, false, open)).toThrow(`run chmod -N ${dir} first`);
    }
  });

  it("is refused for an entry that only lets somebody read", () => {
    const dir = folder();
    const reads = (path: string) => listed(path, true, "list,search");
    expect(() => ownFolder(dir, false, reads)).toThrow("lets user:nobody into it");
  });

  // Every sign-in comes through here, and reading a list starts a program.
  it("has a list that lets nobody in read once in a run", () => {
    const dir = folder();
    let asked = 0;
    const closed = (path: string) => {
      asked++;
      return listed(path, false);
    };
    expect(ownFolder(dir, false, closed)).toBe(true);
    expect(ownFolder(dir, true, closed)).toBe(true);
    expect(asked).toBe(1);
  });

  it.runIf(process.platform === "darwin")("is refused on a Mac by a real entry", () => {
    const dir = folder();
    execFileSync("/bin/chmod", ["+a", "nobody allow add_file", dir]);
    expect(() => ownFolder(dir, false)).toThrow(`run chmod -N ${dir} first`);
  });

  it.runIf(process.platform === "darwin")("is refused on a Mac where another may only read", () => {
    const dir = folder();
    execFileSync("/bin/chmod", ["+a", "nobody allow list,search", dir]);
    expect(() => ownFolder(dir, false)).toThrow(
      `${dir} has an access list that lets user:nobody into it; run chmod -N ${dir} first`,
    );
  });

  it.runIf(process.platform === "darwin")("is made without the list that a Mac hands down", () => {
    const above = folder();
    const entry = "nobody allow list,search,file_inherit,directory_inherit";
    execFileSync("/bin/chmod", ["+a", entry, above]);
    const dir = join(above, "rigs");
    expect(ownFolder(dir, true)).toBe(true);
    const said = execFileSync("/bin/ls", ["-lde", dir], { encoding: "utf8" });
    expect(said.trimEnd().split("\n")).toHaveLength(1);
  });
});
