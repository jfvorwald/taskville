import { execFileSync } from "node:child_process";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { uptime } from "node:os";
import { dirname, join } from "node:path";

// Whether the computer itself was started since a request was asked: no session outlives that
// (M11.58). It is asked once, at an engine start, and what that start writes to the log carries
// the answer, so a replay never asks again.

/** What an engine start knows about the computer it runs on. */
export interface Computer {
  /** Names this boot, where the system does. It stays over sleep and over a clock that jumps. */
  bootId?: string;
  uptimeMs: number;
}

export function computerNow(): Computer {
  const bootId = readBootId();
  return { ...(bootId === undefined ? {} : { bootId }), uptimeMs: uptime() * 1000 };
}

function readBootId(): string | undefined {
  try {
    if (process.platform === "linux") {
      return readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim() || undefined;
    }
    if (process.platform !== "darwin") return undefined;
    const args = ["-n", "kern.bootsessionuuid"];
    const id = execFileSync("/usr/sbin/sysctl", args, { encoding: "utf8", timeout: 2000 });
    return id.trim() || undefined;
  } catch {
    return undefined;
  }
}

/**
 * How much the uptime and the clock may disagree where no boot can be named: a sleeping computer
 * may not count its sleep, and clocks are set. Within it, a request is taken to still wait.
 */
const UPTIME_SLACK_MS = 60 * 60_000;

/**
 * The computer as the engine's home last saw it. `since` says whether it was started after a
 * request was asked, and `remember` records this boot, to be called once that was acted on. Where
 * both starts can name their boot, that alone decides; otherwise the uptime does.
 */
export function bootSeen(dbPath: string, computer: Computer, now: () => Date) {
  const file = join(dirname(dbPath), "boot-id");
  let last: string | undefined;
  try {
    last = readFileSync(file, "utf8").trim() || undefined;
  } catch {
    last = undefined;
  }
  const { bootId, uptimeMs } = computer;
  return {
    since: (askedAt: string): boolean =>
      last !== undefined && bootId !== undefined
        ? last !== bootId
        : Date.parse(askedAt) < now().getTime() - uptimeMs - UPTIME_SLACK_MS,
    remember(): void {
      if (bootId === undefined) rmSync(file, { force: true });
      else writeFileSync(file, `${bootId}\n`, { mode: 0o600 });
    },
  };
}
