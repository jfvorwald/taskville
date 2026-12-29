// M13.02: the check of the home can take half a minute on Windows. `watch off` ends the sharing
// first and checks afterwards. The check is stood in for here, so that the home passes, or holds
// what it must not while the way to it passes.

import { chmodSync, existsSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cli, tempDir } from "./helpers.ts";

const check = vi.hoisted(() => ({
  /** At each check of the home, whether the lock was still there. */
  lockedAt: [] as boolean[],
  /** What is wrong with what the home holds; the way to it passes. */
  held: undefined as string | undefined,
}));
vi.mock("@taskville/engine/src/config/private-files.ts", async (original) => {
  const fs = await import("node:fs");
  const path = await import("node:path");
  const look = (home: string) => {
    check.lockedAt.push(fs.existsSync(path.join(home, "watch.lock")));
  };
  const inFolder = (home: string) => {
    look(home);
    return check.held;
  };
  return {
    ...(await original<typeof import("@taskville/engine/src/config/private-files.ts")>()),
    privateHomeProblem: inFolder,
    presentHomeProblem: inFolder,
    untrustedWay: (home: string) => {
      look(home);
      return undefined;
    },
  };
});

const dirs: { remove: () => void }[] = [];
afterEach(() => {
  check.lockedAt.length = 0;
  check.held = undefined;
  for (const d of dirs.splice(0)) d.remove();
});

/** No process has it, so `watch off` waits for none to end. */
const GONE = 2147483646;

/** A home that says it is shared by `pid`. */
const shared = (pid: number = GONE) => {
  const dir = tempDir("taskville-off-");
  dirs.push(dir);
  const record = {
    pid,
    run: "01234567-0123-0123-0123-0123456789ab",
    since: new Date().toISOString(),
    relay: "http://127.0.0.1:9",
    engine: "following",
    problems: [],
  };
  writeFileSync(join(dir.path, "watch.lock"), `${pid}\n`, { mode: 0o600 });
  writeFileSync(join(dir.path, "watch-state.json"), `${JSON.stringify(record)}\n`, {
    mode: 0o600,
  });
  return dir.path;
};
const off = (home: string, platform = "win32") =>
  cli(["watch", "off", "--home", home], { platform });

describe("watch off", () => {
  it("removes the lock before anything checks the home", async () => {
    const home = shared();

    const result = await off(home);

    expect([result.code, existsSync(join(home, "watch.lock"))]).toEqual([0, false]);
    expect(check.lockedAt).not.toEqual([]);
    expect(check.lockedAt).not.toContain(true);
  });

  it('says "off" and what is wrong where only what the home holds fails', async () => {
    check.held = "something in the folder is open to others";
    const home = shared();

    const result = await off(home);

    expect([result.code, result.stdout]).toEqual([0, "Sharing is off.\n"]);
    expect(result.stderr).toContain(check.held);
  });

  // Elsewhere the share can be a folder whose name is its text, so that following it shows.
  it.skipIf(process.platform === "win32")(
    "reads and removes nothing where the way to the home is a share",
    async () => {
      const dir = tempDir("taskville-off-");
      dirs.push(dir);
      const behind = join(dir.path, "\\\\server\\share", "tv");
      mkdirSync(behind, { recursive: true });
      writeFileSync(join(behind, "watch.lock"), `${GONE}\n`, { mode: 0o600 });
      symlinkSync("\\\\server\\share", join(dir.path, "link"));

      const result = await off(join(dir.path, "link", "tv"));

      expect([result.code, result.stdout]).toEqual([5, ""]);
      expect(result.stderr).toContain("on a network drive");
      expect(existsSync(join(behind, "watch.lock"))).toBe(true);
      expect(check.lockedAt).toEqual([]);
    },
  );

  it("exits 5 on Windows for any lock it cannot remove", async () => {
    for (const [platform, code] of [
      ["win32", 5],
      ["linux", 1],
    ] as const) {
      const home = shared();
      // A folder where the lock belongs: a removal that fails for every account.
      const lock = join(home, "watch.lock");
      rmSync(lock);
      mkdirSync(lock);

      const result = await off(home, platform);

      expect([result.code, result.stdout], platform).toEqual([code, ""]);
      expect(result.stderr, platform).toContain("cannot be removed");
      expect(result.stderr, platform).not.toContain("end process");
    }
  });

  // Windows has no modes, and root may remove all the same.
  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "names the process that is still sharing, in a home that passes",
    async () => {
      const home = shared(process.pid);
      chmodSync(home, 0o500);
      try {
        const result = await off(home);
        expect([result.code, result.stdout]).toEqual([5, ""]);
        expect(result.stderr).toContain("Sharing is still on");
        expect(result.stderr).toContain(`or end process ${process.pid}`);
      } finally {
        chmodSync(home, 0o700);
      }
    },
  );
});
