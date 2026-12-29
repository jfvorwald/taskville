import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { readRigKey, storeRigKey } from "../src/watch/secrets.ts";
import { cli, freePort, tempDir } from "./helpers.ts";

// M13.02: without a rule for private files on Windows (decision #710, D2) nothing that keeps a
// secret runs there, and each says why in the same sentence.

const dirs: { remove: () => void }[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) d.remove();
});
const temp = () => {
  const dir = tempDir("taskville-refusal-");
  dirs.push(dir);
  return dir.path;
};
const SENTENCE = /does not run on Windows itself yet.*Run it inside WSL2\./;

describe("on Windows", () => {
  it("start and serve refuse before they make or build anything", async () => {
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
      expect([built, existsSync(home)]).toEqual([false, false]);
    }
  });

  it("watch on says so, and does not send you to a command that refuses", async () => {
    const home = join(temp(), "home");

    const result = await cli(["watch", "on", "--yes", "--home", home], { platform: "win32" });

    expect(result.code).toBe(1);
    expect(result.stderr).toMatch(SENTENCE);
    expect(result.stderr).not.toContain("taskville start");
    expect(existsSync(home)).toBe(false);
  });

  it("no rig key is stored or read", () => {
    const home = temp();
    const key = `tvw_${"a".repeat(43)}`;
    const near = { url: "http://127.0.0.1:4790", host: "127.0.0.1", port: 4790, tls: false };
    expect(() => storeRigKey(home, key, near, { platform: "win32" })).toThrow(SENTENCE);
    expect(existsSync(join(home, "watch-key"))).toBe(false);
    writeFileSync(join(home, "watch-key"), `${key}\n`, { mode: 0o600 });
    expect(() => readRigKey(home, near, "win32")).toThrow(SENTENCE);
  });
});
