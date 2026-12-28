// M13.02: the check of the home can take half a minute on Windows. `watch off` ends the sharing
// first and checks afterwards.

import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { cli, tempDir } from "./helpers.ts";

/** At each check of the home, whether the lock was still there. */
const lockedAtCheck = vi.hoisted(() => [] as boolean[]);
vi.mock("@taskville/engine/src/config/private-files.ts", async (original) => {
  const fs = await import("node:fs");
  const path = await import("node:path");
  const check = (home: string) => {
    lockedAtCheck.push(fs.existsSync(path.join(home, "watch.lock")));
    return undefined;
  };
  return {
    ...(await original<typeof import("@taskville/engine/src/config/private-files.ts")>()),
    privateHomeProblem: check,
    presentHomeProblem: check,
  };
});

describe("watch off", () => {
  it("removes the lock before anything checks the home", async () => {
    const dir = tempDir("taskville-off-");
    try {
      const lock = join(dir.path, "watch.lock");
      writeFileSync(lock, `${process.pid}\n`, { mode: 0o600 });
      writeFileSync(join(dir.path, "watch-state.json"), "{}\n", { mode: 0o600 });

      const off = await cli(["watch", "off", "--home", dir.path], { platform: "win32" });

      expect([off.code, existsSync(lock)]).toEqual([0, false]);
      expect(lockedAtCheck).not.toEqual([]);
      expect(lockedAtCheck).not.toContain(true);
    } finally {
      dir.remove();
    }
  });
});
