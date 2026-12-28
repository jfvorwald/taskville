import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { readRigKey, storeRigKey } from "../src/watch/secrets.ts";
import { cli, freePort, tempDir } from "./helpers.ts";

// M13.02: where the home's access list cannot be read (here: a Linux that is told it is Windows)
// nothing that keeps a secret runs, and nothing is written past the empty folder.

const dirs: { remove: () => void }[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) d.remove();
});
const temp = () => {
  const dir = tempDir("taskville-refusal-");
  dirs.push(dir);
  return dir.path;
};
const SENTENCE = /does not start.*cannot check who may open/;

describe.runIf(process.platform !== "win32")("on Windows without the tool that checks", () => {
  it("start and serve refuse before they write or build anything", async () => {
    for (const command of [
      ["start", "--no-open"],
      ["serve", "--headless"],
    ]) {
      const home = join(temp(), "home");
      let built = false;
      const result = await cli([...command, "--port", String(await freePort()), "--home", home], {
        platform: "win32",
        env: { TASKVILLE_WEB_DIR: join(home, "no-web") },
        sourceCheckout: true,
        buildWeb: async () => {
          built = true;
        },
      });
      expect(result.code).toBe(1);
      expect(result.stderr).toMatch(SENTENCE);
      expect([
        built,
        existsSync(join(home, "token")),
        existsSync(join(home, "engine.lock")),
      ]).toEqual([false, false, false]);
    }
  });

  it("`watch name` writes nothing past the empty folder it made", async () => {
    const home = join(temp(), "home");
    const result = await cli(
      ["watch", "name", "--sessions", "--name", "Watchers", "--home", home],
      { platform: "win32" },
    );
    expect(result.code).not.toBe(0);
    expect(result.stderr).toMatch(SENTENCE);
    // No lock and no names: the folder gets its access list before anything goes into it.
    expect(readdirSync(home)).toEqual([]);
  });

  it('`watch` does not call a home it cannot check "off"', async () => {
    const home = temp();
    const lock = join(home, "watch.lock");
    writeFileSync(lock, `${process.pid}\n`, { mode: 0o600 });
    for (const command of [["status"], ["status", "--json"], ["name"], ["on", "--yes"]]) {
      const result = await cli(["watch", ...command, "--home", home], { platform: "win32" });
      expect([result.code, result.stdout]).toEqual([5, ""]);
      expect(result.stderr).toMatch(SENTENCE);
    }
    // Off still ends the sharing.
    const off = await cli(["watch", "off", "--home", home], { platform: "win32" });
    expect([off.code, off.stdout, existsSync(lock)]).toEqual([0, "Sharing is off.\n", false]);
    expect(off.stderr).toMatch(SENTENCE);
    // A home that is not there holds nothing.
    const none = join(home, "none");
    const absent = await cli(["watch", "status", "--home", none], { platform: "win32" });
    expect([absent.code, absent.stdout.split("\n")[0]]).toEqual([0, "Sharing is off."]);
  });

  it("no rig key is stored or read", () => {
    const home = temp();
    const key = `tvw_${"a".repeat(43)}`;
    expect(() => storeRigKey(home, key, "win32")).toThrow(SENTENCE);
    expect(existsSync(join(home, "watch-key"))).toBe(false);
    writeFileSync(join(home, "watch-key"), `${key}\n`, { mode: 0o600 });
    expect(() => readRigKey(home, "win32")).toThrow(SENTENCE);
  });
});

// A publisher that passed the check keeps sending, so a command that reads the home later must say
// what it found and not that there is nothing.
describe.runIf(process.platform === "win32")("on Windows, a home opened to others", () => {
  it('`watch status` says so instead of "off"', async () => {
    const home = temp();
    const lock = join(home, "watch.lock");
    writeFileSync(lock, `${process.pid}\n`);
    const icacls = join(process.env.SystemRoot ?? "", "System32", "icacls.exe");
    execFileSync(icacls, [lock, "/grant", "*S-1-1-0:F"], { stdio: "ignore" });

    const result = await cli(["watch", "status", "--home", home]);

    expect([result.code, result.stdout]).toEqual([5, ""]);
    expect(result.stderr).toMatch(/may be opened by another account \(S-1-1-0\)/);
  });
});
