// What says that something is shared (M12.05). `taskville watch on` holds `<home>/watch.lock`
// while it runs and keeps `<home>/watch-state.json`, and both `watch status` and the engine's
// `/health`, which puts "Shared" on the local page, read them here. Something is shared while the
// lock and the state are one live process's and the state is fresh. The publisher sends under the
// same test, so nothing is sent that the page does not show.
//
// Removing the lock therefore turns sharing off (`watch off`). The state's freshness is its
// modification time, so that a process number that another program got after a `kill -9` keeps
// nothing on. That time goes by this computer's clock, which can be set back or forward.

import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  lutimesSync,
  openSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { privateHomeProblem } from "@taskville/engine/src/config/private-files.ts";
import { replaceFile } from "@taskville/engine/src/config/replace-file.ts";
import { relayAddress } from "./address.ts";
import type { PublisherProblem } from "./publisher.ts";

export const WATCH_LOCK_FILE = "watch.lock";
export const WATCH_STATE_FILE = "watch-state.json";
/** A state that has not been touched for this long is taken for no publisher's. */
export const STALE_MS = 10_000;

/** How long `status` waits to see a state renewed, which a running publisher does every second. */
const RENEWAL_MS = 3_000;

/** A state holds one encoded state of 64 KiB at most, escaped once more, and little else. */
const MAX_STATE_BYTES = 256 * 1024;

export interface WatchRecord {
  pid: number;
  /** Made up anew by each `watch on`: how it knows its own sharing in what the engine says. */
  run: string;
  since: string;
  relay: string;
  engine: "following" | "not_following";
  /** The last state the relay took, byte for byte. */
  sent?: { at: string; body: string };
  /** The status of the relay's latest answer. */
  answer?: number;
  /** Since when the front of the relay has refused this computer. */
  refusedSince?: string;
  problems: PublisherProblem[];
  /** The publisher is the one a service started. Told to nobody but this computer's commands. */
  kept?: true;
}

const PROBLEMS = {
  engine_unreachable: true,
  engine_version: true,
  projection_failed: true,
  relay_unreachable: true,
  relay_unconfirmed: true,
  relay_refused: true,
  relay_too_fast: true,
  bad_key: true,
  front_refused: true,
  not_shown: true,
} satisfies Record<PublisherProblem, true>;

const INSTANT = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/;

const RUN = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

const isInstant = (value: unknown): value is string =>
  typeof value === "string" && INSTANT.test(value);

/** A file that is there and could not be opened or read. */
export interface Unread {
  code: string | undefined;
  path: string;
}
type Failed = (unread: Unread) => void;

/**
 * A plain file's text and age, under the checks the key file is read with: this user's, closed to
 * others and no link. Undefined otherwise.
 */
export function readPlain(
  path: string,
  max: number,
  platform: string = process.platform,
  /** Without the check of the home, for `asFound` alone. */
  unchecked = false,
  /** Told why the file could not be opened or read, where that is not its being absent. */
  failed?: Failed,
): { text: string; at: number } | undefined {
  let fd: number;
  try {
    // Windows has no O_NOFOLLOW, and a file link there may name a path on the network.
    if (!lstatSync(path).isFile()) return undefined;
    const noFollow = constants.O_NOFOLLOW ?? 0;
    fd = openSync(path, constants.O_RDONLY | noFollow | (constants.O_NONBLOCK ?? 0));
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (code !== "ENOENT") failed?.({ code, path });
    return undefined;
  }
  try {
    const stats = fstatSync(fd);
    const uid = process.getuid?.();
    if (!stats.isFile() || stats.size > max) return undefined;
    if (uid !== undefined && stats.uid !== uid) return undefined;
    // Windows reports every file as open to all; there the home's access list is checked.
    if (platform !== "win32" && (stats.mode & 0o077) !== 0) return undefined;
    if (!unchecked && privateHomeProblem(dirname(path), { platform }) !== undefined) {
      return undefined;
    }
    return { text: readFileSync(fd, "utf8"), at: stats.mtimeMs };
  } catch (error) {
    // An open file's own error names no path.
    failed?.({ code: (error as NodeJS.ErrnoException).code, path });
    return undefined;
  } finally {
    closeSync(fd);
  }
}

/** The record a text holds, field by field, or undefined: the file is not trusted. */
function parseRecord(text: string): WatchRecord | undefined {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const { pid, run, since, relay, engine, sent, answer, refusedSince, problems, kept } =
    value as Record<string, unknown>;
  if (typeof pid !== "number" || !Number.isInteger(pid) || pid < 1 || pid > 2147483647) {
    return undefined;
  }
  if (typeof run !== "string" || !RUN.test(run)) return undefined;
  if (!isInstant(since)) return undefined;
  if (typeof relay !== "string" || relayAddress(relay) === undefined) return undefined;
  if (engine !== "following" && engine !== "not_following") return undefined;
  if (!Array.isArray(problems)) return undefined;
  if (!problems.every((p) => typeof p === "string" && Object.hasOwn(PROBLEMS, p))) return undefined;
  const last = sent as { at?: unknown; body?: unknown } | undefined;
  if (last !== undefined && !(isInstant(last?.at) && typeof last?.body === "string")) {
    return undefined;
  }
  if (refusedSince !== undefined && !isInstant(refusedSince)) return undefined;
  return {
    pid,
    run,
    since,
    relay,
    engine,
    ...(last === undefined ? {} : { sent: { at: last.at as string, body: last.body as string } }),
    ...(typeof answer === "number" ? { answer } : {}),
    ...(refusedSince === undefined ? {} : { refusedSince }),
    problems: problems as PublisherProblem[],
    ...(kept === true ? { kept } : {}),
  };
}

/** The state file, and when it was last touched. */
export function readRecord(
  home: string,
  failed?: Failed,
): (WatchRecord & { at: number }) | undefined {
  const file = readPlain(join(home, WATCH_STATE_FILE), MAX_STATE_BYTES, undefined, false, failed);
  const record = file === undefined ? undefined : parseRecord(file.text);
  return record === undefined ? undefined : { ...record, at: (file as { at: number }).at };
}

/**
 * Writes the state, mode 0600, as a new file renamed into place, so that a reader gets a whole
 * one and a link at the path is replaced. Where nothing changed it is only touched.
 */
export function writeRecord(home: string, record: WatchRecord): void {
  const path = join(home, WATCH_STATE_FILE);
  const text = `${JSON.stringify(record)}\n`;
  if (readPlain(path, MAX_STATE_BYTES)?.text === text) {
    const now = new Date();
    lutimesSync(path, now, now);
    return;
  }
  const temp = `${path}.${process.pid}.tmp`;
  rmSync(temp, { force: true });
  writeFileSync(temp, text, { mode: 0o600, flag: "wx" });
  replaceFile(temp, path);
}

export function removeRecord(home: string): void {
  rmSync(join(home, WATCH_STATE_FILE), { force: true });
}

/** The process number in the publisher's lock. */
export function lockHolder(home: string, failed?: Failed): number | undefined {
  const text = readPlain(join(home, WATCH_LOCK_FILE), 32, undefined, false, failed)?.text.trim();
  return text !== undefined && /^[1-9][0-9]*$/.test(text) ? Number(text) : undefined;
}

/**
 * Whether the process is alive and this user's: the publisher is never another user's. On Windows
 * even this account's own process may not be signalled, when it runs as administrator, so there
 * that answer means alive.
 */
export function ownProcessAlive(pid: number, platform: string = process.platform): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return platform === "win32" && (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** Whether a state was touched of late. One dated ahead of the clock was not. */
export const isFresh = (at: number, now: number = Date.now()): boolean =>
  Math.abs(now - at) < STALE_MS;

/**
 * The lock's holder and the state as they lie, without the check of the home: `watch off` ends the
 * sharing before it waits for that, and names nothing it read here unless the check passes.
 */
export function asFound(home: string): {
  holder: number | undefined;
  record: (WatchRecord & { at: number }) | undefined;
} {
  const lock = readPlain(join(home, WATCH_LOCK_FILE), 32, process.platform, true);
  const state = readPlain(join(home, WATCH_STATE_FILE), MAX_STATE_BYTES, process.platform, true);
  const record = state === undefined ? undefined : parseRecord(state.text);
  return {
    holder: lock === undefined ? undefined : Number(lock.text.trim()),
    record: record === undefined ? undefined : { ...record, at: (state as { at: number }).at },
  };
}

/** Whether a state is dated further ahead of the clock than one that was just renewed can be. */
export const isAhead = (at: number, now: number = Date.now()): boolean => at - now >= STALE_MS;

/** The state whose process holds the lock and runs, however old the state looks. */
function holding(home: string, failed?: Failed): (WatchRecord & { at: number }) | undefined {
  const holder = lockHolder(home, failed);
  // Without a live one nothing is shared, whatever the state says or whether it can be read.
  if (holder === undefined || !ownProcessAlive(holder)) return undefined;
  const record = readRecord(home, failed);
  return record?.pid === holder ? record : undefined;
}

/** The publisher that is sharing now, or undefined. */
export function sharing(home: string, now: number = Date.now()): WatchRecord | undefined {
  const record = holding(home);
  if (record === undefined || !isFresh(record.at, now)) return undefined;
  const { at: _, ...rest } = record;
  return rest;
}

/**
 * What `watch status` can say. A state that looks old, or ahead of the clock, is no proof either
 * way while a live process holds it: its next beat is waited for, which no setting of the clock
 * keeps away. Once waited for, a beat is a state that changed, its time included, not one that the
 * clock has caught up with. `on` is undefined where none came, and where the lock or its live
 * holder's state is there and could not be read, which `unread` then tells.
 */
export async function lookForSharing(
  home: string,
  signal?: AbortSignal,
): Promise<{
  on: boolean | undefined;
  record: (WatchRecord & { at: number }) | undefined;
  unread?: Unread;
}> {
  const deadline = performance.now() + RENEWAL_MS;
  let first: string | undefined;
  for (;;) {
    let unread: Unread | undefined;
    const record = holding(home, (error) => {
      unread = error;
    });
    if (unread !== undefined) return { on: undefined, record: undefined, unread };
    if (record === undefined) return { on: false, record: readRecord(home) };
    const seen = JSON.stringify(record);
    if (first === undefined ? isFresh(record.at) : seen !== first) return { on: true, record };
    first ??= seen;
    if (signal?.aborted || performance.now() >= deadline) return { on: undefined, record };
    await sleep(100, undefined, { signal }).catch(() => {});
  }
}
