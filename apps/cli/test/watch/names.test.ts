// The names the owner chose for what others see (M12.05). A name that the safe list refuses would
// stop the whole state from being sent, so none may get from here to the publisher.

import { chmodSync, lstatSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mode as modeOf } from "../../../engine/test/access.ts";
import { NAMES_FILE, readNames, setName } from "../../src/watch/names.ts";
import { tempDir } from "../helpers.ts";

let dir: ReturnType<typeof tempDir>;
let home: string;
beforeEach(() => {
  dir = tempDir("taskville-watch-names-");
  home = dir.path;
});
afterEach(() => dir.remove());

const file = () => join(home, NAMES_FILE);

describe("chosen names", () => {
  it("has none where none was chosen", () => {
    expect(readNames(home)).toEqual({ projects: {} });
  });

  it("keeps a name for a project and one for the main sessions, closed to others", () => {
    setName(home, { project: "kite-fen" }, "Paper Tern");
    setName(home, "sessions", "Watchers");
    setName(home, { project: "lantern-shoal" }, "Tin Heron");
    setName(home, { project: "kite-fen" }, "Folded Gull");
    expect(readNames(home)).toEqual({
      session: "Watchers",
      projects: { "kite-fen": "Folded Gull", "lantern-shoal": "Tin Heron" },
    });
    expect(modeOf(file())).toBe(0o600);
  });

  it("makes the home, closed to others, where there is none yet", () => {
    const fresh = join(home, "not-there");
    setName(fresh, "sessions", "Watchers");
    expect(readNames(fresh).session).toBe("Watchers");
    expect(modeOf(fresh)).toBe(0o700);
  });

  it.each([
    ["", "nothing"],
    ["   ", "spaces"],
    ["x".repeat(25), "too long"],
    ["synthetic\u202ename", "a direction character"],
    ["two\nlines", "a line break"],
  ])("refuses a name of %j (%s) when it is set, and changes nothing", (name) => {
    setName(home, "sessions", "Watchers");
    expect(() => setName(home, { project: "kite-fen" }, name)).toThrow(/24 characters/);
    expect(() => setName(home, "sessions", name)).toThrow(/24 characters/);
    expect(readNames(home)).toEqual({ session: "Watchers", projects: {} });
  });

  it("leaves out a name that somebody wrote into the file and that may not be sent", () => {
    writeFileSync(
      file(),
      JSON.stringify({
        session: "two\nlines",
        projects: { "kite-fen": "synthetic\u202ename", "lantern-shoal": "Tin Heron", other: 7 },
        more: "ignored",
      }),
      { mode: 0o600 },
    );
    expect(readNames(home)).toEqual({ projects: { "lantern-shoal": "Tin Heron" } });
  });

  it.each(["{", "[]", "7", '{"projects":[]}'])("says so where the file holds %s", (text) => {
    writeFileSync(file(), text, { mode: 0o600 });
    expect(() => readNames(home)).toThrow(NAMES_FILE);
  });

  it.skipIf(process.getuid === undefined)("takes no names from a file of others", () => {
    setName(home, "sessions", "Watchers");
    chmodSync(file(), 0o644);
    expect(() => readNames(home)).toThrow(/mode 600/);
    chmodSync(file(), 0o600);
    const other = (process.getuid?.() ?? 0) + 1;
    const uid = vi.spyOn(process, "getuid").mockReturnValue(other);
    try {
      expect(() => readNames(home)).toThrow(NAMES_FILE);
    } finally {
      uid.mockRestore();
    }
  });

  it("follows no link: not to read, and not to write", () => {
    const elsewhere = join(home, "elsewhere");
    writeFileSync(elsewhere, '{"projects":{}}', { mode: 0o600 });
    symlinkSync(elsewhere, file());
    expect(() => readNames(home)).toThrow(NAMES_FILE);
    expect(() => setName(home, "sessions", "Watchers")).toThrow(NAMES_FILE);
    expect(lstatSync(file()).isSymbolicLink()).toBe(true);
    expect(readFileSync(elsewhere, "utf8")).toBe('{"projects":{}}');
  });
});
