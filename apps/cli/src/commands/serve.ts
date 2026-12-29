import { randomBytes } from "node:crypto";
import {
  chmodSync,
  closeSync,
  constants,
  lstatSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  PAIRING_CODE_TTL_MS,
  type PairingRecords,
  PairingStore,
} from "@taskville/engine/src/auth/pairing.ts";
import { wirePermissionBridge } from "@taskville/engine/src/bridge/wire.ts";
import { loadConfig } from "@taskville/engine/src/config/config.ts";
import { ensureHome, ensurePrivateDir } from "@taskville/engine/src/config/home.ts";
import { makeFolder, openPrivateHome } from "@taskville/engine/src/config/private-files.ts";
import { replaceFile } from "@taskville/engine/src/config/replace-file.ts";
import { resolveWebDir } from "@taskville/engine/src/config/web-dir.ts";
import { type EvidenceStore, openEvidenceStore } from "@taskville/engine/src/evidence/index.ts";
import { registerFeedRoutes } from "@taskville/engine/src/feed/index.ts";
import { createApp } from "@taskville/engine/src/http/app.ts";
import { LOOPBACK_ADDRESS, startServer } from "@taskville/engine/src/http/server.ts";
import { gitImporter } from "@taskville/engine/src/importers/git/index.ts";
import { ImportJobs, registerImportRoutes } from "@taskville/engine/src/importers/index.ts";
import { createTranscriptImporter } from "@taskville/engine/src/importers/transcripts/index.ts";
import {
  createProject,
  ProjectInputError,
  registerProjectRoutes,
} from "@taskville/engine/src/projects/index.ts";
import { loadRelease } from "@taskville/engine/src/release/index.ts";
import {
  ClaudeCodeSource,
  drainSpool,
  mapClaudeCodeHook,
  registerClaudeCodeRoutes,
  replaySpool,
} from "@taskville/engine/src/sources/claude-code/index.ts";
import {
  CodexSource,
  drainCodexSpool,
  registerCodexRoutes,
  replayCodexSpool,
} from "@taskville/engine/src/sources/codex/index.ts";
import { GitWatcher } from "@taskville/engine/src/sources/git/index.ts";
import { registerOtlpRoutes } from "@taskville/engine/src/sources/otlp/index.ts";
import { bootEngine, type Engine } from "@taskville/engine/src/stream/index.ts";
import pino from "pino";
import packageJson from "../../package.json" with { type: "json" };
import type { Io, KeyInput } from "../context.ts";
import { type Context, homeUnusable, parseCommand } from "../context.ts";
import { openingDatabase } from "../database.ts";
import { CliError, EXIT } from "../errors.ts";
import { PACKAGE_ROOT } from "../package-root.ts";
import { liveEngine, RUNTIME_FILE, type RuntimeInfo } from "../runtime-info.ts";
import { sharing } from "../watch/state.ts";

const USAGE = "taskville serve --headless [--port N] [--verbose] [--home <dir>]";

/** Where `release.json` lives (M7.26): the CLI package root. */
export const RELEASE_DIR = PACKAGE_ROOT;

/**
 * `taskville serve --headless`: runs the engine in the foreground on 127.0.0.1 only (contracts/
 * cli.md). Creates the home, tokens, database, and Unsorted project on first run; registers the
 * config file's projects when absent (decision #110 default; the file is never edited); rebuilds
 * stale projections, expires open requests, and replays the telemetry spool (bounded; any rest
 * is drained after listening) before listening; prints the one-time pairing URL.
 *
 * Pairing (M2.12; decisions #113, #163, #174 defaults):
 * - Paired browsers are persisted as SHA-256 digests in the `pairings` table, so a paired page
 *   survives a restart against the same home; `taskville unpair` clears them. Codes are never
 *   persisted.
 * - On a terminal, pressing `p` prints a fresh one-time link, valid for 10 minutes, to this
 *   terminal only. No HTTP route, IPC, or signal mints a code. At most one code per second, at
 *   most five outstanding (the oldest is dropped past that); earlier codes keep working until
 *   used or expired. Raw mode turns Ctrl-C into a byte, which stops the engine like SIGINT; the
 *   terminal is restored on every exit path.
 * - Without a terminal (stdin not a TTY), the one link at startup is all; a new one needs a
 *   restart, and `serve` says so.
 */
export async function serve(io: Io, args: string[]): Promise<number> {
  const { values, context } = parseCommand(
    io,
    args,
    { headless: { type: "boolean" }, port: { type: "string" }, verbose: { type: "boolean" } },
    USAGE,
  );
  const port = values.port === undefined ? undefined : parsePort(values.port as string);
  return runEngine(context, port, {
    command: "serve",
    open: false,
    verbose: values.verbose === true,
  });
}

export function parsePort(text: string, usage: string = USAGE): number {
  const port = Number(text);
  if (!/^\d+$/.test(text) || port < 1 || port > 65535) {
    throw new CliError(
      EXIT.failure,
      `--port must be a whole number from 1 to 65535\nUsage: ${usage}`,
    );
  }
  return port;
}

/** Keypress codes: at most one per second, however many keys arrive. */
export const PAIRING_KEY_INTERVAL_MS = 1000;
/** Unexpired, unused codes `serve` keeps at once; past this the oldest stops working. */
export const MAX_OUTSTANDING_CODES = 5;

/** Where JSON log lines go: `<home>/logs/engine.log` (private) and/or stderr. */
export interface LogRouting {
  file: boolean;
  stderr: boolean;
}

/** An `engine.log` over this size is moved to `engine.log.1` when the next engine starts. */
const LOG_ROTATE_BYTES = 10 * 1024 * 1024;
/** Append, create, never follow a symlink at the path (ELOOP). */
const LOG_FLAGS =
  constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | constants.O_NOFOLLOW;

/** Appends to the log without following a symlink at `path`. */
function appendLog(path: string, text: string): void {
  const fd = openSync(path, LOG_FLAGS, 0o600);
  try {
    writeSync(fd, text);
  } finally {
    closeSync(fd);
  }
}

function rotateLog(path: string): void {
  try {
    const stat = lstatSync(path);
    if (stat.isFile() && stat.size > LOG_ROTATE_BYTES) renameSync(path, `${path}.1`);
  } catch {
    // Absent: nothing to rotate.
  }
}

function logDestination(io: Io, home: string, logging: LogRouting) {
  let logFile: string | undefined;
  if (logging.file) {
    const dir = join(home, "logs");
    ensurePrivateDir(dir);
    logFile = join(dir, "engine.log");
    rotateLog(logFile);
    appendLog(logFile, "");
    chmodSync(logFile, 0o600);
  }
  return {
    write: (line: string) => {
      if (logFile !== undefined) appendLog(logFile, line);
      if (logging.stderr) io.stderr(line);
    },
  };
}

/** How `runEngine` behaves for `serve` and `start`. */
export interface EngineMode {
  command: "serve" | "start";
  /** Open the pairing link in the browser (start, on a terminal). */
  open: boolean;
  verbose: boolean;
}

const LOCK_FILE = "engine.lock";
/** How long a start waits for another start's lock before giving up. */
const LOCK_WAIT_MS = 10_000;
/** An unparsable lock younger than this may still be mid-write by its owner. */
const LOCK_UNPARSABLE_GRACE_MS = 3000;

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM means the process exists but is not ours.
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/**
 * Takes `<home>/engine.lock` (O_EXCL, 0600, the pid as text), waiting a bounded time for a live
 * holder and taking over one whose pid is dead. O_EXCL never follows a symlink at the path. A
 * stale lock is renamed aside first (only one taker's rename succeeds) and checked before it is
 * dropped, so a lock another start just created is never removed. A non-regular file at the path
 * fails at once. Every retry awaits. Returns an idempotent release.
 */
const RECLAIM_GRACE_MS = 5000;

/**
 * Writes this process's number into a lock just created, and closes it. Where that fails the lock
 * goes again: one without a number would stand in the way of the next try.
 */
function writePid(fd: number, path: string): void {
  try {
    writeFileSync(fd, `${process.pid}`);
  } catch (error) {
    rmSync(path, { force: true });
    // A write to an open file names no path.
    throw Object.assign(error as Error, { path });
  } finally {
    closeSync(fd);
  }
}

/**
 * Removes `path` if it still holds exactly `seen` (a lock judged stale), while holding
 * `<path>.reclaim`. Returns true to retry at once, false when another live taker holds the mutex.
 * A reclaim file is cleared only when its pid is dead (or it has no pid and is old).
 */
async function reclaimStale(
  path: string,
  seen: string,
  alive: (pid: number) => boolean,
): Promise<boolean> {
  const mutex = `${path}.reclaim`;
  let fd: number;
  try {
    fd = openSync(mutex, "wx", 0o600);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") {
      throw new CliError(EXIT.failure, `Cannot create ${mutex}; check its permissions and retry.`);
    }
    let stat: ReturnType<typeof lstatSync>;
    let text: string;
    try {
      stat = lstatSync(mutex);
      if (!stat.isFile()) {
        throw new CliError(EXIT.failure, `${mutex} is not a regular file; remove it and retry.`);
      }
      text = readFileSync(mutex, "utf8");
    } catch (error) {
      if (error instanceof CliError) throw error;
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return true;
      throw new CliError(EXIT.failure, `Cannot read ${mutex}; check its permissions and retry.`);
    }
    // Cleared only when its holder is gone: a dead pid, or no pid written long ago (a crash
    // between create and write). A live holder is never preempted, however slow (roborev 7045).
    const pid = Number(text.trim());
    const gone =
      Number.isInteger(pid) && pid > 0 ? !alive(pid) : Date.now() - stat.mtimeMs > RECLAIM_GRACE_MS;
    if (gone) {
      rmSync(mutex, { force: true });
      return true;
    }
    return false;
  }
  writePid(fd, mutex);
  try {
    let now: string | undefined;
    try {
      now = readFileSync(path, "utf8");
    } catch {
      now = undefined;
    }
    if (now === seen) rmSync(path, { force: true });
  } finally {
    rmSync(mutex, { force: true });
  }
  await new Promise((resolve) => setTimeout(resolve, 0));
  return true;
}

export async function acquireLock(
  home: string,
  // `file`: another lock of the same kind, `watch.lock` (M12.05).
  // `attempt` comes before each try, and what it throws ends the wait.
  deps: {
    pidAlive?: (pid: number) => boolean;
    waitMs?: number;
    file?: string;
    attempt?: () => void;
  } = {},
): Promise<() => void> {
  const alive = deps.pidAlive ?? pidAlive;
  const path = join(home, deps.file ?? LOCK_FILE);
  deps.attempt?.();
  // First on the way of a start: what makes the home here takes the handed-down list off it.
  makeFolder(home);
  const deadline = Date.now() + (deps.waitMs ?? LOCK_WAIT_MS);
  for (;;) {
    deps.attempt?.();
    try {
      writePid(openSync(path, "wx", 0o600), path);
      let held = true;
      return () => {
        if (!held) return;
        held = false;
        try {
          if (readFileSync(path, "utf8").trim() === `${process.pid}`) unlinkSync(path);
        } catch {
          // Already gone.
        }
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
    let seen: string | undefined;
    try {
      const stat = lstatSync(path);
      if (!stat.isFile()) {
        throw new CliError(EXIT.failure, `${path} is not a regular file; remove it and retry.`);
      }
      seen = readFileSync(path, "utf8");
      const pid = Number(seen.trim());
      const stale =
        Number.isInteger(pid) && pid > 0
          ? !alive(pid)
          : Date.now() - stat.mtimeMs > LOCK_UNPARSABLE_GRACE_MS;
      if (!stale) seen = undefined;
    } catch (error) {
      if (error instanceof CliError) throw error;
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        throw new CliError(EXIT.failure, `Cannot read ${path}; check its permissions and retry.`);
      }
      // Released between our create attempt and the read: try again after a turn.
      await new Promise((resolve) => setTimeout(resolve, 0));
      continue;
    }
    if (seen !== undefined) {
      // Reclaiming a stale lock is serialized by a second O_EXCL file, so no taker ever moves or
      // deletes a lock that another taker has just created (roborev 7034).
      if (await reclaimStale(path, seen, alive)) continue;
      // Another taker is reclaiming: wait for it like any held lock, within the deadline.
    }
    if (Date.now() > deadline) {
      throw new CliError(EXIT.failure, `Another taskville start holds ${path}; try again shortly.`);
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

export function writeRuntimeInfo(
  home: string,
  url: string,
  startedAt: Date,
  keyListener: boolean,
  proof: string,
): void {
  const info: RuntimeInfo = {
    url,
    pid: process.pid,
    startedAt: startedAt.toISOString(),
    keyListener,
    // Last: the shell shims read url and pid from this one line.
    proof,
  };
  const path = join(home, RUNTIME_FILE);
  const temp = `${path}.${process.pid}.tmp`;
  writeFileSync(temp, `${JSON.stringify(info)}\n`, { mode: 0o600 });
  replaceFile(temp, path);
}

function removeRuntimeInfo(home: string): void {
  const path = join(home, RUNTIME_FILE);
  try {
    if ((JSON.parse(readFileSync(path, "utf8")) as RuntimeInfo).pid === process.pid) rmSync(path);
  } catch {
    // Absent or not ours: nothing to remove.
  }
}

/** What `composeServe` builds, before anything listens. */
export interface ServeParts {
  app: ReturnType<typeof createApp>;
  pairing: PairingStore;
  port: number;
  /** This start's key, for `engine.json`: `/health` proves it (contracts/http-api.md). */
  proof: string;
  gitWatcher: GitWatcher;
  /** The Claude Code source and spool folder, for the spool replay (M2.07). */
  spool: Parameters<typeof replaySpool>[0];
  /** The Codex source and the same spool folder, for the Codex spool replay (A1.02). */
  codexSpool: Parameters<typeof replayCodexSpool>[0];
  /** Stops the Git watcher and closes the databases. */
  close(): Promise<void>;
}

/**
 * The persisted pairing records arrive with storage, which `bootEngine` opens after `createApp`
 * needs the `PairingStore`. Nothing can pair before the server listens, which is after boot.
 */
class DeferredPairingRecords implements PairingRecords {
  #target: PairingRecords | undefined;

  attach(target: PairingRecords): void {
    this.#target = target;
  }

  list(): readonly string[] {
    return this.#target?.list() ?? [];
  }

  add(secretHash: string): void {
    if (this.#target === undefined) throw new Error("pairing records used before storage opened");
    this.#target.add(secretHash);
  }

  clear(): number {
    return this.#target?.clear() ?? 0;
  }
}

/**
 * Builds the engine for `serve` without listening: home, config, app with its security
 * middleware, storage, every route, the evidence store, and the Git watcher (not started).
 * Exported so the route table can be tested.
 */
export function composeServe(
  io: Io,
  home: string,
  portFlag: number | undefined,
  logging: LogRouting = { file: false, stderr: true },
  options: { releaseDir?: string } = {},
): ServeParts {
  const now = io.now ?? (() => new Date());
  let engine: Engine | undefined;
  let evidence: EvidenceStore | undefined;
  let gitWatcher: GitWatcher | undefined;
  let imports: ImportJobs | undefined;
  let wired: ReturnType<typeof wirePermissionBridge> | undefined;
  const close = async () => {
    // First, so no held hook response keeps the server from closing.
    wired?.close();
    await gitWatcher?.stop();
    // Aborts running imports (they end cancelled) before the database closes under them.
    await imports?.close();
    engine?.close();
    evidence?.close();
  };
  try {
    const prepared = ensureHome(home);
    const logger = pino({ level: "info" }, logDestination(io, home, logging));
    const { config, warnings } = loadConfig({ home, port: portFlag });
    for (const warning of warnings) io.stderr(`warning: ${warning}\n`);
    const web = resolveWebDir(io.env);
    if (web.dir === undefined) {
      io.stderr(
        `warning: the web client is not built (no index.html in ${web.missing}); run pnpm --filter @taskville/web build\n`,
      );
    }
    const records = new DeferredPairingRecords();
    const pairing = new PairingStore({ records, maxPendingCodes: MAX_OUTSTANDING_CODES });
    const proof = randomBytes(32).toString("base64url");
    const app = createApp({
      port: config.port,
      proof,
      cliToken: prepared.cliToken,
      bridgeToken: prepared.bridgeToken,
      pairing,
      logger,
      ...(web.dir === undefined ? {} : { staticDir: web.dir }),
      version: packageJson.version,
      release: loadRelease({
        dir: options.releaseDir ?? RELEASE_DIR,
        version: packageJson.version,
        logger,
      }),
      health: () => engine?.health() ?? { db: "error", walMode: false },
      sharing: () => sharing(home),
    });
    const main = <T>(open: () => T) =>
      openingDatabase(home, "main", open, (why) => new CliError(EXIT.failure, `${CANNOT}: ${why}`));
    engine = main(() => bootEngine({ app, dbPath: prepared.paths.db, logger, now, pairing }));
    // Starting reads only some of the tables: the others are read now, not at their first use.
    const { storage } = engine;
    main(() => storage.readEveryTable());
    // Persisted pairings (#113 default): digests in the `pairings` table.
    records.attach(engine.storage.pairingRecords());
    const onCreated = engine.announceProject;
    registerProjectRoutes(app, { storage: engine.storage, now, onCreated });
    // Claude Code telemetry (M2.02, M2.03, M2.06): hooks from the shim, tool bodies to evidence.db.
    evidence = openingDatabase(
      home,
      "evidence",
      () => openEvidenceStore(prepared.paths.evidenceDb, { now, logger }),
      (why) => new CliError(EXIT.failure, `${CANNOT}: ${why}`),
    );
    // The permission bridge and the command service (M4.04): held hook responses, the commands
    // that answer them, and live PostToolUse telemetry closing a request answered in the terminal or
    // by a turn boundary after its hold was released.
    wired = wirePermissionBridge({ app, engine, config, logger, now });
    const claudeCode = new ClaudeCodeSource({
      pipeline: engine.pipeline,
      storage: engine.storage,
      mapper: mapClaudeCodeHook,
      evidence,
      logger,
      now,
      onReceipt: wired.hookReceived,
    });
    registerClaudeCodeRoutes(app, claudeCode, { observeHook: wired.observeHook });
    // Codex telemetry (A1.02): hooks from the Codex shim, and its PermissionRequest hook reaches
    // the bridge route `wirePermissionBridge` registered. Accepted hooks also reach the bridge.
    const codex = new CodexSource({
      pipeline: engine.pipeline,
      storage: engine.storage,
      logger,
      now,
      onReceipt: wired.hookReceived,
    });
    registerCodexRoutes(app, codex, { observeHook: wired.observeCodexHook });
    // Optional OpenTelemetry receiver (M5.12): tokens and cost, persisted (M5.29).
    registerOtlpRoutes(app, { logger, storage: engine.storage });
    // Agent feed, crew, and evidence reads (M5.01): the stream cap and shutdown are the engine's.
    registerFeedRoutes(app, {
      storage: engine.storage,
      hub: engine.hub,
      pairing,
      evidence,
      now,
      queueLimit: engine.queueLimit,
      maxStreams: engine.maxStreams,
      drainTimeoutMs: engine.drainTimeoutMs,
    });
    // Archive imports (M8.06): the Git (M8.01) and transcript (M8.02) importers. The transcript
    // importer reads CLAUDE_CONFIG_DIR or $HOME/.claude from this process's environment.
    imports = new ImportJobs({
      storage: engine.storage,
      importers: [gitImporter, createTranscriptImporter()],
      evidence,
      now,
      logger,
    });
    registerImportRoutes(app, imports);
    for (const project of config.projects) {
      try {
        if (createProject(engine.storage, project, { now, onCreated })) {
          logger.info({ project: project.id }, "project registered from the config file");
        }
      } catch (error) {
        if (!(error instanceof ProjectInputError)) throw error;
        throw new CliError(EXIT.failure, `Config file project "${project.id}": ${error.message}`);
      }
    }
    // Live Git watcher (ARCHITECTURE.md 8.2): read-only, over every project's roots, through the
    // same ingest pipeline as producers.
    const pipeline = engine.pipeline;
    gitWatcher = new GitWatcher({
      storage: engine.storage,
      ingest: (events) => pipeline.ingest(events),
      now,
      logger,
    });
    const spool = { spoolDir: prepared.paths.spoolDir, source: claudeCode, logger };
    const codexSpool = { spoolDir: prepared.paths.spoolDir, source: codex, logger };
    return { app, pairing, port: config.port, proof, gitWatcher, spool, codexSpool, close };
  } catch (error) {
    void close();
    throw error;
  }
}

const CANNOT = "Cannot start the engine";

/** The last words of an engine that was asked to stop; the desktop app reads them. */
function stopped(io: Context["io"]): number {
  io.stdout("Taskville engine stopped\n");
  return EXIT.ok;
}

/**
 * The engine in the foreground, for `serve` and `start`. On a terminal (stdout is a TTY) the
 * console carries a short banner and plain sentences, and the JSON log lines go to
 * `<home>/logs/engine.log`; `--verbose` echoes them to stderr too. `start` always keeps the file.
 * `<home>/engine.json` is written once listening and removed on a clean stop; a live engine
 * recorded there is reported instead of starting a second one. `prepare` runs after that check
 * and before anything is created (`start` builds the web client there). Asked to stop by then, it
 * gives up the lock and goes no further.
 */
export async function runEngine(
  context: Context,
  portFlag: number | undefined,
  mode: EngineMode,
  prepare?: () => Promise<void>,
): Promise<number> {
  const { io, home } = context;
  // On Windows, before anything is written there or built: the lock would otherwise create the
  // home without its access list.
  const refusal = openPrivateHome(home, { platform: io.platform });
  if (refusal !== undefined) throw new CliError(EXIT.failure, refusal);
  // A folder that cannot be made or used is said in a sentence, whatever first failed on it.
  const named = (error: unknown): unknown => {
    const unusable = homeUnusable(home, error);
    return unusable === undefined ? error : new CliError(EXIT.failure, `${CANNOT}: ${unusable}.`);
  };
  const release = await acquireLock(home).catch((error: unknown) => {
    throw named(error);
  });
  try {
    const running = await liveEngine(home);
    if (running !== undefined && "refused" in running) {
      throw new CliError(EXIT.failure, running.refused);
    }
    if (running !== undefined) {
      io.stdout(
        `Taskville is already running at ${running.origin}\n${
          running.keyListener === true
            ? "For a new pairing link, press p in that engine's terminal."
            : running.keyListener === false
              ? "For a new pairing link, restart it."
              : // An engine started before engine.json recorded this: it is not known.
                "For a new pairing link, press p in that engine's terminal if it has one, or restart it."
        }\n`,
      );
      release();
      return EXIT.ok;
    }
    await prepare?.();
  } catch (error) {
    release();
    // A build that was ended for the stop is no failure.
    if (io.signal?.aborted) return stopped(io);
    throw named(error);
  }
  if (io.signal?.aborted) {
    release();
    return stopped(io);
  }
  const now = io.now ?? (() => new Date());
  const quiet = io.stdoutIsTTY === true;
  const logging: LogRouting = {
    file: mode.command === "start" || quiet,
    stderr: !quiet || mode.verbose,
  };
  let wroteRuntime = false;
  let removePage: () => void = () => {};
  let parts: ServeParts | undefined;
  let server: Awaited<ReturnType<typeof startServer>> | undefined;
  let keys: { restore: () => void } | undefined;
  const stopDrain = new AbortController();
  let draining: Promise<unknown> = Promise.resolve();
  try {
    parts = composeServe(io, home, portFlag, logging);
    sweepRunDir(home, Date.now()); // file mtimes are real time, not the injected clock
    const { pairing, spool, codexSpool } = parts;
    // Spooled telemetry (M2.07), after the config projects so their roots route it: one bounded
    // run before listening, the rest worked off in bounded runs afterwards.
    const first = await replaySpool(spool);
    const codexFirst = await replayCodexSpool(codexSpool);
    try {
      server = await startServer({ app: parts.app, port: parts.port });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EADDRINUSE") throw error;
      throw new CliError(
        EXIT.failure,
        `Port ${parts.port} is already in use by another program; pick a free one with --port.`,
      );
    }
    parts.gitWatcher.start();
    if (!first.failed && (first.deferredFiles > 0 || first.mainFile === "busy")) {
      draining = drainSpool({ ...spool, signal: stopDrain.signal }).catch((error: unknown) => {
        spool.logger?.error({ errName: (error as Error).name }, "spool drain failed");
      });
    }
    if (!codexFirst.failed && (codexFirst.deferredFiles > 0 || codexFirst.mainFile === "busy")) {
      const claudeDrain = draining;
      draining = drainCodexSpool({ ...codexSpool, signal: stopDrain.signal })
        .catch((error: unknown) => {
          codexSpool.logger?.error({ errName: (error as Error).name }, "codex spool drain failed");
        })
        .then(() => claudeDrain);
    }
    const base = `http://${LOOPBACK_ADDRESS}:${server.port}`;
    io.stdout(`Taskville engine listening on ${base} (home ${home})\n`);
    const minutes = PAIRING_CODE_TTL_MS / 60_000;
    // The code is printed to this terminal only, never logged.
    const linkText = (url: string) =>
      `Pair a browser (one-time link, valid for ${minutes} minutes): ${url}\n`;
    // `keys=1` tells the web app that pressing p in this terminal can issue a new link.
    let keysFlag = "";
    const pairLink = () => `${base}/#pair=${pairing.issueCode()}${keysFlag}`;
    const printLink = () => io.stdout(linkText(pairLink()));
    let interrupt: () => void = () => {};
    const interrupted = new Promise<void>((resolve) => {
      interrupt = resolve;
    });
    let lastKeyCode = Number.NEGATIVE_INFINITY;
    keys = listenForKeys(io.stdin, {
      pair: () => {
        const t = now().getTime();
        // A clock that went back does not lock the key out.
        if (t - lastKeyCode < PAIRING_KEY_INTERVAL_MS && t >= lastKeyCode) return;
        lastKeyCode = t;
        printLink();
      },
      interrupt: () => interrupt(),
    });
    keysFlag = keys !== undefined ? "&keys=1" : "";
    writeRuntimeInfo(home, base, now(), keys !== undefined, parts.proof);
    wroteRuntime = true;
    release();
    const firstLink = pairLink();
    const darwin = (io.platform ?? process.platform) === "darwin";
    // Off macOS the opener gets a 0600 redirect page, never the code: argv is visible to other
    // local users. On macOS the real opener passes the http link to osascript on stdin instead.
    const page =
      mode.open && quiet && io.openUrl !== undefined && !darwin
        ? writeRedirectPage(home, firstLink)
        : undefined;
    if (page !== undefined && io.openUrl !== undefined) {
      removePage = page.remove;
      await io.openUrl(pathToFileURL(page.path).href).then(
        () => {
          io.stdout("Opened your browser to pair it.\n");
          io.stdout(`If no browser opened, open this link:\n${firstLink}\n`);
          if (io.scheduleCleanup !== undefined)
            io.scheduleCleanup(page.remove, PAIRING_CODE_TTL_MS);
          else setTimeout(page.remove, REDIRECT_PAGE_TTL_MS).unref();
        },
        () => {
          page.remove();
          if ((io.platform ?? process.platform) === "win32") {
            io.stdout("Taskville could not start your browser; open the link yourself.\n");
          }
          io.stdout(linkText(firstLink));
        },
      );
    } else if (mode.open && quiet && io.openUrl !== undefined && darwin) {
      await io.openUrl(firstLink).then(
        () => {
          io.stdout("Opened your browser to pair it.\n");
          io.stdout(`If no browser opened, open this link:\n${firstLink}\n`);
        },
        () => io.stdout(linkText(firstLink)),
      );
    } else {
      io.stdout(linkText(firstLink));
    }

    io.stdout(
      keys === undefined && mode.command === "serve" && !quiet
        ? "For a new pairing link later, restart taskville serve.\n"
        : keys === undefined
          ? `For a new pairing link later, restart taskville ${mode.command}. Ctrl-C stops the engine.\n`
          : `Press p for a new pairing link (valid for ${minutes} minutes); Ctrl-C stops the engine.\n`,
    );
    try {
      await Promise.race([
        interrupted,
        new Promise<void>((resolve) => {
          if (io.signal === undefined) return;
          if (io.signal.aborted) resolve();
          else io.signal.addEventListener("abort", () => resolve(), { once: true });
        }),
      ]);
    } finally {
      keys?.restore();
    }
    stopDrain.abort();
    await draining;
    await parts.close();
    const listening = server;
    server = undefined;
    // Before the port is free: whoever takes it next must not find a record that vouches for it.
    removeRuntimeInfo(home);
    await listening.close();
    release();
    removePage();
    return stopped(io);
  } catch (error) {
    // Never leave the terminal raw, whatever failed.
    release();
    keys?.restore();
    stopDrain.abort();
    await draining;
    await parts?.close();
    // A failure after listening (a closed terminal, say) must not leave the port open.
    if (wroteRuntime) removeRuntimeInfo(home);
    await server?.close().catch(() => {});
    removePage();
    const said = named(error);
    if (said instanceof CliError) throw said;
    throw new CliError(EXIT.failure, `${CANNOT}: ${(error as Error).message}`);
  }
}

/** Deletes pairing pages in `<home>/run` (a crash skips the cleanup) older than the code TTL. */
function sweepRunDir(home: string, nowMs: number): void {
  const dir = join(home, "run");
  try {
    if (!lstatSync(dir).isDirectory()) return;
    for (const name of readdirSync(dir)) {
      if (!name.endsWith(".html")) continue;
      const path = join(dir, name);
      const stat = lstatSync(path);
      if (stat.isFile() && nowMs - stat.mtimeMs > PAIRING_CODE_TTL_MS)
        rmSync(path, { force: true });
    }
  } catch {
    // Absent or unreadable: a sweep is housekeeping only.
  }
}

/** How long the redirect page lives when the caller schedules no cleanup. */
const REDIRECT_PAGE_TTL_MS = 30_000;

/**
 * Writes `<home>/run/<random>.html` (dir 0700, file 0600) that sends the browser to `url`, so the
 * one-time code never appears in the opener's argv. Returns undefined when it cannot be written.
 */
function writeRedirectPage(
  home: string,
  url: string,
): { path: string; remove: () => void } | undefined {
  const dir = join(home, "run");
  const path = join(dir, `${randomBytes(18).toString("base64url")}.html`);
  const attr = url.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
  const js = JSON.stringify(url).replace(/</g, "\\u003c");
  const html = `<!doctype html>
<meta charset="utf-8">
<title>Taskville</title>
<script>location.replace(${js});</script>
<noscript><meta http-equiv="refresh" content="0;url=${attr}"></noscript>
`;
  try {
    ensurePrivateDir(dir);
    writeFileSync(path, html, { mode: 0o600, flag: "wx" });
  } catch {
    return undefined;
  }
  return { path, remove: () => rmSync(path, { force: true }) };
}

/**
 * Raw-mode keys on a TTY only: `p` (or `P`) asks for a new link, Ctrl-C (a byte in raw mode)
 * stops. One request per chunk at most, so a pasted run of keys counts once. Returns undefined,
 * touching nothing, when `stdin` is missing or not a terminal, and undefined after undoing any
 * partial setup when the terminal refuses raw mode. `restore` leaves raw mode, stops
 * reading, and is also registered for process exit, so the terminal is never left raw.
 */
function listenForKeys(
  stdin: KeyInput | undefined,
  handlers: { pair: () => void; interrupt: () => void },
): { restore: () => void } | undefined {
  if (stdin === undefined || stdin.isTTY !== true || typeof stdin.setRawMode !== "function") {
    return undefined;
  }
  const onData = (chunk: Buffer | string) => {
    const keys = typeof chunk === "string" ? chunk : chunk.toString("utf8");
    if (keys.includes("\u0003")) handlers.interrupt();
    else if (/[pP]/.test(keys)) handlers.pair();
  };
  let restored = false;
  let raw = false;
  const restore = () => {
    if (restored) return;
    restored = true;
    process.off("exit", restore);
    stdin.off("data", onData);
    try {
      if (raw) stdin.setRawMode?.(false);
    } catch {
      // The terminal may already be gone; nothing left to restore.
    } finally {
      stdin.pause();
    }
  };
  try {
    stdin.setRawMode(true);
    raw = true;
    stdin.on("data", onData);
    stdin.resume();
    process.once("exit", restore);
  } catch {
    // A terminal that cannot go raw (closed, or not really a TTY): undo what was done and fall
    // back to the no-terminal behavior instead of failing a running engine.
    restore();
    return undefined;
  }
  return { restore };
}
