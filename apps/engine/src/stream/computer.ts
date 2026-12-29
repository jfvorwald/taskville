import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { uptime } from "node:os";
import { dirname, join } from "node:path";
import { replaceFile } from "../config/replace-file.ts";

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
 * The marker's text, only from a plain file of this account: the home was open to a group until
 * this start tightened it, so what is there may be another account's. Nothing a link names is read.
 */
function readMarker(file: string): string | undefined {
  try {
    // Looked at first for Windows, which has no O_NOFOLLOW. O_NONBLOCK: a FIFO would wait.
    if (!lstatSync(file).isFile()) return undefined;
    const { O_RDONLY, O_NOFOLLOW = 0, O_NONBLOCK = 0 } = constants;
    const fd = openSync(file, O_RDONLY | O_NOFOLLOW | O_NONBLOCK);
    try {
      const stats = fstatSync(fd);
      // Windows has no user IDs; there the home's access list is what was checked.
      const uid = process.getuid?.();
      if (!stats.isFile() || (uid !== undefined && stats.uid !== uid)) return undefined;
      return readFileSync(fd, "utf8").trim() || undefined;
    } finally {
      closeSync(fd);
    }
  } catch {
    return undefined;
  }
}

/** Written as a new file and renamed over the old name, so that no link's target is written. */
function writeMarker(file: string, text: string): void {
  const next = `${file}.${randomUUID()}`;
  try {
    writeFileSync(next, text, { mode: 0o600, flag: "wx" });
    replaceFile(next, file);
  } finally {
    rmSync(next, { force: true });
  }
}

/**
 * The computer as the engine's home last saw it. `since` says whether it was started after a
 * request was asked, and `remember` records this boot, to be called once that was acted on. Where
 * both starts can name their boot, that alone decides; otherwise the uptime does.
 */
export function bootSeen(dbPath: string, computer: Computer, now: () => Date) {
  const file = join(dirname(dbPath), "boot-id");
  const last = readMarker(file);
  const { bootId, uptimeMs } = computer;
  return {
    since: (askedAt: string): boolean =>
      last !== undefined && bootId !== undefined
        ? last !== bootId
        : Date.parse(askedAt) < now().getTime() - uptimeMs - UPTIME_SLACK_MS,
    remember(): void {
      if (bootId === undefined) rmSync(file, { force: true });
      else writeMarker(file, `${bootId}\n`);
    },
  };
}
