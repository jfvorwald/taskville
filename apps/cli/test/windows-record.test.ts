// M13.02: the engine's record on Windows. Whoever can write `engine.json` says where the next
// request with a secret goes, so it is read only from a home that passes the access check. The
// platform and PowerShell are stood in, so it is tested everywhere.

import { mkdirSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { RunPowerShell } from "@taskville/engine/src/config/private-files.ts";
import { afterEach, describe, expect, it } from "vitest";
import { discoverUrl, type Io } from "../src/context.ts";
import { recordText } from "../src/runtime-info.ts";
import { tempDir } from "./helpers.ts";

const ME = "S-1-5-21-1-2-3-1001";
const EVERYONE = "S-1-1-0";
const RECORD = '{"url":"http://127.0.0.1:4807","pid":1,"startedAt":"2026-12-29T00:00:00Z"}\n';

const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const close of cleanup.splice(0).reverse()) close();
});

/** A stand-in for PowerShell: the home, or the record in it, open to everyone where said. */
function windows(open: { home?: boolean; record?: boolean } = {}) {
  const asked: string[] = [];
  const list = (all?: boolean) => `A;2032127;3;${ME}${all ? `,A;2032127;3;${EVERYONE}` : ""}`;
  const run: RunPowerShell = (_script, env) => {
    asked.push(env.TASKVILLE_CHECK_DIR ?? "drive");
    if (env.TASKVILLE_DRIVE !== undefined) return "Network";
    const above = (env.TASKVILLE_CHECK_ABOVE ?? "").split("\n").filter(Boolean);
    const lines = above.map((path) => `above\tplain\t${ME}\t${list()}\t${path}`);
    lines.push(`item\tfolder\t${ME}\t${list(open.home)}\t`);
    lines.push(`item\tfile\t${ME}\t${list(open.record)}\t/engine.json`);
    return [`me\t${ME}`, "volume\tFixed\tNTFS", ...lines, `end\t${lines.length}`, ""].join("\n");
  };
  return { run, asked };
}

function temp(record: string | null = RECORD) {
  const dir = tempDir("tv-record-");
  cleanup.push(() => dir.remove());
  const home = join(realpathSync.native(dir.path), "home");
  mkdirSync(home);
  if (record !== null) writeFileSync(join(home, "engine.json"), record);
  return home;
}

const refused = (why: string) => ({ refused: expect.stringContaining(why) });

describe("the engine's record on Windows", () => {
  it("is read from a home only this account may open, checked once", () => {
    const home = temp();
    const { run, asked } = windows();

    expect([recordText(home, "win32", run), recordText(home, "win32", run)]).toEqual([
      RECORD,
      RECORD,
    ]);
    expect(asked).toEqual([home]);
  });

  it("is absent where there is no home or no record, and nothing is asked", () => {
    const home = temp(null);
    const { run, asked } = windows();

    expect(recordText(home, "win32", run)).toBeUndefined();
    expect(recordText(join(home, "gone"), "win32", run)).toBeUndefined();
    expect(asked).toEqual([]);
  });

  it.each([
    ["the home", { home: true }],
    ["the record", { record: true }],
  ])("is refused where another account may open %s", (_what, open) => {
    expect(recordText(temp(), "win32", windows(open).run)).toEqual(
      refused("may be opened by another account"),
    );
  });

  it("is refused where the home is a link", () => {
    const home = temp();
    const link = `${home}-link`;
    symlinkSync(home, link, "junction");

    expect(recordText(link, "win32", windows().run)).toEqual(refused("is a link"));
    // Nor where the engine is looked up again, as `watch` does to reconnect.
    expect(discoverUrl({ isAlive: () => true } as unknown as Io, link)).toBeUndefined();
  });

  it("is not read where it is longer than a record is, and nothing is asked", () => {
    const { run, asked } = windows();

    expect(recordText(temp("x".repeat(65_537)), "win32", run)).toBe("");
    expect(asked).toEqual([]);
  });

  // Windows gives the right to make these links to few.
  describe.runIf(process.platform !== "win32")("with a symlink", () => {
    it("is refused behind a link to a share, with nothing asked of it", () => {
      const home = temp();
      symlinkSync("//nas/share", `${home}-away`);

      expect(recordText(join(`${home}-away`, "home"), "win32", windows().run)).toEqual(
        refused("is on a network drive"),
      );
    });

    it("is refused where the record is a link", () => {
      const home = temp(null);
      const other = temp();
      symlinkSync(join(other, "engine.json"), join(home, "engine.json"));

      expect(recordText(home, "win32", windows().run)).toEqual(refused("is not a plain file"));
    });
  });
});
