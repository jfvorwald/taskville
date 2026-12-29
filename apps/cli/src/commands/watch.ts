// `taskville watch on|off|status|name` (M12.05, contracts/cli.md): the watch-only live view of this
// computer. On is visible, off is one command: `on` shows what it would send and asks, runs in the
// foreground as `start` does, and the local page shows "Shared" while it runs.

import { randomUUID } from "node:crypto";
import { lstatSync, realpathSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import {
  openPrivateHome,
  presentHomeProblem,
  untrustedWay,
  wayProblem,
} from "@taskville/engine/src/config/private-files.ts";
import type { ProjectsResponse } from "@taskville/protocol";
import { EngineClient, isAbort, NoToken } from "../client.ts";
import { discover, discoverUrl, type Io, parseCommand, printJson } from "../context.ts";
import { CliError, EXIT } from "../errors.ts";
import { direct, oneConnection } from "../runtime-info.ts";
import { type RelayAddress, relayAddress } from "../watch/address.ts";
import { type Names, readNames, setName } from "../watch/names.ts";
import {
  type Preview,
  type Publisher,
  preview,
  problemSentence,
  start,
} from "../watch/publisher.ts";
import {
  keyOfAnotherRelay,
  passInTheClear,
  RIG_KEY_FILE,
  rigLine,
  storeRigKey,
} from "../watch/secrets.ts";
import {
  asFound,
  isFresh,
  lockHolder,
  ownProcessAlive,
  readRecord,
  removeRecord,
  sharing,
  WATCH_LOCK_FILE,
  type WatchRecord,
  writeRecord,
} from "../watch/state.ts";
import { acquireLock } from "./serve.ts";

/** Where the relay listens unless told another port. */
const DEFAULT_RELAY = "http://127.0.0.1:4790";
/** How often the running publisher renews its state and looks whether it was turned off. */
const BEAT_MS = 1_000;
/** Held around the reading and saving of the names, and how long another one is waited for. */
const NAMES_LOCK_FILE = "watch-names.lock";
const NAMES_WAIT_MS = 5_000;
/** How long `off`, and the next `on`, wait for a publisher to end: a few seconds of goodbye. */
const OFF_WAIT_MS = 6_000;
/** How long the engine gets to say whether its page shows the sharing. */
const HEALTH_MS = 5_000;
/** How long it gets to say whether it has a page at all. */
const PAGE_MS = 2_000;
/** Stopped at a question, or turned off meanwhile: what a shell gives after Ctrl-C. */
const STOPPED = 130;

const ON = "taskville watch on [--relay <url>] [--yes] [--home <dir>]";
const OFF = "taskville watch off [--home <dir>]";
const STATUS = "taskville watch status [--json] [--home <dir>]";
const NAME = "taskville watch name [(--project <id> | --sessions) --name <name>] [--home <dir>]";

export interface WatchIo extends Io {
  /** As `Io`'s, and ending with an `AbortError` when the signal comes. */
  confirm?: ((question: string, signal?: AbortSignal) => Promise<boolean>) | undefined;
  /** Reads a secret: asked without showing it on a terminal, else one line of standard input. */
  readSecret?:
    | ((question: string, signal?: AbortSignal) => Promise<string | undefined>)
    | undefined;
}

export async function watch(io: WatchIo, args: string[]): Promise<number> {
  const [sub, ...rest] = args;
  if (sub === "on") return on(io, rest);
  if (sub === "off") return off(io, rest);
  if (sub === "status") return status(io, rest);
  if (sub === "name") return name(io, rest);
  throw new CliError(
    EXIT.failure,
    `Unknown watch command\nUsage: ${[ON, OFF, STATUS, NAME].join("\n       ")}`,
  );
}

const fail = (message: string, code: number = EXIT.failure): never => {
  throw new CliError(code as typeof EXIT.failure, message);
};

/** A home the door turns away, as a `watch` command says it. */
const turnedAway = (why: string) => new CliError(EXIT.auth, why);

/** An engine's own text on the terminal, with nothing in it that acts on the terminal. */
const visible = (text: string): string => text.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, "\u{FFFD}");

/**
 * `/health` answers 503 where the engine cannot read its database, with the same body otherwise:
 * it says the same about sharing.
 */
class HealthClient extends EngineClient {
  protected override async fetch(url: string, init: RequestInit): Promise<Response> {
    const response = await super.fetch(url, init);
    return response.status === 503 ? new Response(response.body, { status: 200 }) : response;
  }
}

/** Whether the engine says that its page shows the sharing of this very run. */
async function shownByEngine(
  io: Io,
  home: string,
  run: string,
  stop: AbortSignal,
): Promise<boolean> {
  const url = discoverUrl(io, home);
  if (url === undefined) return false;
  const signal = AbortSignal.any([stop, AbortSignal.timeout(HEALTH_MS)]);
  const client = new HealthClient({ url, home, signal, io });
  const health = await client.json<{ sharing?: { run?: unknown } }>("GET", "/health");
  return health?.sharing?.run === run;
}

/**
 * The engine's projects. Whatever is at its address writes the answer, and any error in it, so
 * none of that is repeated.
 */
async function projects(io: Io, home: string): Promise<ProjectsResponse["projects"]> {
  const client = new EngineClient({ url: engineUrl(io, home), home, signal: io.signal, io });
  try {
    const { projects: list } = await client.json<ProjectsResponse>("GET", "/v1/projects");
    // By what is read of it here, and no more: a newer engine may say more.
    const usable = (p: ProjectsResponse["projects"][number]) =>
      typeof p?.id === "string" && typeof p.name === "string";
    if (!Array.isArray(list) || !list.every(usable)) throw new Error("No list of projects");
    return list;
  } catch (error) {
    // The client's own words, and nothing from over there.
    const unreachable = error instanceof CliError && error.code === EXIT.unreachable;
    if (isAbort(error) || unreachable || error instanceof NoToken) throw error;
    return fail(
      "The program at the engine's address gave no usable answer; restart the engine with `taskville start`",
      error instanceof CliError ? error.code : EXIT.failure,
    );
  }
}

/** Whether the engine serves the web client. Where that cannot be told, it is taken to. */
async function servesPage(url: string): Promise<boolean> {
  const signal = AbortSignal.timeout(PAGE_MS);
  const answer = await direct(`${url}/`, { signal }, oneConnection()).catch(() => undefined);
  answer?.destroy();
  return answer?.statusCode !== 404;
}

const alreadyOn = (record: WatchRecord): never =>
  fail(
    `Sharing is already on since ${record.since}, to ${record.relay}. \`taskville watch off\` ends it.`,
  );

// --- on ---

/** The address of the engine found in the home. */
function engineUrl(io: Io, home: string): string {
  const found = discover(io, home);
  if (typeof found === "object") return fail(found.refused);
  return found ?? fail("No engine is running; `taskville start` runs one", EXIT.unreachable);
}

async function on(io: WatchIo, args: string[]): Promise<number> {
  const { values, context } = parseCommand(
    io,
    args,
    { relay: { type: "string" }, yes: { type: "boolean" } },
    ON,
    { refused: turnedAway },
  );
  const typed = typeof values.relay === "string" ? values.relay : DEFAULT_RELAY;
  // As it is shown, kept and sent to. What is refused is refused by the publisher, unrepeated.
  const relay = relayAddress(typed)?.url ?? typed;
  // Before a preview made without the names that could not be read.
  const refusal = failedHome(io, context.home);
  if (refusal !== undefined) fail(refusal, EXIT.auth);
  const running = sharing(context.home);
  if (running !== undefined) alreadyOn(running);
  // Before anything is read or made in the home: there may be no such home. What the record alone
  // rules out is said now, as asking again for 15 s would not change it.
  new EngineClient({ url: engineUrl(io, context.home), home: context.home, io }).check();
  // Held from here on, whatever the path as given leads to later.
  const home = realpathSync.native(context.home);
  // Before the yes or no question, which reads the input too.
  if (needsKey(home, relay)) refuseToAskDebugged(io);

  const at = movement(io, home, context.given);
  const strayed = () => {
    io.stderr(`${context.given} no longer leads to ${home}.\n`);
    return notShared(io);
  };
  let release: (() => void) | undefined;
  try {
    // Everything that asks, and everything before it. Nothing is shared yet.
    try {
      await consent(io, home, relay, values.yes === true);
      // The question can stand for long: nothing is written where the folder has moved meanwhile.
      if (at.moved()) return strayed();
      // Before the key is stored, so that two who ask at once cannot replace each other's.
      release = await takeLock(home);
      await lastOneEnded(io, home);
      if (!(await keepKey(io, home, relay, at.moved))) return strayed();
      // Told to stop, or turned off, while it asked: whatever was answered counts no more.
      if (io.signal?.aborted || lockHolder(home) !== process.pid) return notShared(io);
    } catch (error) {
      if (io.signal?.aborted || isAbort(error)) return notShared(io);
      throw error;
    }
    return await share(io, home, context.given, relay, at);
  } finally {
    // Releasing reads the lock, which is not done in a folder that may not be looked into.
    if (!at.lost()) release?.();
  }
}

const notShared = (io: Io): number => {
  io.stderr("Nothing is shared.\n");
  return STOPPED;
};

/** Shows what would be sent, and fails unless it may be. */
async function consent(io: WatchIo, home: string, relay: string, yes: boolean): Promise<void> {
  const names = readNames(home);
  const shown = await preview({ home, relay, names, signal: io.signal });
  show(io, relay, shown, names, await projects(io, home));
  io.signal?.throwIfAborted();
  if (yes) return;
  // Not asked where what it is about went elsewhere, unread.
  if (io.confirm === undefined || io.stdoutIsTTY !== true) {
    fail("not a terminal, so nothing was sent; review what is above and rerun with --yes");
  }
  const confirm = io.confirm as NonNullable<WatchIo["confirm"]>;
  const agreed = await confirm(`Turn sharing on and send this to ${relay}?`, io.signal);
  io.signal?.throwIfAborted();
  if (!agreed) fail("not confirmed; nothing was sent");
}

/** What the others will see, project by project, and the bytes themselves. */
function show(
  io: Io,
  relay: string,
  shown: Preview,
  names: Names,
  known: ProjectsResponse["projects"],
): void {
  const engineName = new Map(known.map((p) => [p.id, p.name]));
  io.stdout(`Sharing would send what this computer's agents do to ${relay}.\n`);
  if (relayAddress(relay)?.tls === true) {
    io.stdout(`This leaves your computer: each state goes over TLS to ${relay}.\n`);
  }
  io.stdout("\n");
  io.stdout("What the others will call each project:\n");
  for (const { projectId, name: sent } of shown.projects) {
    const real = visible(`${engineName.get(projectId) ?? "?"} (${projectId})`);
    const chosen = Object.hasOwn(names.projects, projectId)
      ? "chosen"
      : `not chosen: taskville watch name --project ${visible(projectId)} --name <name>`;
    io.stdout(
      sent === undefined
        ? `  not sent  ${real}  over the limit of projects\n`
        : `  ${JSON.stringify(sent)}  ${real}  ${chosen}\n`,
    );
  }
  io.stdout(
    `Main sessions are shown as ${JSON.stringify(names.session ?? "Session")} (${
      names.session === undefined ? "not chosen" : "chosen"
    }).\n\n`,
  );
  io.stdout(`The exact bytes, as they are now:\n${shown.body}\n\n`);
}

/** Whether the home has a key file, of whatever kind. */
function hasKeyFile(home: string): boolean {
  try {
    lstatSync(join(home, RIG_KEY_FILE));
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return false;
  }
}

/**
 * Node's debug output writes out what goes through a stream, a pasted key too. So none is asked
 * for while it is on, and nothing of the input is read.
 */
function refuseToAskDebugged(io: Io): void {
  if (!io.env.NODE_DEBUG) return;
  fail(
    "NODE_DEBUG is set, which would write the rig key into Node's debug output, so it is not asked for: unset it and run this again",
    EXIT.auth,
  );
}

/** Whether `keepKey` will have to ask. */
function needsKey(home: string, relay: string): boolean {
  const address = relayAddress(relay);
  // An address that is none is refused by the preview, and nothing is asked.
  if (address === undefined) return false;
  return !hasKeyFile(home) || keyOfAnotherRelay(home, address) !== undefined;
}

/**
 * Asks for the rig's key where the home has none for this relay, and stores it. One that was given
 * for another relay stays as it is until a new one has come. False, with nothing read or written,
 * where the folder moved while it asked.
 */
async function keepKey(
  io: WatchIo,
  home: string,
  relay: string,
  moved: () => boolean,
): Promise<boolean> {
  // The preview has refused every address that is none.
  const address = relayAddress(relay) as RelayAddress;
  const replace = hasKeyFile(home);
  if (replace) {
    const why = keyOfAnotherRelay(home, address);
    if (why === undefined) return true;
    io.stderr(`The stored rig key ${why}: give the line for this relay, which takes its place.\n`);
  }
  refuseToAskDebugged(io);
  const key = await io.readSecret?.(
    `Rig key for ${relay}, as the relay's \`add\` showed it: `,
    io.signal,
  );
  if (moved()) return false;
  if (key === undefined || key === "") {
    fail("no rig key came, so nothing was sent", EXIT.auth);
  }
  io.signal?.throwIfAborted();
  // Turned off while it asked: the next one asks for its own.
  if (lockHolder(home) !== process.pid) throw new DOMException("Turned off", "AbortError");
  const line = (key as string).trim();
  if (rigLine(line)?.pass !== undefined && !address.tls) {
    throw passInTheClear("give the rig key alone");
  }
  storeRigKey(home, line, address, { replace });
  return true;
}

/** The publisher's lock. One whose state is no longer renewed is not alive, whatever its number. */
async function takeLock(home: string): Promise<() => void> {
  try {
    return await acquireLock(home, {
      file: WATCH_LOCK_FILE,
      waitMs: 0,
      pidAlive: (pid) => {
        const record = readRecord(home);
        const silent = record?.pid === pid && !isFresh(record.at);
        return ownProcessAlive(pid) && !silent;
      },
    });
  } catch (error) {
    const running = sharing(home);
    if (running !== undefined) alreadyOn(running);
    if (!(error instanceof CliError)) throw error;
    return fail(
      `Another \`taskville watch on\` holds ${join(home, WATCH_LOCK_FILE)}; end it, or try again.`,
    );
  }
}

/**
 * Waits for a publisher that was turned off to have ended. Its goodbye, coming after the next
 * one's first state, would show this computer offline.
 */
async function lastOneEnded(io: Io, home: string): Promise<void> {
  const deadline = Date.now() + OFF_WAIT_MS;
  for (;;) {
    const last = readRecord(home);
    // One whose key was refused has ended, and says no goodbye.
    if (last === undefined || last.problems.includes("bad_key")) return;
    if (!isFresh(last.at) || !ownProcessAlive(last.pid)) return;
    if (Date.now() >= deadline) {
      fail(
        `The \`taskville watch on\` that was turned off (process ${last.pid}) is still ending; try again in a moment.`,
      );
    }
    await sleep(100, undefined, { signal: io.signal });
  }
}

/** Which folder a path leads to just now; empty where it leads to none. */
function folderAt(path: string): string {
  try {
    const { dev, ino } = statSync(path, { bigint: true });
    return `${dev}:${ino}`;
  } catch {
    return "";
  }
}

/**
 * On Windows, whether `path` may not be looked into just now, by the door's rules: its way leads off
 * this computer or cannot be told, or it is itself a link.
 */
function away(io: Io, path: string): boolean {
  if ((io.platform ?? process.platform) !== "win32") return false;
  if (wayProblem(path, io.checkWindows) !== undefined) return true;
  try {
    return lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink() === true;
  } catch {
    return true;
  }
}

/** Watches whether the folder held is still the one the path as given names. */
function movement(io: Io, home: string, given: string) {
  const held = folderAt(home);
  // Once the held folder has left, no path in it is looked at again.
  let left = false;
  const lost = () => (left ||= away(io, home));
  // The way first: past what may not be looked into, nothing is looked up.
  const moved = () => lost() || away(io, given) || folderAt(given) !== held;
  return { lost, moved };
}

/**
 * Publishes until Ctrl-C, `watch off`, a refused key, or the path as given leading elsewhere:
 * `watch off` follows that path, and would not find the lock.
 */
async function share(
  io: WatchIo,
  home: string,
  given: string,
  relay: string,
  { lost, moved }: ReturnType<typeof movement>,
): Promise<number> {
  let publisher: Publisher | undefined;
  const run = randomUUID();
  /** Never the state of a `watch on` that came after this one. */
  const removeOwn = () => {
    if (!lost() && readRecord(home)?.run === run) removeRecord(home);
  };
  /** Once said to be on. Before that, the refusal below says it. */
  let started = false;
  try {
    publisher = start({
      home,
      relay,
      // Read before each send, so that a new name takes effect by itself.
      names: () => readNames(home),
      // Under the very test by which the local page shows "Shared".
      allowed: () => !lost() && sharing(home)?.pid === process.pid,
      shows: (stop) => shownByEngine(io, home, run, stop),
      // One that was suspended, turned off and followed by another would take away the other's
      // state from their relay, whether or not that one is well just now.
      leaves: () => {
        const last = lost() ? undefined : readRecord(home);
        return last === undefined || last.run === run || last.relay !== relay;
      },
      log: (code) => {
        if (started || code !== "not_shown") {
          io.stderr(`${problemSentence(code, { home, relay })}\n`);
        }
      },
    });
    const { since } = publisher.status();
    const record = (): WatchRecord => {
      const { engine, sent, answer, refusedSince, problems } = (publisher as Publisher).status();
      return {
        pid: process.pid,
        run,
        since,
        relay,
        engine,
        ...(sent === undefined ? {} : { sent }),
        ...(answer === undefined ? {} : { answer }),
        ...(refusedSince === undefined ? {} : { refusedSince }),
        problems,
      };
    };
    writeRecord(home, record());

    // Ctrl-C, or the lock gone or another's (`watch off`), or the folder no longer at its path.
    const gone = () => moved() || lockHolder(home) !== process.pid;
    const over = () => io.signal?.aborted === true || gone();
    const pause = (ms: number) => sleep(ms, undefined, { signal: io.signal }).catch(() => {});
    let shown: boolean | undefined;
    void publisher.look().then((yes) => {
      shown = yes;
    });
    // For all of it: an engine whose stream is lost again and again is asked anew each time.
    const deadline = performance.now() + HEALTH_MS;
    while (shown === undefined && !over() && performance.now() < deadline) await pause(100);
    if (!over()) {
      if (shown !== true) {
        removeOwn();
        fail(
          "The running engine did not say that its page shows this sharing, so no state was sent: it may be older than this command, not answering, or serving another home. Restart it with `taskville start`",
        );
      }
      started = true;
      const page = (await servesPage(engineUrl(io, home)))
        ? '; the local page shows "Shared". Reload a Taskville page that is already open.'
        : ". The running engine has no web client, so no page shows it.";
      io.stdout(
        `Sharing is on since ${since}. Ctrl-C here or \`taskville watch off\` ends it${page}\n`,
      );
    }
    while (!over() && publisher.status().state === "running") {
      await pause(BEAT_MS);
      if (gone()) break;
      void publisher.look();
      writeRecord(home, record());
    }
    await publisher.stop();
    if (publisher.status().state === "bad_key") {
      // Kept, so that `status` can say why it ended.
      if (!lost() && readRecord(home)?.run === run) writeRecord(home, record());
      return EXIT.auth;
    }
    removeOwn();
    if (moved()) io.stderr(`${given} no longer leads to ${home}, so sharing ended.\n`);
    io.stdout("Sharing is off.\n");
    return EXIT.ok;
  } finally {
    await publisher?.stop();
  }
}

// --- off ---

/**
 * On Windows, why a home that is there fails its check, or undefined. Its files then read as
 * absent, which would say "off" of a publisher that passed the check and is still sending.
 */
function failedHome(io: Io, home: string): string | undefined {
  return presentHomeProblem(home, { platform: io.platform, run: io.checkWindows });
}

/** For a path that cannot be trusted: the lock that was looked for may not be the publisher's. */
const UNCONFIRMED =
  "Taskville cannot confirm that sharing stopped: end `taskville watch on` with Ctrl-C where it runs.";

async function off(io: Io, args: string[]): Promise<number> {
  // Turned away, nothing in the home is read or removed, and nothing is said to be off.
  const { context } = parseCommand(io, args, {}, OFF, {
    refused: (why) => turnedAway(`${UNCONFIRMED}\n${why}`),
  });
  const { home } = context;
  // Ending comes first: the check of the home can take half a minute on Windows. What the one
  // that is stopped left is read before anything can take its place.
  const { holder, record } = asFound(home);
  const running =
    record !== undefined && isFresh(record.at) && holder === record.pid && ownProcessAlive(holder)
      ? record
      : undefined;
  // Without its lock the publisher sends nothing more, and the page shows no mark.
  const lock = join(home, WATCH_LOCK_FILE);
  try {
    rmSync(lock, { force: true });
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    // What was read says who is sharing only in a home that passes.
    const unchecked = failedHome(io, home);
    if (unchecked !== undefined) {
      fail(`${lock} cannot be removed (${code}). ${unchecked}`, EXIT.auth);
    }
    fail(
      `${running === undefined ? "" : "Sharing is still on: "}${lock} cannot be removed (${code}). Make the folder writable and run this again${
        running === undefined ? "" : `, or end process ${running.pid}`
      }.`,
      (io.platform ?? process.platform) === "win32" ? EXIT.auth : EXIT.failure,
    );
  }
  // Where another account could have put another folder at the path, that lock proves nothing.
  const untrusted = untrustedWay(home, { platform: io.platform, run: io.checkWindows });
  if (untrusted !== undefined) fail(`${UNCONFIRMED}\n${untrusted}`, EXIT.auth);
  // Without its lock nothing is shared, whatever else the home holds.
  const refusal = failedHome(io, home);
  if (refusal !== undefined) {
    // The state stays: a publisher may have started meanwhile, and it says nothing without a lock.
    io.stdout("Sharing is off.\n");
    io.stderr(`${refusal}\n`);
    return EXIT.ok;
  }

  const there = () =>
    record !== undefined && readRecord(home)?.run === record.run && ownProcessAlive(record.pid);
  const fresh = record !== undefined && isFresh(record.at);
  if (fresh) {
    const deadline = Date.now() + OFF_WAIT_MS;
    while (there() && Date.now() < deadline) await sleep(100);
  }
  const left = fresh && there();
  const now = readRecord(home);
  if (!left && (now === undefined || now.run === record?.run)) removeRecord(home);
  io.stdout(running === undefined ? "Sharing is already off.\n" : "Sharing is off.\n");
  if (left) {
    io.stdout(
      `The \`taskville watch on\` process (number ${record?.pid}) has not ended yet. It sends nothing more, and ends by itself when it runs again.\n`,
    );
  }
  return EXIT.ok;
}

// --- status ---

/** What the relay's last answer says about whether it takes what is sent. */
function taking({ answer, problems }: WatchRecord): string {
  if (answer === 204) return "The relay takes it.";
  if (problems.includes("front_refused")) return "The relay's front refused this computer.";
  if (problems.includes("relay_unreachable")) return "The relay does not answer.";
  if (problems.includes("relay_unconfirmed")) return "The relay did not confirm the last send.";
  return answer === undefined ? "The relay has not answered yet." : `The relay answered ${answer}.`;
}

async function status(io: Io, args: string[]): Promise<number> {
  const { context } = parseCommand(io, args, {}, STATUS, { refused: turnedAway });
  const { home } = context;
  const refusal = failedHome(io, home);
  if (refusal !== undefined) fail(refusal, EXIT.auth);
  const running = sharing(home);
  const last = running === undefined ? readRecord(home) : undefined;
  const record = running ?? last;
  const problems = (record?.problems ?? []).map((code) => ({
    code,
    message: problemSentence(code, { home, relay: record?.relay ?? "" }),
  }));
  // What was sent is bytes of the safe list; a file written by another hand is made harmless.
  const sent =
    record?.sent === undefined
      ? undefined
      : { at: record.sent.at, body: visible(record.sent.body) };

  if (context.json) {
    printJson(io, {
      sharing: running !== undefined,
      ...(record === undefined ? {} : { since: record.since, relay: record.relay }),
      ...(record?.answer === undefined ? {} : { answer: record.answer }),
      ...(record?.refusedSince === undefined ? {} : { refusedSince: record.refusedSince }),
      ...(sent === undefined ? {} : { sent }),
      problems,
    });
    return EXIT.ok;
  }
  if (running !== undefined) {
    io.stdout(`Sharing is on since ${running.since}, to ${running.relay}.\n`);
    if (relayAddress(running.relay)?.tls === true) {
      io.stdout(`This leaves your computer: it is sent to ${running.relay}.\n`);
    }
    io.stdout(`${taking(running)}\n`);
  } else {
    io.stdout("Sharing is off.\n");
    if (last === undefined) return EXIT.ok;
    const until = new Date(last.at).toISOString();
    io.stdout(`It last ran from ${last.since} to about ${until}, to ${last.relay}.\n`);
  }
  if (record?.refusedSince !== undefined) {
    io.stdout(`The relay's front has refused this computer since ${record.refusedSince}.\n`);
  }
  io.stdout(
    sent === undefined
      ? "The relay has confirmed nothing from it.\n"
      : `Last sent and confirmed at ${sent.at}:\n${sent.body}\n`,
  );
  for (const { message } of problems) io.stdout(`${message}\n`);
  return EXIT.ok;
}

// --- name ---

/** The home, before a lock goes into it: on Windows whoever makes it gives it its access list. */
function openHome(io: Io, home: string): void {
  const refusal = openPrivateHome(home, { platform: io.platform, run: io.checkWindows });
  if (refusal !== undefined) fail(refusal, EXIT.auth);
}

/** Sets one name under a lock, or two at once would each save without the other's. */
async function saveName(
  io: Io,
  home: string,
  of: Parameters<typeof setName>[1],
  chosen: string,
): Promise<void> {
  openHome(io, home);
  let release: () => void;
  try {
    release = await acquireLock(home, { file: NAMES_LOCK_FILE, waitMs: NAMES_WAIT_MS });
  } catch (error) {
    if (!(error instanceof CliError)) throw error;
    return fail(
      `Another \`taskville watch name\` holds ${join(home, NAMES_LOCK_FILE)}; try again.`,
    );
  }
  try {
    setName(home, of, chosen);
  } finally {
    release();
  }
}

async function name(io: Io, args: string[]): Promise<number> {
  const { values, context } = parseCommand(
    io,
    args,
    { project: { type: "string" }, sessions: { type: "boolean" }, name: { type: "string" } },
    NAME,
    { refused: turnedAway },
  );
  const { home } = context;
  // Before the token is used or a name is read.
  const refusal = failedHome(io, home);
  if (refusal !== undefined) fail(refusal, EXIT.auth);
  const id = values.project as string | undefined;
  const sessions = values.sessions === true;
  const chosen = values.name as string | undefined;
  const targets = Number(id !== undefined) + Number(sessions);
  if (targets > 1 || (targets === 1) !== (chosen !== undefined)) {
    fail(`Say what to name and the name, or neither\nUsage: ${NAME}`);
  }

  if (chosen === undefined) {
    const names = readNames(home);
    const known = await projects(io, home);
    io.stdout(
      `Main sessions: ${JSON.stringify(names.session ?? "Session")}${
        names.session === undefined ? " (not chosen)" : ""
      }\n`,
    );
    for (const p of known) {
      const sent = Object.hasOwn(names.projects, p.id)
        ? JSON.stringify(names.projects[p.id])
        : 'not chosen: the others see "Project" and a number';
      io.stdout(`${visible(p.id)}\t${visible(p.name)}\t${sent}\n`);
    }
    return EXIT.ok;
  }

  let what = "The main sessions are";
  if (id === undefined) await saveName(io, home, "sessions", chosen);
  else {
    const project = (await projects(io, home)).find((p) => p.id === id);
    if (project === undefined) {
      fail(`Unknown project ${JSON.stringify(id)}; see taskville project list`, EXIT.notFound);
    }
    await saveName(io, home, { project: id }, chosen);
    what = `${visible((project as { name: string }).name)} is`;
  }
  io.stdout(`${what} now shown to others as ${JSON.stringify(chosen)}.\n`);
  return EXIT.ok;
}
