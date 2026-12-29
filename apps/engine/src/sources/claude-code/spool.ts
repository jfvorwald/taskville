// Spool ingest on engine start (ARCHITECTURE.md 8.1, M2.07). The telemetry
// shim (apps/cli/hooks/claude-code-shim.sh; its header is the format contract)
// appends hooks it could not post to `$TASKVILLE_HOME/spool`. On start the
// engine replays them through `ClaudeCodeSource.ingestHook` with `late: true`,
// dated at the shim's `spooledAt`, so they update history and agent records
// but never open a needs-you state.
//
// Crash safety: the main file is renamed aside under the shim's lock before it
// is read, so shim appends during replay go to a fresh main file and are never
// lost; a file is deleted, or its read offset advanced, only after every hook
// read from it committed. A crash at any point leaves the file (and the old
// offset) for the next start, where the shim's `sourceEventId` makes every
// already-committed hook a duplicate.
//
// Poison hooks: a hook whose ingest throws stops the run and keeps the spool.
// Its failed attempts are counted per `sourceEventId` across runs; on the
// MAX_HOOK_ATTEMPTS-th it is moved to `claude-code.poison.jsonl` (0600, never
// replayed), only the error name is logged, and the run goes on, so one bad
// hook cannot hold back every hook after it. It stays marked quarantined (and
// skipped) until a run that read it completes, in case a later hook fails.

import { randomUUID } from "node:crypto";
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmdirSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { type FileHandle, open } from "node:fs/promises";
import { join } from "node:path";
import { setImmediate as nextTurn } from "node:timers/promises";
import { localLine } from "@taskville/adapters/redact";
import { compareTimestamps } from "@taskville/domain/reducer";
import { timestampSchema } from "@taskville/protocol";
import type { Logger } from "pino";
import { isShimSourceEventId, MAX_HOOK_BODY_BYTES } from "./route.ts";
import type { HookIngestResponse, HookInput } from "./source.ts";

/**
 * The file names of one source's spool inside the spool directory (`<prefix>.jsonl` and what
 * hangs off it). Claude Code's shim uses `claude-code`, the Codex shim (A1.02) `codex`: one
 * replay, two prefixes, so each source's files, lock and retry state stay apart.
 */
interface SpoolNames {
  /** The shim's main spool file. */
  main: string;
  /** Hooks whose ingest failed MAX_HOOK_ATTEMPTS times; never replayed, kept for a person to look at. */
  poison: string;
  /**
   * Retry state across runs: `{ "attempts": { "<uuid>": n }, "quarantined": ["<uuid>"] }`.
   * A quarantined hook is skipped until a run that read it completes, which removes its file or
   * advances the file past it.
   */
  attempts: string;
  lock: string;
  breaker: string;
  /** Files to replay: per-event files `<prefix>.<uuid>.jsonl` and claimed `<prefix>.replay-<uuid>.jsonl`. */
  spoolName: RegExp;
  offsetName: RegExp;
  /** Shim temporaries, set-aside locks, and offset temporaries. Never read; removed once stale. */
  tempPrefix: string;
  /** Where the main file is renamed to while it is read. */
  replayPrefix: string;
}

function spoolNames(prefix: string): SpoolNames {
  const lock = `${prefix}.lock`;
  return {
    main: `${prefix}.jsonl`,
    poison: `${prefix}.poison.jsonl`,
    attempts: `${prefix}.attempts.json`,
    lock,
    breaker: `${lock}.break`,
    spoolName: new RegExp(`^${prefix}\\.[A-Za-z0-9-]+\\.jsonl$`),
    offsetName: new RegExp(`^${prefix}\\.[A-Za-z0-9-]+\\.jsonl\\.offset$`),
    tempPrefix: `.${prefix}.`,
    replayPrefix: `${prefix}.replay-`,
  };
}

/** The Claude Code shim's spool, and the default of every replay. */
const CLAUDE_CODE_NAMES = spoolNames("claude-code");
/** The Codex shim's spool (A1.02). */
const CODEX_NAMES = spoolNames("codex");

/** The shim's main spool file inside the spool directory. */
export const SPOOL_FILE = CLAUDE_CODE_NAMES.main;
/** Hooks whose ingest failed MAX_HOOK_ATTEMPTS times; never replayed, kept for a person to look at. */
export const POISON_FILE = CLAUDE_CODE_NAMES.poison;
/** Failed attempts on one hook, across runs, before it is quarantined in the poison file. */
export const MAX_HOOK_ATTEMPTS = 3;

/** The shim never writes a line longer than its cap plus the wrapper; anything longer is junk. */
export const MAX_SPOOL_LINE_BYTES = MAX_HOOK_BODY_BYTES + 64 * 1024;
/**
 * One run replays at most this many hooks ... Measured at about 1.35 ms per hook
 * (10,000 PreToolUse/PostToolUse hooks in 13.4 s, real mapper and pipeline, on
 * the development Mac), so a run before listen adds about 3 s at most.
 */
export const DEFAULT_MAX_HOOKS = 2000;
/** Hooks ingested between turns of the event loop, so live hooks are not starved by a drain. */
const YIELD_EVERY_HOOKS = 25;
/** ... or reads this many bytes, whichever comes first; the rest waits for the next run. */
export const DEFAULT_MAX_BYTES = 64 * 1024 * 1024;
/** How long to wait for a live shim to release the lock before leaving the main file. */
export const DEFAULT_LOCK_WAIT_MS = 2000;
/** A lock without a PID, a break lock, or a temporary older than this was left by a killed shim. */
export const STALE_MS = 60_000;

const CHUNK = 64 * 1024;
const NAP_MS = 50;
const NOFOLLOW = constants.O_NOFOLLOW ?? 0;
const NONBLOCK = constants.O_NONBLOCK ?? 0;
const LINE_KEYS: ReadonlySet<string> = new Set([
  "payload",
  "sourceEventId",
  "spooledAt",
  "payloadBytesAtLeast",
]);

export interface SpoolReplayOptions {
  /** `$TASKVILLE_HOME/spool` (config `homePaths(home).spoolDir`). */
  spoolDir: string;
  /** Any source with the shim's hook entry point: Claude Code's, or Codex's. */
  source: { ingestHook(input: HookInput): Promise<HookIngestResponse> };
  /** Which shim's spool to replay. Default `claude-code`. */
  prefix?: "claude-code" | "codex";
  logger?: Logger | undefined;
  /** Wall clock in ms, for stale-lock and temporary ages (file mtimes are wall time). */
  now?: () => number;
  maxHooks?: number;
  maxBytes?: number;
  lockWaitMs?: number;
}

export interface SpoolReplayReport {
  /** What happened to the main file (`claude-code.jsonl`): none there, renamed aside and read, or left (lock held). */
  mainFile: "absent" | "claimed" | "busy";
  /** Spool files read this run. */
  files: number;
  /** Hooks passed to `ingestHook`. */
  hooks: number;
  /** Per-event outcomes across those hooks. */
  accepted: number;
  duplicate: number;
  conflict: number;
  rejected: number;
  /** Hooks the mapper mapped to nothing. */
  ignored: number;
  /** Lines that did not parse or were not a spool line; counted, never logged. */
  invalidLines: number;
  /** Oversized markers (`payload: null`): nothing to map, so skipped and counted. */
  oversized: number;
  /** Spool entries that are not regular files owned by this user; left alone. */
  unreadableFiles: number;
  /** Hooks moved to POISON_FILE after MAX_HOOK_ATTEMPTS failed ingests, so the rest can replay. */
  poisoned: number;
  /** Files deleted after their hooks committed. */
  removedFiles: number;
  /** Files left for the next run by the bound (a partly read file records where to resume in `<file>.offset`). */
  deferredFiles: number;
  /** An ingest threw (below the attempt limit); every file read this run was kept for the next start. */
  failed: boolean;
}

interface Entry {
  sourceEventId: string;
  payload: Record<string, unknown>;
  spooledAt: string;
  /** The spool file it was read from. */
  file: string;
}

interface FilePlan {
  path: string;
  /** Byte offset just past the last line read; undefined when the whole file was read. */
  cut: number | undefined;
}

/**
 * Replays the spool once. Never throws for spool content or a missing spool;
 * an ingest failure stops the run, keeps every file read, and sets `failed`.
 */
export async function replaySpool(options: SpoolReplayOptions): Promise<SpoolReplayReport> {
  const report = emptyReport();
  const { spoolDir, logger } = options;
  const now = options.now ?? Date.now;
  const names = options.prefix === "codex" ? CODEX_NAMES : CLAUDE_CODE_NAMES;
  const maxHooks = options.maxHooks ?? DEFAULT_MAX_HOOKS;
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;

  const dir = lstatOrUndefined(spoolDir);
  if (dir === undefined) return report;
  if (dir.isSymbolicLink() || !dir.isDirectory()) {
    logger?.warn("spool path is not a directory; nothing replayed");
    return report;
  }

  clearStale(spoolDir, now(), names);
  report.mainFile = await claimMain(
    spoolDir,
    options.lockWaitMs ?? DEFAULT_LOCK_WAIT_MS,
    now,
    names,
  );

  const batch: Entry[] = [];
  const plans: FilePlan[] = [];
  const budget: Budget = { hooks: 0, bytes: 0, maxHooks, maxBytes };
  for (const name of spoolFiles(spoolDir, names)) {
    const path = join(spoolDir, name);
    if (spent(budget)) {
      report.deferredFiles += 1;
      continue;
    }
    const start = readOffset(path);
    const read = await readSpoolFile(path, budget, start);
    if (read === undefined) {
      report.unreadableFiles += 1;
      continue;
    }
    report.invalidLines += read.invalid;
    report.oversized += read.oversized;
    batch.push(...read.entries);
    if (read.cut === start) {
      // Not one line fitted: the file waits, untouched.
      report.deferredFiles += 1;
      continue;
    }
    report.files += 1;
    plans.push({ path, cut: read.cut });
  }

  // Ingest order is history order: oldest hook first; ties keep spool order (sort is stable).
  batch.sort((a, b) => compareTimestamps(a.spooledAt, b.spooledAt));
  const retry = readRetry(spoolDir, names);
  const { attempts, quarantined } = retry;
  let attemptsChanged = false;
  let sinceYield = 0;
  for (const entry of batch) {
    // Already in the poison file: a later failure kept its spool file, so it is read again.
    if (quarantined.has(entry.sourceEventId)) continue;
    if (sinceYield >= YIELD_EVERY_HOOKS) {
      sinceYield = 0;
      await nextTurn();
    }
    sinceYield += 1;
    try {
      const res = await options.source.ingestHook({
        sourceEventId: entry.sourceEventId,
        payload: entry.payload,
        late: true,
        receivedAt: entry.spooledAt,
      });
      if (attempts.delete(entry.sourceEventId)) attemptsChanged = true;
      report.hooks += 1;
      if (res.ignored === true) report.ignored += 1;
      for (const r of res.results) {
        if (r.status === "accepted") report.accepted += 1;
        else if (r.status === "duplicate") report.duplicate += 1;
        else if (r.status === "conflict") report.conflict += 1;
        else report.rejected += 1;
      }
    } catch (error) {
      // Name only: an error message can carry payload text.
      const errName = (error as Error).name;
      const tries = (attempts.get(entry.sourceEventId) ?? 0) + 1;
      attempts.set(entry.sourceEventId, tries);
      attemptsChanged = true;
      if (tries >= MAX_HOOK_ATTEMPTS && quarantine(spoolDir, entry, names)) {
        // Out of the way until its spool file is removed or advanced past it.
        attempts.delete(entry.sourceEventId);
        quarantined.add(entry.sourceEventId);
        report.poisoned += 1;
        logger?.error({ errName, attempts: tries }, "spool hook quarantined");
        continue;
      }
      report.failed = true;
      logger?.error({ errName, attempts: tries }, "spool replay stopped; spool kept");
      break;
    }
  }
  // New quarantines are on disk before any spool file is touched.
  if (attemptsChanged) writeRetry(spoolDir, retry, names);

  if (!report.failed) {
    const done = new Set<string>();
    for (const plan of plans) {
      try {
        if (plan.cut !== undefined) {
          // The rest waits for the next run, which starts reading at the offset.
          writeOffset(spoolDir, plan.path, plan.cut, names);
          done.add(plan.path);
          report.deferredFiles += 1;
          continue;
        }
        unlinkSync(plan.path);
        done.add(plan.path);
        rmSync(offsetPath(plan.path), { force: true });
        report.removedFiles += 1;
      } catch (error) {
        // The file stays; its hooks are duplicates next time.
        logger?.error({ errName: (error as Error).name }, "spool file not removed");
      }
    }
    // A quarantine marker goes only once its line can no longer be read again.
    let cleared = false;
    for (const entry of batch) {
      if (done.has(entry.file) && quarantined.delete(entry.sourceEventId)) cleared = true;
    }
    if (cleared) writeRetry(spoolDir, retry, names);
  }

  if (hasActivity(report)) logger?.info({ ...report }, "spool replayed");
  return report;
}

function emptyReport(): SpoolReplayReport {
  return {
    mainFile: "absent",
    files: 0,
    hooks: 0,
    accepted: 0,
    duplicate: 0,
    conflict: 0,
    rejected: 0,
    ignored: 0,
    invalidLines: 0,
    oversized: 0,
    unreadableFiles: 0,
    poisoned: 0,
    removedFiles: 0,
    deferredFiles: 0,
    failed: false,
  };
}

function hasActivity(r: SpoolReplayReport): boolean {
  return (
    r.mainFile !== "absent" ||
    r.files > 0 ||
    r.unreadableFiles > 0 ||
    r.deferredFiles > 0 ||
    r.failed
  );
}

// --- Files ---------------------------------------------------------------------------------

/** Spool files to read, oldest modification first, then by name. */
function spoolFiles(dir: string, names: SpoolNames): string[] {
  const found: { name: string; mtime: number }[] = [];
  for (const name of readdirSync(dir)) {
    if (!names.spoolName.test(name) || name === names.poison) continue;
    const stats = lstatOrUndefined(join(dir, name));
    if (stats !== undefined) found.push({ name, mtime: stats.mtimeMs });
  }
  found.sort((a, b) => a.mtime - b.mtime || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  return found.map((f) => f.name);
}

/** What one run may still read; shared across files and updated as lines are taken. */
interface Budget {
  hooks: number;
  bytes: number;
  maxHooks: number;
  maxBytes: number;
}

function spent(b: Budget): boolean {
  return b.hooks >= b.maxHooks || b.bytes >= b.maxBytes;
}

/** Whether the next line fits; the first line of a run always does, so every run makes progress. */
function fits(b: Budget, lineBytes: number): boolean {
  if (b.hooks === 0 && b.bytes === 0) return true;
  return b.hooks < b.maxHooks && b.bytes + lineBytes <= b.maxBytes;
}

interface FileRead {
  entries: Entry[];
  invalid: number;
  oversized: number;
  cut: number | undefined;
}

/** Windows has no O_NOFOLLOW, so a link is looked for before the open. */
const isLink = (path: string) => lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink();

/**
 * Reads lines while the budget allows, charging it as it goes. Refuses (undefined) anything that
 * is not a regular file owned by this user, without following a symlink. A line
 * over MAX_SPOOL_LINE_BYTES is skipped without being held in memory.
 */
async function readSpoolFile(
  path: string,
  budget: Budget,
  start: number,
): Promise<FileRead | undefined> {
  let handle: FileHandle;
  try {
    if (isLink(path)) return undefined;
    handle = await open(path, constants.O_RDONLY | NOFOLLOW | NONBLOCK);
  } catch {
    return undefined;
  }
  try {
    const stats = await handle.stat();
    const uid = process.getuid?.();
    if (!stats.isFile() || (uid !== undefined && stats.uid !== uid)) return undefined;
    const out: FileRead = {
      entries: [],
      invalid: 0,
      oversized: 0,
      cut: undefined,
    };
    // An offset past the end belongs to some earlier file of the same name: read it all.
    const from = start <= stats.size ? start : 0;
    let parts: Buffer[] = [];
    let partBytes = 0;
    let overflow = false;
    let lineStart = from;
    let position = from;
    const buffer = Buffer.alloc(CHUNK);

    // Returns false to stop reading (budget spent).
    const finish = (end: number): boolean => {
      const lineBytes = end - lineStart;
      if (!fits(budget, lineBytes)) {
        out.cut = lineStart;
        return false;
      }
      budget.bytes += lineBytes;
      const before = out.entries.length;
      if (overflow) out.invalid += 1;
      else if (partBytes > 0) classify(Buffer.concat(parts, partBytes).toString("utf8"), out, path);
      budget.hooks += out.entries.length - before;
      parts = [];
      partBytes = 0;
      overflow = false;
      lineStart = end;
      return true;
    };

    for (;;) {
      const { bytesRead } = await handle.read(buffer, 0, CHUNK, position);
      if (bytesRead === 0) break;
      let from = 0;
      while (from < bytesRead) {
        const nl = buffer.indexOf(0x0a, from);
        const stop = nl === -1 || nl >= bytesRead ? bytesRead : nl;
        const piece = stop - from;
        if (!overflow) {
          if (partBytes + piece > MAX_SPOOL_LINE_BYTES) {
            overflow = true;
            parts = [];
            partBytes = 0;
          } else if (piece > 0) {
            parts.push(Buffer.from(buffer.subarray(from, stop)));
            partBytes += piece;
          }
        }
        if (stop === bytesRead) break;
        // A complete line ends at the newline (included in its byte count).
        if (!finish(position + nl + 1)) return out;
        from = nl + 1;
      }
      position += bytesRead;
    }
    // A last line with no newline: a shim killed mid-append. Read it like any other line.
    if (position > lineStart) finish(position);
    return out;
  } finally {
    await handle.close();
  }
}

/** Parses one line into an entry, an oversized marker, or an invalid line. */
function classify(text: string, out: FileRead, file: string): void {
  if (text.trim() === "") return;
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    out.invalid += 1;
    return;
  }
  const entry = spoolEntry(value);
  if (entry === "oversized") out.oversized += 1;
  else if (entry === undefined) out.invalid += 1;
  else out.entries.push({ ...entry, file });
}

/** The shim's line shape exactly; read with `Object.hasOwn`, unknown keys refused (L-18, L-29). */
function spoolEntry(value: unknown): Omit<Entry, "file"> | "oversized" | undefined {
  if (!isPlainRecord(value)) return undefined;
  if (!Object.keys(value).every((key) => LINE_KEYS.has(key))) return undefined;
  if (!Object.hasOwn(value, "sourceEventId") || !Object.hasOwn(value, "spooledAt"))
    return undefined;
  if (!Object.hasOwn(value, "payload")) return undefined;
  // The shim's lowercase UUID v4 only, as on the route (roborev 5161).
  if (!isShimSourceEventId(value.sourceEventId)) return undefined;
  const at = timestampSchema.safeParse(value.spooledAt);
  if (!at.success) return undefined;
  const hasSize = Object.hasOwn(value, "payloadBytesAtLeast");
  if (value.payload === null) {
    const size = value.payloadBytesAtLeast;
    return hasSize && typeof size === "number" && Number.isSafeInteger(size) && size > 0
      ? "oversized"
      : undefined;
  }
  if (hasSize || !isPlainRecord(value.payload)) return undefined;
  return { sourceEventId: value.sourceEventId, payload: value.payload, spooledAt: at.data };
}

/**
 * A partly read file keeps its place in `<file>.offset`: the byte offset of
 * the first unread line, written only after the hooks before it committed (a
 * crash before the write re-reads them as duplicates, never skips any).
 */
function offsetPath(path: string): string {
  return `${path}.offset`;
}

function readOffset(path: string): number {
  try {
    const at = offsetPath(path);
    if (!lstatSync(at).isFile()) return 0;
    const text = readFileSync(at, "utf8").trim();
    return /^\d{1,15}$/.test(text) ? Number(text) : 0;
  } catch {
    return 0;
  }
}

/** Written to a temporary and renamed, so the offset file is never torn. */
function writeOffset(dir: string, path: string, cut: number, names: SpoolNames): void {
  const tmp = join(dir, `${names.tempPrefix}offset-${randomUUID()}`);
  writeFileSync(tmp, `${cut}\n`, { mode: 0o600, flag: "wx" });
  renameSync(tmp, offsetPath(path));
}

// --- Poison hooks ---------------------------------------------------------------------------

/** The local-context field of each hook that has one (M11.10). Other hooks' `title` is not ours. */
const LOCAL_FIELDS: ReadonlyMap<unknown, "title" | "promptLine"> = new Map([
  ["SessionStart", "title"],
  ["UserPromptSubmit", "promptLine"],
]);

/** The hook with its local context reduced by `localLine` again: the poison file keeps it. */
function masked(payload: Record<string, unknown>): Record<string, unknown> {
  const field = LOCAL_FIELDS.get(payload.hook_event_name);
  if (field === undefined || !Object.hasOwn(payload, field)) return payload;
  const line = localLine(payload[field]);
  if (line !== undefined) return { ...payload, [field]: line };
  const { [field]: _withheld, ...rest } = payload;
  return rest;
}

/**
 * Appends the hook, re-serialized in the shim's line format, to the poison file
 * (0600, never through a symlink, only a regular file of this user's). False if
 * that fails, so the caller keeps the hook in the spool instead of dropping it.
 */
function quarantine(dir: string, entry: Entry, names: SpoolNames): boolean {
  const text = `{"payload":${JSON.stringify(masked(entry.payload))},"sourceEventId":${JSON.stringify(entry.sourceEventId)},"spooledAt":${JSON.stringify(entry.spooledAt)}}\n`;
  let fd: number | undefined;
  try {
    if (isLink(join(dir, names.poison))) return false;
    fd = openSync(
      join(dir, names.poison),
      constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | NOFOLLOW | NONBLOCK,
      0o600,
    );
    const stats = fstatSync(fd);
    const uid = process.getuid?.();
    if (!stats.isFile() || (uid !== undefined && stats.uid !== uid)) return false;
    // writeFileSync on a descriptor loops until every byte is written.
    writeFileSync(fd, text);
    return true;
  } catch {
    return false;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

interface RetryState {
  attempts: Map<string, number>;
  quarantined: Set<string>;
}

/** The retry state; anything unreadable or malformed counts as none (L-18, L-39). */
function readRetry(dir: string, names: SpoolNames): RetryState {
  const state: RetryState = { attempts: new Map(), quarantined: new Set() };
  try {
    const path = join(dir, names.attempts);
    if (!lstatSync(path).isFile()) return state;
    const value: unknown = JSON.parse(readFileSync(path, "utf8"));
    if (!isPlainRecord(value)) return state;
    const attempts = Object.hasOwn(value, "attempts") ? value.attempts : undefined;
    if (isPlainRecord(attempts)) {
      for (const key of Object.keys(attempts)) {
        const n = attempts[key];
        if (isShimSourceEventId(key) && typeof n === "number" && Number.isSafeInteger(n) && n > 0) {
          state.attempts.set(key, n);
        }
      }
    }
    const quarantined = Object.hasOwn(value, "quarantined") ? value.quarantined : undefined;
    if (Array.isArray(quarantined)) {
      for (const id of quarantined) if (isShimSourceEventId(id)) state.quarantined.add(id);
    }
  } catch {
    // No file yet, or a torn one: start counting again.
  }
  return state;
}

/** Written to a temporary and renamed; removed when nothing is pending. */
function writeRetry(dir: string, state: RetryState, names: SpoolNames): void {
  const path = join(dir, names.attempts);
  try {
    if (state.attempts.size === 0 && state.quarantined.size === 0) {
      rmSync(path, { force: true });
      return;
    }
    const body = {
      attempts: Object.fromEntries(state.attempts),
      quarantined: [...state.quarantined],
    };
    const tmp = join(dir, `${names.tempPrefix}attempts-${randomUUID()}`);
    writeFileSync(tmp, `${JSON.stringify(body)}\n`, { mode: 0o600, flag: "wx" });
    renameSync(tmp, path);
  } catch {
    // Counting restarts; a poison hook then takes a few more runs to be quarantined.
  }
}

// --- The shim's lock (mkdir protocol, claude-code-shim.sh header) --------------------------

/** Renames the main file (`claude-code.jsonl`) aside under the lock, so new shim writes start a fresh file. */
async function claimMain(
  dir: string,
  waitMs: number,
  now: () => number,
  names: SpoolNames,
): Promise<SpoolReplayReport["mainFile"]> {
  const main = join(dir, names.main);
  if (lstatOrUndefined(main) === undefined) return "absent";
  const lock = join(dir, names.lock);
  const deadline = now() + waitMs;
  for (;;) {
    if (takeLock(lock)) break;
    if (breakStaleLock(dir, now(), names) && takeLock(lock)) break;
    if (now() >= deadline) return "busy";
    await new Promise((resolve) => setTimeout(resolve, NAP_MS));
  }
  try {
    const stats = lstatOrUndefined(main);
    // A symlink or other odd entry is never renamed into the replay set.
    if (stats === undefined || !stats.isFile()) return "absent";
    renameSync(main, join(dir, `${names.replayPrefix}${randomUUID()}.jsonl`));
    return "claimed";
  } finally {
    releaseLock(lock);
  }
}

function takeLock(lock: string): boolean {
  try {
    mkdirSync(lock, { mode: 0o700 });
  } catch {
    return false;
  }
  return claimPid(lock);
}

/**
 * Held only once our pid file is created exclusively, as the shim takes it (M7.32): a
 * shim whose mkdir(1) is not atomic (uutils coreutils 0.8.0, Ubuntu 26.04) can report
 * success for the directory we just made and create its pid file first; then it holds.
 * A directory left without a pid (another failure) is judged by age, like a shim killed
 * before writing its PID.
 */
function claimPid(dir: string): boolean {
  try {
    writeFileSync(join(dir, "pid"), `${process.pid}\n`, { mode: 0o600, flag: "wx" });
    return true;
  } catch {
    return false;
  }
}

/** Removes a lock directory we hold: our pid file, then the directory only if it is empty. */
function dropDir(dir: string): void {
  try {
    unlinkSync(join(dir, "pid"));
  } catch {
    // Already gone.
  }
  try {
    rmdirSync(dir);
  } catch {
    // A shim claimed it after our pid went (it holds it now), or left for the stale check.
  }
}

function releaseLock(lock: string): void {
  if (lockOwner(lock) === String(process.pid)) dropDir(lock);
}

function lockOwner(lock: string): string {
  try {
    const path = join(lock, "pid");
    if (!lstatSync(path).isFile()) return "";
    return readFileSync(path, "utf8").trim();
  } catch {
    return "";
  }
}

/**
 * The shim's rule: a lock is stale when its PID is not running, or when it has
 * no PID and is older than STALE_MS; a lock with a running PID is never broken.
 * Serialized by the break lock, so the lock judged is the lock moved.
 */
function breakStaleLock(dir: string, nowMs: number, names: SpoolNames): boolean {
  const lock = join(dir, names.lock);
  const breaker = join(dir, names.breaker);
  try {
    mkdirSync(breaker, { mode: 0o700 });
  } catch {
    return false;
  }
  // The break lock is pid-owned like the lock: one a shim claimed first is not ours.
  if (!claimPid(breaker)) return false;
  try {
    const stats = lstatOrUndefined(lock);
    if (stats === undefined || !stats.isDirectory()) return false;
    const owner = lockOwner(lock);
    const stale = /^[1-9]\d{0,9}$/.test(owner)
      ? !running(Number(owner))
      : owner === "" && nowMs - stats.mtimeMs > STALE_MS;
    if (!stale) return false;
    // Re-read right before moving: a live process may have taken the lock since.
    const again = lockOwner(lock);
    if (again !== owner || (again !== "" && running(Number(again)))) return false;
    const aside = join(dir, `${names.tempPrefix}stale-${randomUUID()}`);
    renameSync(lock, aside);
    rmSync(aside, { recursive: true, force: true });
    return true;
  } catch {
    return false;
  } finally {
    dropDir(breaker);
  }
}

/** `kill -0`, as the shim checks it: any failure means not running. */
function running(pid: number): boolean {
  if (!Number.isSafeInteger(pid) || pid <= 0 || pid > 0x7fffffff) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/**
 * Removes what killed shims leave: a break lock (held for milliseconds, so one
 * older than STALE_MS has no live holder, and no one else can remove or replace
 * it meanwhile) and temporaries or set-aside locks older than STALE_MS.
 */
function clearStale(dir: string, nowMs: number, names: SpoolNames): void {
  for (const name of readdirSync(dir)) {
    // An offset whose spool file is gone (a crash between the two deletes).
    if (names.offsetName.test(name)) {
      if (lstatOrUndefined(join(dir, name.slice(0, -".offset".length))) === undefined) {
        rmSync(join(dir, name), { force: true });
      }
      continue;
    }
    if (name !== names.breaker && !name.startsWith(names.tempPrefix)) continue;
    const path = join(dir, name);
    const stats = lstatOrUndefined(path);
    if (stats === undefined || nowMs - stats.mtimeMs <= STALE_MS) continue;
    try {
      // rmSync removes a symlink itself, never its target.
      rmSync(path, { recursive: true, force: true });
    } catch {
      // Tried again next start.
    }
  }
}

function lstatOrUndefined(path: string) {
  try {
    return lstatSync(path);
  } catch {
    return undefined;
  }
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export interface DrainOptions extends SpoolReplayOptions {
  /** Pause between runs, so live requests are served in between. */
  pauseMs?: number;
  signal?: AbortSignal;
}

/** Default pause between drain runs. */
export const DEFAULT_DRAIN_PAUSE_MS = 250;

/** Runs in a row that make no progress before a drain gives up until the next start. */
export const MAX_IDLE_DRAIN_RUNS = 5;

/**
 * Runs `replaySpool` until nothing is left (no deferred file and the main file
 * not left busy), a run fails, `signal` aborts, or MAX_IDLE_DRAIN_RUNS runs in a
 * row make no progress (a lock held by a live process that never lets go): for
 * after listen, so a huge spool is worked off in bounded runs instead of
 * holding the start. Returns the summed counts.
 */
export async function drainSpool(options: DrainOptions): Promise<SpoolReplayReport> {
  const total = emptyReport();
  let idle = 0;
  for (;;) {
    if (options.signal?.aborted === true) return total;
    const run = await replaySpool(options);
    addReport(total, run);
    const left = run.deferredFiles > 0 || run.mainFile === "busy";
    idle = run.hooks > 0 || run.removedFiles > 0 ? 0 : idle + 1;
    if (run.failed || !left || idle >= MAX_IDLE_DRAIN_RUNS) return total;
    await new Promise((resolve) => setTimeout(resolve, options.pauseMs ?? DEFAULT_DRAIN_PAUSE_MS));
  }
}

function addReport(total: SpoolReplayReport, run: SpoolReplayReport): void {
  // The latest run that saw a main file decides: "busy" means it is still waiting.
  if (run.mainFile !== "absent") total.mainFile = run.mainFile;
  for (const key of COUNT_KEYS) total[key] += run[key];
  total.deferredFiles = run.deferredFiles;
  total.failed = total.failed || run.failed;
}

const COUNT_KEYS = [
  "files",
  "hooks",
  "accepted",
  "duplicate",
  "conflict",
  "rejected",
  "ignored",
  "invalidLines",
  "oversized",
  "unreadableFiles",
  "poisoned",
  "removedFiles",
] as const;
