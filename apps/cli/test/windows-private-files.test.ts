import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { readRigKey, storeRigKey } from "../src/watch/secrets.ts";
import { ownProcessAlive } from "../src/watch/state.ts";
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

  it("`watch name` makes nothing where nothing can be judged", async () => {
    const home = join(temp(), "home");
    const result = await cli(
      ["watch", "name", "--sessions", "--name", "Watchers", "--home", home],
      { platform: "win32" },
    );
    expect(result.code).not.toBe(0);
    expect(result.stderr).toMatch(SENTENCE);
    // Not even the folder: Node makes none, and nothing was judged.
    expect(existsSync(home)).toBe(false);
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

  it("`watch off` ends all the same where the state cannot be removed", async () => {
    const home = temp();
    const lock = join(home, "watch.lock");
    writeFileSync(lock, `${process.pid}\n`, { mode: 0o600 });
    // A folder where the state file belongs: a removal that fails.
    mkdirSync(join(home, "watch-state.json"));

    const off = await cli(["watch", "off", "--home", home], { platform: "win32" });

    expect([off.code, off.stdout, existsSync(lock)]).toEqual([0, "Sharing is off.\n", false]);
    expect(off.stderr).toMatch(SENTENCE);
  });

  it("`watch name --project` asks the engine nothing before the home is checked", async () => {
    const asked: string[] = [];
    const engine = createServer((req, res) => {
      asked.push(req.headers.authorization ?? "");
      res.end('{"projects":[]}');
    });
    await new Promise<void>((done) => engine.listen(0, "127.0.0.1", done));
    const home = temp();
    const port = (engine.address() as AddressInfo).port;
    writeFileSync(join(home, "token"), `${"t".repeat(43)}\n`, { mode: 0o600 });
    writeFileSync(
      join(home, "engine.json"),
      `${JSON.stringify({ url: `http://127.0.0.1:${port}`, pid: process.pid })}\n`,
      { mode: 0o600 },
    );
    try {
      const args = ["watch", "name", "--project", "x", "--name", "Watchers", "--home", home];
      const result = await cli(args, { platform: "win32" });

      expect([result.code, asked]).toEqual([5, []]);
      expect(result.stderr).toMatch(SENTENCE);
    } finally {
      engine.closeAllConnections();
      engine.close();
    }
  });

  it('`watch status` does not call a home behind a dead link "off"', async () => {
    const link = join(temp(), "link");
    symlinkSync(join(temp(), "gone"), link);
    for (const home of [link, join(link, "home")]) {
      const result = await cli(["watch", "status", "--home", home], { platform: "win32" });
      expect([result.code, result.stdout], home).toEqual([5, ""]);
      expect(result.stderr, home).toContain("does not start");
    }
  });

  it("takes a process it may not signal for alive on Windows, where its own can be one", () => {
    const kill = vi.spyOn(process, "kill").mockImplementation(() => {
      throw Object.assign(new Error("not permitted"), { code: "EPERM" });
    });
    try {
      expect(ownProcessAlive(4321, "win32")).toBe(true);
      expect(ownProcessAlive(4321, "linux")).toBe(false);
      kill.mockImplementation(() => {
        throw Object.assign(new Error("gone"), { code: "ESRCH" });
      });
      expect(ownProcessAlive(4321, "win32")).toBe(false);
    } finally {
      kill.mockRestore();
    }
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
