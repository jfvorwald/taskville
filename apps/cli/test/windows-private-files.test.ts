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

  it("no rig key is stored or read", () => {
    const home = temp();
    const key = `tvw_${"a".repeat(43)}`;
    expect(() => storeRigKey(home, key, "win32")).toThrow(SENTENCE);
    expect(existsSync(join(home, "watch-key"))).toBe(false);
    writeFileSync(join(home, "watch-key"), `${key}\n`, { mode: 0o600 });
    expect(() => readRigKey(home, "win32")).toThrow(SENTENCE);
  });
});
