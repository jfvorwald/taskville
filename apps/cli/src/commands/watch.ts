// `taskville watch on|off|status|name` (M12.05, contracts/cli.md): the watch-only live view of this
// computer. On is visible, off is one command: `on` shows what it would send and asks, runs in the
// foreground as `start` does, and the local page shows "Shared" while it runs. With `--keep`
// (M12.10) it shows the file it writes for the system too, and the service runs `watch run`.

import { randomUUID } from "node:crypto";
import { existsSync, lstatSync, realpathSync, rmSync, statSync } from "node:fs";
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
import {
  discover,
  discoverUrl,
  homeUnusable,
  type Io,
  parseCommand,
  printJson,
  visible,
} from "../context.ts";
import { CliError, EXIT } from "../errors.ts";
import { direct, oneConnection } from "../runtime-info.ts";
import { type RelayAddress, relayAddress } from "../watch/address.ts";
import { pathProblem } from "../watch/keep/format.ts";
import {
  ASIDE_FILE,
  asideFile,
  clearAside,
  fileState,
  foldersProblem,
  homeProblem,
  KEEP_FILE,
  KEEP_LOCK_FILE,
  type Kept,
  keptProblems,
  keptText,
  type Plan,
  planKeep,
  publisherWords,
  readKept,
  removal,
  type Services,
  setRecordAside,
  shownCommand,
  startProblems,
  startsProblem,
  takeAway,
  taskProblems,
  thereIs,
  windowsHomeProblem,
  writeFiles,
  writeKept,
} from "../watch/keep/service.ts";
import { isWritten, programsCheck, readTask, startDetached } from "../watch/keep/windows.ts";
import { NAMES_FILE, type Names, readNames, setName } from "../watch/names.ts";
import {
  type Preview,
  type Publisher,
  type PublisherProblem,
  preview,
  problemSentence,
  start,
} from "../watch/publisher.ts";
import type { RelayTrust } from "../watch/relay.ts";
import {
  keyOfAnotherRelay,
  passInTheClear,
  RIG_KEY_FILE,
  rigLine,
  storeRigKey,
} from "../watch/secrets.ts";
import {
  asFound,
  isAhead,
  isFresh,
  lockHolder,
  lookForSharing,
  ownProcessAlive,
  readRecord,
  removeRecord,
  sharing,
  type Unread,
  WATCH_LOCK_FILE,
  WATCH_STATE_FILE,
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
/** How long the service that `--keep` started gets to share. */
const START_MS = 15_000;
/** How long `off` waits for a `--keep` that is writing: longer than that one waits. */
const KEEP_WAIT_MS = START_MS + 10_000;
/** Stopped at a question, or turned off meanwhile: what a shell gives after Ctrl-C. */
const STOPPED = 130;

const ON = "taskville watch on [--relay <url>] [--keep] [--yes] [--home <dir>]";
/** What the service starts, not a command for people. `--detach`: the Windows task's. */
const RUN = "taskville watch run [--detach] [--home <dir>]";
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
  /** What `--keep` needs of the system; absent, nothing is kept and no program of it is run. */
  services?: Services | undefined;
  /** How a test's relay is reached over TLS. No command reaches it. */
  relayTrust?: RelayTrust | undefined;
}

export async function watch(io: WatchIo, args: string[]): Promise<number> {
  const [sub, ...rest] = args;
  if (sub === "on") return on(io, rest);
  if (sub === "off") return off(io, rest);
  if (sub === "status") return status(io, rest);
  if (sub === "name") return name(io, rest);
  if (sub === "run") return runKept(io, rest);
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

/** A failure of the Taskville folder as a `watch` command says it; any other as it was. */
const ofHome = (home: string, error: unknown): unknown => {
  const unusable = homeUnusable(home, error);
  return unusable === undefined ? error : new CliError(EXIT.failure, unusable);
};

/** A failed write of `file` in the home. A write to an open file names no path. */
const unwritten = (home: string, file: string, error: unknown): unknown => {
  const { code, path = join(home, file) } = error as NodeJS.ErrnoException;
  const unusable = code === undefined ? undefined : homeUnusable(home, { code, path });
  return unusable === undefined ? error : new CliError(EXIT.failure, unusable);
};

/** Why a file of the home could not be read. */
const unreadable = (home: string, unread: Unread): string => {
  const why = unread.code === undefined ? "" : ` (${unread.code})`;
  return homeUnusable(home, unread) ?? `${visible(unread.path)} cannot be read${why}`;
};

/** The chosen names; a folder that cannot be looked into is said so. */
function namesOf(home: string): Names {
  try {
    return readNames(home);
  } catch (error) {
    throw ofHome(home, error);
  }
}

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

/** Whether the engine serves the web client; undefined where it cannot be asked. */
async function servesPage(url: string): Promise<boolean | undefined> {
  const signal = AbortSignal.timeout(PAGE_MS);
  const answer = await direct(`${url}/`, { signal }, oneConnection()).catch(() => undefined);
  answer?.destroy();
  return answer === undefined ? undefined : answer.statusCode !== 404;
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
    { relay: { type: "string" }, keep: { type: "boolean" }, yes: { type: "boolean" } },
    ON,
    { refused: turnedAway },
  );
  const typed = typeof values.relay === "string" ? values.relay : DEFAULT_RELAY;
  // As it is shown, kept and sent to. What is refused is refused by the publisher, unrepeated.
  const relay = relayAddress(typed)?.url ?? typed;
  // What a stopped `off` left, before the home is judged with it in.
  if (values.keep === true && onWindows(io)) clearAside(context.home);
  // Before a preview made without the names that could not be read.
  const refusal = failedHome(io, context.home);
  if (refusal !== undefined) fail(refusal, EXIT.auth);
  // Said of the folder, before what is in it is taken for a record that is not read.
  lockHolder(context.home, (error) => fail(unreadable(context.home, error)));
  // Whether it can be kept is said first: nothing is asked where it cannot.
  const keep = values.keep === true ? await keeping(io, context.home, relay) : undefined;
  const running = sharing(context.home);
  if (running !== undefined) alreadyOn(running);
  // Before the key is touched, which the kept service needs as it is.
  const keptElsewhere = () => {
    const kept = keep === undefined ? readKept(context.home) : undefined;
    if (kept !== undefined && kept.relay !== relay) {
      fail(`Sharing is kept for ${kept.relay}: run \`taskville watch off\` first.`);
    }
  };
  keptElsewhere();
  // Before anything is read or made in the home: there may be no such home. What the record alone
  // rules out is said now, as asking again for 15 s would not change it.
  new EngineClient({ url: engineUrl(io, context.home), home: context.home, io }).check();
  // Held from here on, whatever the path as given leads to later.
  const home = realpathSync.native(context.home);
  // Before the yes or no question, which reads the input too.
  if (needsKey(home, relay)) refuseToAskDebugged(io);

  const at = movement(io, home, context.given);
  const strayed = () => {
    const other = !at.lost() && at.replaced();
    io.stderr(
      other
        ? `${visible(home)} is not the folder it was.\n`
        : `${context.given} no longer leads to ${home}.\n`,
    );
    return notShared(io);
  };
  let release: (() => void) | undefined;
  let writing: (() => void) | undefined;
  const unlock = () => {
    release?.();
    release = undefined;
  };
  try {
    // Everything that asks, and everything before it. Nothing is shared yet.
    try {
      await consent(io, home, relay, values.yes === true, keep);
      // The question can stand for long: nothing is written where the folder has moved meanwhile.
      if (at.moved()) return strayed();
      // One at a time writes what keeps the sharing; the other changes nothing.
      if (keep !== undefined) {
        writing = await takeKeepLock(
          home,
          0,
          "Another `taskville watch on --keep` or `watch off` is at work on this home, so nothing was changed: try again.",
        );
        // Again, before the first write: the question may have been answered much later.
        refuseUnsafe(io, keep.services, keep.name);
        await refuseToWrite(io, keep.services, home, keep.plan);
        // The scheduler was asked, which can take a while: no lock is made in another folder.
        if (at.moved()) return strayed();
      }
      // Before the key is stored, so that two who ask at once cannot replace each other's.
      release = await takeLock(home);
      await lastOneEnded(io, home);
      // Again, under the lock: one may have been kept while the question stood.
      keptElsewhere();
      // The pasting of the key can stand as long as the question.
      const again =
        keep &&
        (async () => {
          // A file that came meanwhile is left by the write itself; a job has to be asked for.
          if (await holds(io, keep.services, keep.plan)) {
            await refuseToWrite(io, keep.services, home, keep.plan);
          }
          refuseUnsafe(io, keep.services, keep.name);
          refuseOpenFolders(keep.services, keep.plan);
        });
      if (!(await keepKey(io, home, relay, at.moved, again))) return strayed();
      // Told to stop, or turned off, while it asked: whatever was answered counts no more.
      if (io.signal?.aborted || lockHolder(home) !== process.pid) return notShared(io);
    } catch (error) {
      if (io.signal?.aborted || isAbort(error)) return notShared(io);
      throw ofHome(home, error);
    }
    if (keep === undefined) return await share(io, home, context.given, relay, at);
    // The service takes the lock itself.
    return await keepOn(io, home, relay, keep, at, unlock);
  } finally {
    // Releasing reads the lock, which is not done in a folder that may not be looked into.
    if (!at.lost()) {
      release?.();
      writing?.();
    }
  }
}

/**
 * `busy` is what to say where another holds it for longer than `waitMs`. `attempt` comes before
 * each try, and what it throws goes to the caller.
 */
async function takeKeepLock(
  home: string,
  waitMs: number,
  busy: string,
  attempt?: () => void,
): Promise<() => void> {
  let ended = false;
  const before = () => {
    ended = true;
    attempt?.();
    ended = false;
  };
  try {
    return await acquireLock(home, { file: KEEP_LOCK_FILE, waitMs, attempt: before });
  } catch (error) {
    if (ended) throw error;
    if (!(error instanceof CliError)) throw ofHome(home, error);
    return fail(busy);
  }
}

const notShared = (io: Io): number => {
  io.stderr("Nothing is shared.\n");
  return STOPPED;
};

/** Shows what would be sent, and fails unless it may be. */
async function consent(
  io: WatchIo,
  home: string,
  relay: string,
  yes: boolean,
  keep: Keeping | undefined,
): Promise<void> {
  const names = readNames(home);
  const shown = await preview({ home, relay, names, signal: io.signal });
  show(io, relay, shown, names, await projects(io, home));
  if (keep !== undefined) showKeep(io, relay, keep);
  io.signal?.throwIfAborted();
  if (yes) return;
  // Not asked where what it is about went elsewhere, unread.
  if (io.confirm === undefined || io.stdoutIsTTY !== true) {
    fail("not a terminal, so nothing was sent; review what is above and rerun with --yes");
  }
  const confirm = io.confirm as NonNullable<WatchIo["confirm"]>;
  const agreed = await confirm(
    keep === undefined
      ? `Turn sharing on and send this to ${relay}?`
      : `Turn sharing on, keep it after a restart, and send this to ${relay}?`,
    io.signal,
  );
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
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw ofHome(home, error);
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
  /** Throws where nothing may be stored after all; asked once the key is there. */
  again?: () => Promise<void>,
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
  const stillOn = () => {
    io.signal?.throwIfAborted();
    // Turned off while it asked: the next one asks for its own.
    if (lockHolder(home) !== process.pid) throw new DOMException("Turned off", "AbortError");
  };
  if (moved()) return false;
  if (key === undefined || key === "") {
    fail("no rig key came, so nothing was sent", EXIT.auth);
  }
  stillOn();
  const line = (key as string).trim();
  if (rigLine(line)?.pass !== undefined && !address.tls) {
    throw passInTheClear("give the rig key alone");
  }
  if (again !== undefined) {
    await again();
    // The service manager was asked, which can take a while too.
    if (moved()) return false;
    stillOn();
  }
  try {
    storeRigKey(home, line, address, { replace });
  } catch (error) {
    throw unwritten(home, RIG_KEY_FILE, error);
  }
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
    if (!(error instanceof CliError)) throw ofHome(home, error);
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

// --- on --keep ---

interface Keeping {
  services: Services;
  plan: Plan;
  /** What to know about when it comes back. */
  when: string;
  /** The home as it was given: the record and the service name it so, and `watch off` follows it. */
  name: string;
}

const onWindows = (io: Io): boolean => (io.platform ?? process.platform) === "win32";

/**
 * On Windows the real paths of what runs now: they are what is checked and written, and a Node
 * behind a link, as version managers have it, would not pass the check.
 */
function servicesFor(io: WatchIo): Services | undefined {
  const { services } = io;
  if (services === undefined || !onWindows(io)) return services;
  const real = (path: string) => {
    try {
      return realpathSync.native(path);
    } catch {
      return path;
    }
  };
  return { ...services, node: real(services.node), script: real(services.script) };
}

/** The plan for this home: with what its record names, or with what runs now. */
const planFor = (io: WatchIo, home: string, kept?: Kept, user?: string): Plan | string => {
  const services = servicesFor(io);
  return planKeep(
    {
      platform: io.platform ?? process.platform,
      env: io.env,
      uid: services?.uid,
      node: kept?.node ?? services?.node ?? "",
      script: kept?.script ?? services?.script ?? "",
      home,
      user,
    },
    kept,
  );
};

/**
 * What the service would run and read has to be out of other accounts' reach. On Windows the answer
 * is this account's SID.
 */
function refuseUnsafe(io: WatchIo, services: Services, home: string): string | undefined {
  if (onWindows(io)) {
    const open = windowsHomeProblem(home, io.checkWindows);
    if (open !== undefined) fail(`${open}.`, EXIT.auth);
    const found = programsCheck(services.node, services.script, io.checkWindows);
    if ("me" in found) return found.me;
    return fail(
      `Nothing is kept, as the task runs it unattended: ${found.problem}. Use a Node and a Taskville that only you, the system and administrators can change.`,
    );
  }
  const problem = homeProblem(home, services.view);
  if (problem !== undefined) fail(problem);
  const open = startsProblem(services.node, services.script, services.view);
  if (open !== undefined) fail(`Nothing is kept, as the service runs it unattended: ${open}.`);
}

/**
 * Whether the service manager runs or holds a job of this name. A Task Scheduler that cannot tell
 * stops `--keep` here: nothing is stored or written on a guess.
 */
async function holds(io: WatchIo, services: Services, plan: Plan): Promise<boolean> {
  if (plan.task === undefined) return (await services.run(plan.loaded)).ok;
  const task = readTask(plan.name, io.checkWindows);
  if (task === undefined) fail("The Task Scheduler does not answer, so nothing was written.");
  return task !== "none";
}

/** And so have the folders it is started from. On Windows that is the home, which was checked. */
function refuseOpenFolders(services: Services, plan: Plan): void {
  if (plan.task !== undefined) return;
  const open = foldersProblem(plan, services.view);
  if (open !== undefined) fail(`Nothing is kept, as the service is started from there: ${open}.`);
}

/** Everything that says whether it can be kept, before anything is asked. Writes nothing. */
async function keeping(io: WatchIo, home: string, relay: string): Promise<Keeping> {
  if (relayAddress(relay)?.tls === false) {
    fail(
      "--keep takes a relay over https only: one on this computer is plain http, and after a restart whoever takes its port first would get the key, with nobody watching. `watch on` without --keep works as before.",
    );
  }
  const services = servicesFor(io);
  if (services === undefined) return fail("Sharing cannot be kept from here.");
  const platform = io.platform ?? process.platform;
  const paths = { node: services.node, script: services.script, home };
  const odd = pathProblem(platform, paths);
  if (odd !== undefined) fail(odd);
  const user = refuseUnsafe(io, services, home);
  const plan = planFor(io, home, undefined, user);
  if (typeof plan === "string") return fail(plan);
  // On Windows the scheduler is asked with the last look below.
  if (plan.task === undefined && !(await services.run(plan.check)).ok) {
    fail(
      `The service manager of your account does not answer (\`${shownCommand(plan, plan.check)}\` failed), so nothing was written.${
        plan.kind === "systemd" ? " In WSL2, systemd has to be turned on." : ""
      }`,
    );
  }
  await refuseToWrite(io, services, home, plan);
  return { services, plan, name: home, when: await comesBackWhen(io, services, plan) };
}

/**
 * `--keep` is for a home where nothing is kept. Looked at before the question and again after the
 * yes: fails where writing would replace something, leave something behind or be unsafe.
 */
async function refuseToWrite(
  io: WatchIo,
  services: Services,
  home: string,
  plan: Plan,
): Promise<void> {
  const record = join(home, KEEP_FILE);
  // Also one that cannot be read.
  if (thereIs(record)) {
    fail(
      `This home is kept already (${record} is there), so nothing was changed: run \`taskville watch off\` first.`,
    );
  }
  refuseOpenFolders(services, plan);
  const left = removal(plan, await holds(io, services, plan));
  if (left.length === 0) return;
  const what = plan.task === undefined ? "A service" : "A task or a file";
  fail(
    `${what} of this home's name is there and this home has no record of it, so nothing was changed; see that it is yours, then remove it:\n  ${left.join("\n  ")}`,
  );
}

async function comesBackWhen(io: WatchIo, services: Services, plan: Plan): Promise<string> {
  if (plan.kind === "schtasks") {
    return "It comes back when you log in to Windows after a restart. A console window may show\nfor a moment then.";
  }
  if (plan.kind !== "systemd") return "It comes back when you log in after a restart.";
  const wsl = io.env.WSL_DISTRO_NAME
    ? "\nIn WSL2 it comes back when WSL starts, which Windows does not do by itself."
    : "";
  const linger = await services.run([
    "loginctl",
    "show-user",
    String(services.uid),
    "--property=Linger",
    "--value",
  ]);
  if (linger.ok && linger.out.trim() === "yes") {
    return `Lingering is on for you, so it comes back at boot, before anyone logs in.${wsl}`;
  }
  return `It comes back when you log in after a restart. For a computer nobody logs in to,
\`loginctl enable-linger\` starts all your user services at boot and keeps them running after you
log out. Taskville does not run it: run it yourself if you want that.${wsl}`;
}

/** With the relay it was for, or `--keep` would take the one on this computer. */
const keepAgain = (kept: Kept): string => `taskville watch on --keep --relay ${kept.relay}`;

const keptFor = (relay: string, { services, plan, name }: Keeping): Kept => ({
  home: name,
  relay,
  file: plan.file,
  node: services.node,
  script: services.script,
  ...(plan.task === undefined ? {} : { user: plan.task.user }),
});

/** The whole of each file and each command, before any of it. */
function showKeep(io: Io, relay: string, keep: Keeping): void {
  const { plan } = keep;
  // Windows has no modes: there the home's access list closes both files.
  const mode = (bits: number) =>
    plan.task === undefined ? ` (mode ${bits.toString(8).padStart(4, "0")})` : "";
  io.stdout("To come back after a restart, two files are written and then commands are run.\n\n");
  io.stdout(`${plan.file}${mode(plan.mode)}:\n${plan.text}\n`);
  io.stdout(`${join(keep.name, KEEP_FILE)}${mode(0o600)}:\n${keptText(keptFor(relay, keep))}\n`);
  io.stdout("Then it runs:\n");
  for (const argv of plan.start) io.stdout(`  ${shownCommand(plan, argv)}\n`);
  if (plan.link !== undefined) io.stdout(`which adds the link ${plan.link}\n`);
  if (plan.task !== undefined) {
    io.stdout(
      `which adds the task ${plan.name} to the Task Scheduler, for your account (${plan.task.user})\nalone and with no more than your rights. The task starts the publisher without a console window and ends.\n`,
    );
  }
  io.stdout(`\`taskville watch off\` takes all of it away.\n${keep.when}\n\n`);
}

/**
 * Writes what was shown, starts it and waits for it to share; all of it goes where it does not.
 * `unlock` frees the publisher's lock for the service, once the record is there.
 */
async function keepOn(
  io: WatchIo,
  home: string,
  relay: string,
  keep: Keeping,
  at: Movement,
  unlock: () => void,
): Promise<number> {
  const { services, plan } = keep;
  // Whether the scheduler took the task. What is of its name without that came in between.
  let made = plan.task === undefined;
  // Nothing was there before, so all of it is this attempt's to take back.
  const undo = async () => {
    const still = () => {
      if (!at.replaced()) return;
      fail(
        `${visible(home)} led to another folder while this ran, so nothing more was done there. What was written stays where that folder went: put it back and run \`taskville watch off\`.`,
      );
    };
    const byHand = await takeAway(home, plan, services, io.checkWindows, made, still);
    if (byHand.length === 0) return "";
    const how = made
      ? "To finish by hand:"
      : "This command cannot tell that it made what is there now of this name. See that it is yours, then remove it:";
    return ` ${how}\n  ${byHand.join("\n  ")}`;
  };
  let since: string;
  let written = false;
  try {
    // What an earlier publisher left says nothing about the one that is started now.
    const earlier = readRecord(home)?.run;
    writeFiles(home, plan, keptFor(relay, keep));
    written = true;
    unlock();
    for (const argv of plan.start) {
      // A task names the home by its path, and what it starts would share from what is there now.
      if (plan.task !== undefined && made && at.moved()) {
        fail(`${visible(keep.name)} led to another folder while this ran`);
      }
      const { ok, out } = await services.run(argv);
      if (!ok) fail(`\`${shownCommand(plan, argv)}\` failed (${visible(out.trim())})`);
      // Before it is started: what the scheduler holds is what runs, and what `off` will remove.
      if (plan.task !== undefined && argv[1] === "/Create") {
        made = true;
        const task = readTask(plan.name, io.checkWindows);
        if (task === undefined || task === "none" || !isWritten(task, plan.task)) {
          return fail("The Task Scheduler does not hold the task as it was written");
        }
        // It may be the one that was written and still never start again by itself.
        const [never] = taskProblems(plan, task);
        if (never !== undefined) fail(never.replace(/\.$/, ""));
      }
    }
    const found = await sharingKept(io, home, at, earlier);
    if (found === undefined) {
      const rest = await undo();
      if (rest !== "") io.stderr(`${rest.trim()}\n`);
      if (at.moved()) io.stderr(`${keep.name} no longer leads to ${home}.\n`);
      return notShared(io);
    }
    since = found;
  } catch (error) {
    // Something came between the last look and the write: refused as that look would have.
    if ((error as NodeJS.ErrnoException).code === "EEXIST") {
      await refuseToWrite(io, services, home, plan);
    }
    const message = error instanceof CliError ? error.message : (error as Error).message;
    const rest = written ? await undo() : "";
    return fail(
      `${message}, so nothing is kept. To see why: ${plan.why}${rest}`,
      error instanceof CliError ? error.code : EXIT.failure,
    );
  }
  io.stdout(
    `Sharing is on since ${since}, to ${relay}, and comes back by itself after a restart. \`taskville watch off\` ends it and removes what was written${await pageNote(io, home)}\n`,
  );
  return EXIT.ok;
}

/**
 * Since when the service shares, or undefined where this command or another ended it first, or the
 * home's path as given leads elsewhere.
 */
async function sharingKept(
  io: WatchIo,
  home: string,
  at: Movement,
  earlier: string | undefined,
): Promise<string | undefined> {
  const stop = io.signal ?? new AbortController().signal;
  const deadline = performance.now() + START_MS;
  while (!stop.aborted && !at.moved()) {
    const kept = readKept(home);
    if (kept === undefined) return undefined;
    // Read from its state: the record is not marked while this command holds the keep lock.
    const last = readRecord(home);
    if (last?.kept === true && last.run !== earlier && last.problems.includes("bad_key")) {
      fail("The relay refused this computer's key", EXIT.auth);
    }
    const running = sharing(home);
    // Not a `watch on` that came in between.
    if (running?.kept === true) {
      const shown = await shownByEngine(io, home, running.run, stop).catch(() => false);
      // A refusal may have come while it was asked: then go round again, where it is found.
      if (shown && sharing(home)?.run === running.run) return running.since;
    }
    if (performance.now() >= deadline) fail("The service did not start sharing");
    await sleep(200, undefined, { signal: stop }).catch(() => {});
  }
  return undefined;
}

/** What the engine's page shows of it. A note only: nothing is undone where it cannot be asked. */
async function pageNote(io: Io, home: string): Promise<string> {
  const url = discoverUrl(io, home);
  const page = url === undefined ? undefined : await servesPage(url);
  if (page === undefined) return ". The engine does not answer just now.";
  return page
    ? '; the local page shows "Shared". Reload a Taskville page that is already open.'
    : ". The running engine has no web client, so no page shows it.";
}

// --- run ---

/**
 * What the service starts: the publisher alone, under the yes that `--keep` wrote down. It waits
 * for an engine, starts none, and asks nothing.
 */
async function runKept(io: WatchIo, args: string[]): Promise<number> {
  const { values, context } = parseCommand(io, args, { detach: { type: "boolean" } }, RUN, {
    refused: turnedAway,
  });
  // The task's own process only leaves the publisher behind, without its console window.
  if (values.detach === true) {
    const { services } = io;
    if (services === undefined) return fail("Sharing cannot be kept from here.");
    const words = publisherWords(services.script, context.given);
    await (services.detach ?? startDetached)([services.node, ...words]);
    return EXIT.ok;
  }
  const refusal = failedHome(io, context.home);
  if (refusal !== undefined) fail(refusal, EXIT.auth);
  const kept = readKept(context.home);
  if (kept === undefined) {
    return fail("Nothing is kept for this home: `taskville watch on --keep` does that.");
  }
  const services = servicesFor(io);
  const { why, auth } = keptProblems(context.home, kept, {
    platform: io.platform ?? process.platform,
    // What runs now.
    node: services?.node ?? kept.node,
    script: services?.script ?? kept.script,
    view: services?.view,
    check: io.checkWindows,
  });
  if (why.length > 0) {
    const newKey =
      kept.ended === "bad_key"
        ? ` Run \`taskville watch off\`, make a new key with the relay's \`add\`, remove ${join(context.home, RIG_KEY_FILE)} and run \`${keepAgain(kept)}\`.`
        : "";
    fail(`Nothing is shared. ${why.join(" ")}${newKey}`, auth ? EXIT.auth : EXIT.failure);
  }
  // Held from here on, as `watch on` holds it.
  const home = realpathSync.native(context.home);
  const at = movement(io, home, context.given);
  const release = await takeLock(home);
  try {
    // Taken away while this one was starting.
    if (at.moved() || readKept(home) === undefined) return EXIT.ok;
    await lastOneEnded(io, home);
    const code = await share(io, home, context.given, kept.relay, at, true);
    if (code === EXIT.auth && !at.lost()) await markRefused(home);
    return code;
  } finally {
    if (!at.lost()) release();
  }
}

/**
 * Writes into the record that the relay refused the key, so that no restart tries it again. Under
 * the lock of whoever writes or takes away a record, or one taken away could come back; and not
 * waited for, as `watch off` holds it while it waits for this publisher to end.
 */
async function markRefused(home: string): Promise<void> {
  let release: () => void;
  try {
    release = await acquireLock(home, { file: KEEP_LOCK_FILE, waitMs: 0 });
  } catch (error) {
    if (!(error instanceof CliError)) throw error;
    return;
  }
  try {
    const kept = readKept(home);
    if (kept !== undefined) writeKept(home, { ...kept, ended: "bad_key" });
  } finally {
    release();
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
  /** Whether another folder is where the held one was, whatever the path as given names. */
  const replaced = () => lost() || folderAt(home) !== held;
  return { lost, moved, replaced };
}

type Movement = ReturnType<typeof movement>;

/**
 * Publishes until Ctrl-C, `watch off`, a refused key, or the path as given leading elsewhere:
 * `watch off` follows that path, and would not find the lock.
 */
async function share(
  io: WatchIo,
  home: string,
  given: string,
  relay: string,
  { lost, moved }: Movement,
  keptRun = false,
): Promise<number> {
  let publisher: Publisher | undefined;
  const run = randomUUID();
  /** Never the state of a `watch on` that came after this one. */
  const removeOwn = () => {
    if (!lost() && readRecord(home)?.run === run) removeRecord(home);
  };
  /** Once said to be on. Before that, the refusal below says it. */
  let started = false;
  /** A service shares only while the record names this home and this relay. */
  const stillKept = (): boolean => {
    if (!keptRun) return true;
    const kept = lost() ? undefined : readKept(home);
    // By the path as given, which is how the record names it.
    return kept?.home === given && kept.relay === relay;
  };
  try {
    publisher = start({
      home,
      relay,
      trust: io.relayTrust,
      // Read before each send, so that a new name takes effect by itself.
      names: () => readNames(home),
      // Under the very test by which the local page shows "Shared".
      allowed: () => !lost() && sharing(home)?.pid === process.pid && stillKept(),
      shows: (stop) => shownByEngine(io, home, run, stop),
      // One that was suspended, turned off and followed by another would take away the other's
      // state from their relay, whether or not that one is well just now.
      leaves: () => {
        const last = lost() ? undefined : readRecord(home);
        return last === undefined || last.run === run || last.relay !== relay;
      },
      log: (code) => {
        // A service waits for an engine without a word.
        if (keptRun && (code === "engine_unreachable" || code === "not_shown")) return;
        if (started || code !== "not_shown") {
          io.stderr(`${problemSentence(code, { home, relay, keep: keptRun })}\n`);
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
        ...(keptRun ? { kept: true as const } : {}),
      };
    };
    // A state that cannot be written ends the sharing: nothing would say that it runs.
    const write = () => {
      try {
        writeRecord(home, record());
      } catch (error) {
        throw unwritten(home, WATCH_STATE_FILE, error);
      }
    };
    write();

    // Ctrl-C, or the lock gone or another's (`watch off`), or the folder no longer at its path.
    // For a service, its record gone too.
    const gone = () => moved() || lockHolder(home) !== process.pid;
    const over = () => io.signal?.aborted === true || gone() || !stillKept();
    const pause = (ms: number) => sleep(ms, undefined, { signal: io.signal }).catch(() => {});
    if (keptRun) {
      io.stdout(`Sharing is on since ${since}, to ${relay}; it sends while an engine runs.\n`);
      started = true;
    } else {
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
        io.stdout(
          `Sharing is on since ${since}. Ctrl-C here or \`taskville watch off\` ends it${await pageNote(io, home)}\n`,
        );
      }
    }
    while (!over() && publisher.status().state === "running") {
      await pause(BEAT_MS);
      if (gone()) break;
      void publisher.look();
      write();
    }
    await publisher.stop();
    if (publisher.status().state === "bad_key") {
      // Kept, so that `status` can say why it ended.
      if (!lost() && readRecord(home)?.run === run) write();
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
function failedHome(io: Io, home: string, fresh = false): string | undefined {
  return presentHomeProblem(home, { platform: io.platform, run: io.checkWindows, fresh });
}

/** For a path that cannot be trusted: the lock that was looked for may not be the publisher's. */
const UNCONFIRMED =
  "Taskville cannot confirm that sharing stopped: end `taskville watch on` with Ctrl-C where it runs.";

async function off(io: WatchIo, args: string[]): Promise<number> {
  // Turned away, nothing in the home is read or removed, and nothing is said to be off.
  const { context } = parseCommand(io, args, {}, OFF, {
    refused: (why) => turnedAway(`${UNCONFIRMED}\n${why}`),
  });
  const { home } = context;
  // Ending comes first: the check of the home can take half a minute on Windows. What the one
  // that is stopped left is read before anything can take its place.
  const found = asFound(home);
  const { holder } = found;
  let { record } = found;
  // A live process that holds the state: not "already off", however old its state looks.
  const held = record !== undefined && holder === record.pid && ownProcessAlive(holder);
  // One dated ahead of the clock says nothing of its age, so it is taken for a running one.
  const beats = (at: number) => isFresh(at) || isAhead(at);
  let running: WatchRecord | undefined =
    held && record !== undefined && beats(record.at) ? record : undefined;
  // On Windows the record is renamed, not removed: nothing starts from that name, and the check of
  // the home sees the file with its own access list. It is read only after that. Elsewhere each
  // file's owner and mode are checked as it is read.
  const windows = onWindows(io);
  const staged = asideFile();
  // Nothing is read or removed in another folder that is put in its place while this waits.
  const at = movement(io, home, context.given);
  const elsewhere = () =>
    at.moved()
      ? `${visible(context.given)} led to another folder while this ran, so nothing more was done there.`
      : undefined;
  const refuseElsewhere = () => {
    const why = elsewhere();
    if (why !== undefined) fail(`${UNCONFIRMED}\n${why}`, EXIT.auth);
  };
  if (windows) clearAside(home);
  let kept = windows ? undefined : readKept(home);
  let setAside = false;
  // Without its lock the publisher sends nothing more, and the page shows no mark.
  const lock = join(home, WATCH_LOCK_FILE);
  /**
   * The task of a record that was set aside in a home that does not pass, left to the person. It is
   * named by this home's own name and file alone: what such a home says is neither acted on,
   * printed nor looked up.
   */
  const taskByName = (): string => {
    const own = setAside ? planFor(io, home) : "";
    return typeof own === "string"
      ? ""
      : `The task ${own.name} may still be in the Task Scheduler. It shares nothing without its record. This home cannot be trusted, so look at the task yourself before you remove it:\n  ${removal(own, true).map(visible).join("\n  ")}`;
  };
  // With the record goes the yes: from here on nothing starts again by itself. Each on its own,
  // as one that cannot go must not keep the other.
  const end = async (read: () => Kept | undefined) => {
    const stuck = [join(home, KEEP_FILE), lock].flatMap((path) => {
      try {
        if (windows && path !== lock) setAside = setRecordAside(home, staged) || setAside;
        else rmSync(path, { force: true });
        return [];
      } catch (error) {
        return [{ path, code: (error as NodeJS.ErrnoException).code }];
      }
    });
    if (stuck.length === 0) return;
    const what = stuck.map(({ path, code }) => `${path} cannot be removed (${code})`).join(", ");
    // What was read says who is sharing only in a home that passes, looked at anew.
    const unchecked = failedHome(io, home, true) ?? elsewhere();
    // The service is taken away all the same, which ends what it runs. Not by the record of a
    // home that does not pass.
    const keep =
      unchecked === undefined
        ? (keptHere(io, home, read()) ?? (setAside ? unreadTask(io, home) : undefined))
        : undefined;
    // The record goes, and nothing else tells of a task that is left.
    const left =
      keep?.plan.task === undefined
        ? undefined
        : leftTask(keep, readsTask(io, keep.plan, refuseElsewhere));
    const rest =
      keep?.ours !== true || left !== undefined
        ? []
        : await takeAway(home, keep.plan, io.services, io.checkWindows, true, refuseElsewhere);
    if (unchecked !== undefined) {
      const named = at.moved() ? "" : taskByName();
      fail(`${what}. ${unchecked}${named === "" ? "" : `\n${named}`}`, EXIT.auth);
    }
    const on = running !== undefined && stuck.some(({ path }) => path === lock);
    fail(
      `${on ? "Sharing is still on: " : ""}${what}. Make the folder writable and run this again${
        on ? `, or end process ${running?.pid}` : ""
      }.${rest.length === 0 ? "" : ` Also by hand:\n  ${rest.join("\n  ")}`}${left ? ` ${left}` : ""}`,
      windows ? EXIT.auth : EXIT.failure,
    );
  };
  /** What this run set aside, for a home that has passed. */
  const aside = () => (setAside ? readKept(home, staged) : undefined);
  /** Removes what this run set aside, and says so where it cannot go. */
  const asideStays = (): boolean => {
    const code = windows && !at.moved() ? clearAside(home, staged) : undefined;
    if (code === undefined) return false;
    io.stdout(
      `${visible(join(home, staged))} cannot be removed (${code}). It is never read, yet the home may fail its check while it is there: remove it yourself.\n`,
    );
    return true;
  };
  /** Nothing is shared, and what a home that does not pass says is not acted on. */
  const leftToThePerson = (why: string): number => {
    // The state stays: a publisher may have started meanwhile, and it says nothing without a lock.
    io.stdout("Sharing is off.\n");
    const named = taskByName();
    if (named !== "") io.stdout(`${named}\n`);
    const stays = asideStays();
    // By the name that the person knows it by. Moving the home away would be for nothing.
    const said = stays ? why : why.replace(ASIDE_FILE, KEEP_FILE);
    const gone = `${KEEP_FILE} is removed now, so the home need not be moved away for it. \`taskville doctor\` says whether more is wrong.\n`;
    io.stderr(`${said}\n${said === why ? "" : gone}`);
    return stays ? EXIT.failure : EXIT.ok;
  };
  // Where another account could have put another folder at the path, that lock proves nothing.
  // Looked at anew: an answer from before has not seen the record that was set aside.
  const refuseUntrusted = () => {
    const way = { platform: io.platform, run: io.checkWindows, fresh: true };
    const untrusted = untrustedWay(home, way) ?? elsewhere();
    if (untrusted !== undefined) fail(`${UNCONFIRMED}\n${untrusted}`, EXIT.auth);
  };
  let refusal: string | undefined;
  try {
    // The record is still where it was if it could not be renamed.
    await end(() => (windows ? (readKept(home) ?? aside()) : kept));
    refuseUntrusted();
    // Without its lock nothing is shared, whatever else the home holds.
    refusal = failedHome(io, home);
    refuseElsewhere();
    if (windows && refusal === undefined) kept = aside();
  } finally {
    // Whatever the check said.
    if (windows && !at.moved()) clearAside(home, staged);
  }
  if (refusal !== undefined) return leftToThePerson(refusal);

  // One that `--keep` is writing just now sees its record gone and takes back what it wrote.
  // On Windows one that could not be read still says that there may be a task.
  let unread = setAside && kept === undefined;
  const nothing = kept === undefined && !unread && keptHere(io, home, kept) === undefined;
  const keeping = !nothing || thereIs(join(home, KEEP_LOCK_FILE));
  // Where there is no home, nothing is writing into it, and none is made.
  const release =
    keeping && existsSync(home)
      ? await takeKeepLock(
          home,
          KEEP_WAIT_MS,
          "Sharing has stopped and does not come back, but what keeps it may still be installed: run `taskville watch off` again. Another `taskville watch on --keep` or `watch off` is still at work on this home.",
          refuseElsewhere,
        )
      : undefined;
  try {
    // One written while this waited counts too.
    let written = kept;
    if (release !== undefined) {
      refuseElsewhere();
      // The first says nothing of what is kept once another took its place, be it unreadable.
      const latest = () =>
        thereIs(join(home, KEEP_FILE)) ? readKept(home) : setAside ? aside() : kept;
      if (!windows) written = latest();
      // The one that was waited for may have started a service, with a lock of its own.
      const later = sharing(home);
      if (later !== undefined) {
        running = later;
        record = readRecord(home);
      }
      setAside = false;
      await end(() => (windows ? latest() : written));
      // The lock that went now may not be the publisher's either.
      if (windows) refuseUntrusted();
      if (setAside) {
        // Judged as the first was: what was found for the home before says nothing of this one.
        const why = failedHome(io, home);
        refuseElsewhere();
        if (why !== undefined) return leftToThePerson(why);
        written = aside();
        unread = written === undefined;
      }
    }

    const there = () =>
      record !== undefined && readRecord(home)?.run === record.run && ownProcessAlive(record.pid);
    const beating = record !== undefined && beats(record.at);
    if (beating) {
      // By the clock that no setting moves.
      const deadline = performance.now() + OFF_WAIT_MS;
      while (there() && performance.now() < deadline) await sleep(100);
      refuseElsewhere();
    }
    const left = beating && there();
    const now = readRecord(home);
    if (!left && (now === undefined || now.run === record?.run)) removeRecord(home);
    io.stdout(running === undefined && !held ? "Sharing is already off.\n" : "Sharing is off.\n");
    if (left) {
      io.stdout(
        `The \`taskville watch on\` process (number ${record?.pid}) has not ended yet. It sends nothing more, and ends by itself when it runs again.\n`,
      );
    }
    const code = keeping ? await takeKept(io, home, written, unread, refuseElsewhere) : EXIT.ok;
    return asideStays() ? EXIT.failure : code;
  } finally {
    if (!at.moved()) {
      if (windows) clearAside(home, staged);
      release?.();
    }
  }
}

/** Takes away what keeps the sharing, and says what went and what is left. */
async function takeKept(
  io: WatchIo,
  home: string,
  kept: Kept | undefined,
  unread: boolean,
  /** Throws once the home is another folder. */
  still: () => void,
): Promise<number> {
  // The file is looked at only now, after all the waiting.
  const keep = keptHere(io, home, kept);
  if (keep === undefined) {
    const unnamed = unread ? unreadTask(io, home) : undefined;
    if (unnamed !== undefined) return takeTask(io, home, unnamed, still);
    if (kept === undefined) return EXIT.ok;
    // The yes is taken back; no file is touched that could not be told to be ours.
    const why = planFor(io, home, kept) as string;
    // On Windows a task may be there without its file.
    const own = onWindows(io) ? unreadTask(io, home) : keptHere(io, home, undefined);
    const also =
      own === undefined
        ? ""
        : own.plan.task !== undefined
          ? leftTask(own, readsTask(io, own.plan, still))
          : `A service under this home's own name is there too; see that it is yours, then remove it:\n  ${removal(own.plan).map(visible).join("\n  ")}`;
    io.stdout(
      `It no longer comes back by itself. ${visible(why)} Nothing of the system's was removed.${also ? ` ${also}` : ""}\n`,
    );
    return EXIT.failure;
  }
  const { plan } = keep;
  if (plan.task !== undefined) return takeTask(io, home, keep, still);
  const { file, link } = plan;
  if (!keep.ours) {
    // A link that points at nothing enables nothing, whoever made it.
    if (link !== undefined && thereIs(link) && !existsSync(link)) rmSync(link, { force: true });
    if (!thereIs(file)) {
      // Only a link that leads elsewhere is left by now.
      for (const line of removal(plan)) io.stdout(`${visible(line)}\n`);
      return EXIT.ok;
    }
    const from = keep.kept?.home ?? home;
    const moved = from === keep.home ? "" : `, which was moved or copied from ${visible(from)}`;
    io.stdout(
      `${visible(file)} is left alone: it is not what \`--keep\` wrote for this home${moved}. To remove it yourself:\n  ${removal(plan).map(visible).join("\n  ")}\n`,
    );
    return EXIT.ok;
  }
  const written = existsSync(file);
  const byHand = await takeAway(home, plan, io.services);
  if (!existsSync(file)) {
    io.stdout(`It no longer comes back by itself${written ? `: removed ${file}` : ""}.\n`);
  }
  if (byHand.length === 0) return EXIT.ok;
  io.stdout(
    `Not all of it could be taken away. It sends nothing more either way. To finish by hand:\n  ${byHand.join("\n  ")}\n`,
  );
  return EXIT.failure;
}

/** The task, read before anything is looked up in the home: `still` throws where that changed. */
function readsTask(io: WatchIo, plan: Plan, still: () => void) {
  if (plan.task === undefined) return undefined;
  const task = readTask(plan.name, io.checkWindows);
  still();
  return task;
}

/** Whether the task that is there is another than the one that was written. */
const isChanged = (plan: Plan, task: ReturnType<typeof readTask>): boolean =>
  plan.task !== undefined && task !== undefined && task !== "none" && !isWritten(task, plan.task);

/**
 * What is said of a task that is left where it is, empty where nothing of it is there; undefined
 * for this home's own as it was written, which is to be taken away.
 */
function leftTask(
  { kept, plan, home: named }: KeptHere,
  task: ReturnType<typeof readTask>,
): string | undefined {
  const why =
    kept === undefined
      ? "Nothing is kept for this home, yet something of its name is there; see that it is yours."
      : kept.home !== named
        ? `The task ${plan.name} is left alone: it was written for ${visible(kept.home)}, which this home was moved or copied from.`
        : isChanged(plan, task)
          ? `The task ${plan.name} is left alone: it is not what \`--keep\` wrote for this home.`
          : undefined;
  if (why === undefined) return undefined;
  // Where that cannot be told, it may be there.
  const commands = removal(plan, task !== "none").map(visible);
  return commands.length === 0 ? "" : `${why} To remove it yourself:\n  ${commands.join("\n  ")}`;
}

/** Of a record that cannot be read, there may still be a task of this home's own name. */
function unreadTask(io: WatchIo, home: string): KeptHere | undefined {
  const plan = planFor(io, home);
  return typeof plan === "string" ? undefined : { kept: undefined, plan, home, ours: false };
}

/**
 * `takeKept` on Windows, where the task is what brings it back: only the task that the record says
 * was written is removed, and every other of this name is left and named.
 */
async function takeTask(
  io: WatchIo,
  home: string,
  keep: KeptHere,
  still: () => void,
): Promise<number> {
  const { plan } = keep;
  const task = readsTask(io, plan, still);
  const left = leftTask(keep, task);
  if (left !== undefined) {
    if (left !== "") io.stdout(`${left}\n`);
    return EXIT.ok;
  }
  const had = [
    ...(task === "none" ? [] : [`the task ${plan.name}`]),
    ...(thereIs(plan.file) ? [plan.file] : []),
  ];
  const byHand = await takeAway(home, plan, io.services, io.checkWindows, true, still);
  if (byHand.length === 0) {
    const removed = had.length === 0 ? "" : `: removed ${had.join(" and ")}`;
    io.stdout(`It no longer comes back by itself${removed}.\n`);
    return EXIT.ok;
  }
  io.stdout(
    `Not all of it could be taken away. It sends nothing more either way. To finish by hand:\n  ${byHand.join("\n  ")}\n`,
  );
  return EXIT.failure;
}

/**
 * What is where an earlier `--keep` wrote for this home. It is this home's, to take away, only
 * where the record names this home and the file is byte for byte what it says was written, or gone.
 */
function keptHere(io: WatchIo, home: string, kept: Kept | undefined) {
  // The record's own path for this folder, which its file is written with: a linked parent gives
  // a home two.
  const named = kept !== undefined && sameFolder(io, kept.home, home) ? kept.home : home;
  const plan = planFor(io, named, kept);
  if (typeof plan === "string") return undefined;
  const linked = plan.link !== undefined && thereIs(plan.link);
  if (kept === undefined && !thereIs(plan.file) && !linked) return undefined;
  // On Windows the task is looked at where it is taken away, not the file it was made from.
  const unchanged = plan.task !== undefined || fileState(plan) !== "other";
  return { kept, plan, home: named, ours: kept?.home === named && unchanged };
}

type KeptHere = NonNullable<ReturnType<typeof keptHere>>;

/** On Windows a recorded path that leads off this computer's drives is not looked along. */
function sameFolder(io: Io, recorded: string, home: string): boolean {
  if (recorded === home) return true;
  if (onWindows(io) && wayProblem(recorded, io.checkWindows) !== undefined) return false;
  try {
    return realpathSync.native(recorded) === realpathSync.native(home);
  } catch {
    return false;
  }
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

/** What `status` says about coming back: from files alone. */
function comingBack(io: WatchIo, home: string, on: boolean) {
  const read = readKept(home);
  const here = keptHere(io, home, read);
  if (here === undefined) {
    if (read === undefined) return { text: "" };
    const why = planFor(io, home, read) as string;
    return {
      text: `It is kept, as written in ${visible(read.file)}, and it cannot tell whether it comes back: ${visible(why)}\n`,
      json: { file: read.file, problems: [why] },
    };
  }
  const { kept, plan } = here;
  if (kept === undefined) {
    const how =
      plan.task === undefined
        ? "removes a link that points at nothing, and says how to remove the rest"
        : "says how to remove it";
    return {
      text: `${thereIs(plan.file) ? plan.file : plan.link} is there, though nothing is kept for this home: \`taskville watch off\` ${how}.\n`,
    };
  }
  const view = io.services?.view;
  const platform = io.platform ?? process.platform;
  const { node, script } = kept;
  // On Windows the scheduler is asked for the task, which is what brings it back.
  const task = plan.task === undefined ? undefined : readTask(plan.name, io.checkWindows);
  const problems = [
    ...keptProblems(here.home, kept, { platform, node, script, view, check: io.checkWindows }).why,
    // A moved home's file is another's, and said so above.
    ...(kept.home !== here.home
      ? []
      : plan.task === undefined
        ? startProblems(plan, view)
        : task === undefined
          ? []
          : taskProblems(plan, task)),
  ];
  if (plan.task !== undefined && task === undefined && problems.length === 0) {
    const why = "The Task Scheduler does not answer.";
    return {
      text: `It is kept, by the task ${plan.name}, and it cannot tell whether it comes back: ${why}\n`,
      json: { file: plan.file, problems: [why] },
    };
  }
  const comesBack = problems.length === 0;
  const stopped = on ? "" : `It is not running now. To see why: ${plan.why}\n`;
  // Updated beside the old one, it comes back all the same, with what was there before.
  const services = servicesFor(io);
  const other =
    services !== undefined && (kept.node !== services.node || kept.script !== services.script)
      ? `It starts the Node at ${visible(kept.node)} and the Taskville at ${visible(kept.script)}, not the ones this command runs on. \`taskville watch off\`, then \`${keepAgain(kept)}\`, changes that.\n`
      : "";
  const how =
    plan.task === undefined
      ? `after a restart, as written in ${plan.file}`
      : `when you log in after a restart, by the task ${plan.name} in the Task Scheduler`;
  const text = comesBack
    ? `It comes back by itself ${how}. \`taskville watch off\` ends that too.\n${other}${stopped}`
    : `It will not come back by itself:\n  ${problems.map(visible).join("\n  ")}\n\`taskville watch off\`, then \`${keepAgain(kept)}\`, writes it anew.\n${stopped}`;
  return { text, json: { file: plan.file, comesBack, problems } };
}

async function status(io: WatchIo, args: string[]): Promise<number> {
  const { context } = parseCommand(io, args, {}, STATUS, { refused: turnedAway });
  const { home } = context;
  const refusal = failedHome(io, home);
  if (refusal !== undefined) fail(refusal, EXIT.auth);
  // A state dated ahead when first looked at may no longer seem so after the wait for its beat.
  const looked = Date.now();
  const { on, record, unread } = await lookForSharing(home, io.signal);
  // Only a lock that is not there says that there is none.
  if (unread !== undefined) {
    fail(`Cannot tell whether this computer is shared: ${unreadable(home, unread)}`);
  }
  // Where the date is why it cannot be told more, that is said in one sentence.
  // The 10 s are for one that runs. Of one that has ended, no time after now is its end.
  const ahead =
    record !== undefined &&
    (on === false
      ? Math.floor(record.at) > Date.now()
      : on === undefined && isAhead(record.at, looked));
  // A kept publisher waits for the engine; that no page shows it then says nothing more.
  const waiting =
    readKept(home) !== undefined && record?.problems.includes("engine_unreachable") === true;
  const codes = (record?.problems ?? []).filter((code) => !(waiting && code === "not_shown"));
  const keep = readKept(home) !== undefined;
  const problems = codes.map((code) => ({
    code,
    message: problemSentence(code, { home, relay: record?.relay ?? "", keep }),
  }));
  const unsure =
    on === undefined && record !== undefined
      ? `Sharing may be on: process ${record.pid} holds it and has not renewed its state while this looked.`
      : undefined;
  const dated = "Its state is dated ahead of this computer's clock.";
  // What was sent is bytes of the safe list; a file written by another hand is made harmless.
  const sent =
    record?.sent === undefined
      ? undefined
      : { at: record.sent.at, body: visible(record.sent.body) };

  // A `watch on` in a terminal is not the service.
  const back = comingBack(io, home, on !== false && record?.kept === true);
  if (context.json) {
    if (unsure !== undefined) {
      const message = `${unsure} \`taskville watch off\` ends it for certain.${ahead ? ` ${dated}` : ""}`;
      problems.push({ code: "not_renewed" as PublisherProblem, message });
    }
    printJson(io, {
      // Not `false` where that cannot be told: something may still be sending.
      sharing: on ?? null,
      ...(record === undefined ? {} : { since: record.since, relay: record.relay }),
      ...(record?.answer === undefined ? {} : { answer: record.answer }),
      ...(record?.refusedSince === undefined ? {} : { refusedSince: record.refusedSince }),
      ...(sent === undefined ? {} : { sent }),
      ...(back.json === undefined ? {} : { kept: back.json }),
      problems,
    });
    return EXIT.ok;
  }
  const leaves = record !== undefined && relayAddress(record.relay)?.tls === true;
  if (on === true && record !== undefined) {
    io.stdout(`Sharing is on since ${record.since}, to ${record.relay}.\n`);
    if (leaves) io.stdout(`This leaves your computer: it is sent to ${record.relay}.\n`);
    io.stdout(`${taking(record)}\n`);
  } else if (unsure !== undefined && record !== undefined) {
    io.stdout(
      `${unsure}\nIt was on since ${record.since}, to ${record.relay}. \`taskville watch off\` ends it for certain.\n`,
    );
    if (leaves) io.stdout(`This leaves your computer: what it sends goes to ${record.relay}.\n`);
    if (ahead) io.stdout(`${dated}\n`);
  } else {
    io.stdout("Sharing is off.\n");
    if (record === undefined) {
      io.stdout(back.text);
      return EXIT.ok;
    }
    const until = ahead ? "" : ` to about ${new Date(record.at).toISOString()}`;
    io.stdout(`It last ran from ${record.since}${until}, to ${record.relay}.\n`);
    if (ahead) {
      io.stdout(
        "When it ended cannot be told: its state is dated ahead of this computer's clock.\n",
      );
    }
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
  io.stdout(back.text);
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
    if (!(error instanceof CliError)) throw ofHome(home, error);
    return fail(
      `Another \`taskville watch name\` holds ${join(home, NAMES_LOCK_FILE)}; try again.`,
    );
  }
  try {
    setName(home, of, chosen);
  } catch (error) {
    throw unwritten(home, NAMES_FILE, error);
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
    const names = namesOf(home);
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
