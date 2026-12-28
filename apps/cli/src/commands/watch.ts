// `taskville watch on|off|status|name` (M12.05, contracts/cli.md): the watch-only live view of this
// computer. On is visible, off is one command: `on` shows what it would send and asks, runs in the
// foreground as `start` does, and the local page shows "Shared" while it runs.

import { randomUUID } from "node:crypto";
import { lstatSync, rmSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { type Readable, Writable } from "node:stream";
import { setTimeout as sleep } from "node:timers/promises";
import type { ProjectsResponse } from "@taskville/protocol";
import { LiveEngineClient } from "../city-stream.ts";
import { discoverUrl, type Io, parseCommand, printJson } from "../context.ts";
import { CliError, EXIT } from "../errors.ts";
import { type Names, readNames, setName } from "../watch/names.ts";
import {
  type Preview,
  type Publisher,
  preview,
  problemSentence,
  start,
} from "../watch/publisher.ts";
import { RIG_KEY_FILE, storeRigKey } from "../watch/secrets.ts";
import {
  lockHolder,
  ownProcessAlive,
  readRecord,
  removeRecord,
  STALE_MS,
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
/** How long `off` waits for the publisher to end: it has at most a few seconds of goodbye. */
const OFF_WAIT_MS = 6_000;
/** How long the engine gets to say whether its page shows the sharing. */
const HEALTH_MS = 5_000;
/** Longer than any rig key. What is read past it is no key. */
const SECRET_MAX = 512;

const ON = "taskville watch on [--relay <url>] [--yes] [--home <dir>]";
const OFF = "taskville watch off [--home <dir>]";
const STATUS = "taskville watch status [--json] [--home <dir>]";
const NAME = "taskville watch name [(--project <id> | --sessions) --name <name>] [--home <dir>]";

export interface WatchIo extends Io {
  /** Reads a secret: asked without showing it on a terminal, else one line of standard input. */
  readSecret?: ((question: string) => Promise<string | undefined>) | undefined;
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

/** An engine's own text on the terminal, with nothing in it that acts on the terminal. */
const visible = (text: string): string => text.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, "\u{FFFD}");

/** What the engine found in the home says, under the CLI token. */
function fromEngine<T>(io: Io, home: string, path: string): Promise<T> {
  const url = discoverUrl(io, home);
  if (url === undefined) {
    fail("No engine is running; `taskville start` runs one", EXIT.unreachable);
  }
  const client = new LiveEngineClient({ url: url as string, home, signal: io.signal });
  return client.json<T>("GET", path);
}

/**
 * `/health` answers 503 where the engine cannot read its database, with the same body otherwise:
 * it says the same about sharing.
 */
class HealthClient extends LiveEngineClient {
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
  const client = new HealthClient({ url, home, signal });
  const health = await client.json<{ sharing?: { run?: unknown } }>("GET", "/health");
  return health?.sharing?.run === run;
}

const projects = async (io: Io, home: string): Promise<ProjectsResponse["projects"]> =>
  (await fromEngine<ProjectsResponse>(io, home, "/v1/projects")).projects;

const alreadyOn = (record: WatchRecord): never =>
  fail(
    `Sharing is already on since ${record.since}, to ${record.relay}. \`taskville watch off\` ends it.`,
  );

// --- on ---

async function on(io: WatchIo, args: string[]): Promise<number> {
  const { values, context } = parseCommand(
    io,
    args,
    { relay: { type: "string" }, yes: { type: "boolean" } },
    ON,
  );
  const { home } = context;
  const relay = typeof values.relay === "string" ? values.relay : DEFAULT_RELAY;
  const running = sharing(home);
  if (running !== undefined) alreadyOn(running);

  const names = readNames(home);
  const shown = await preview({ home, relay, names, signal: io.signal });
  show(io, relay, shown, names, await projects(io, home));

  if (values.yes !== true) {
    if (io.confirm === undefined) {
      fail("not a terminal, so nothing was sent; review what is above and rerun with --yes");
    }
    const yes = await (io.confirm as (question: string) => Promise<boolean>)(
      `Turn sharing on and send this to ${relay}?`,
    );
    if (!yes) fail("not confirmed; nothing was sent");
  }
  await keepKey(io, home);
  return share(io, home, relay);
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
  io.stdout(`Sharing would send what this computer's agents do to ${relay}.\n\n`);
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

/** Asks for the rig's key where the home has none, and stores it. */
async function keepKey(io: WatchIo, home: string): Promise<void> {
  try {
    lstatSync(join(home, RIG_KEY_FILE));
    return;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  const key = await io.readSecret?.("Rig key, as the relay's `add` showed it: ");
  if (key === undefined || key === "") {
    fail("no rig key came, so nothing was sent", EXIT.auth);
  }
  storeRigKey(home, (key as string).trim());
}

/** The publisher's lock. One whose state is no longer renewed is not alive, whatever its number. */
async function takeLock(home: string): Promise<() => void> {
  try {
    return await acquireLock(home, {
      file: WATCH_LOCK_FILE,
      waitMs: 0,
      pidAlive: (pid) => {
        const record = readRecord(home);
        const silent = record?.pid === pid && Date.now() - record.at >= STALE_MS;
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

/** Publishes until Ctrl-C, `watch off` or a refused key. */
async function share(io: WatchIo, home: string, relay: string): Promise<number> {
  const release = await takeLock(home);
  let publisher: Publisher | undefined;
  const run = randomUUID();
  /** Once said to be on. Before that, the refusal below says it. */
  let started = false;
  try {
    publisher = start({
      home,
      relay,
      // Read before each send, so that a new name takes effect by itself.
      names: () => readNames(home),
      // Under the very test by which the local page shows "Shared".
      allowed: () => sharing(home)?.pid === process.pid,
      shows: (stop) => shownByEngine(io, home, run, stop),
      log: (code) => {
        if (started || code !== "not_shown") {
          io.stderr(`${problemSentence(code, { home, relay })}\n`);
        }
      },
    });
    const { since } = publisher.status();
    const record = (): WatchRecord => {
      const { engine, sent, answer, problems } = (publisher as Publisher).status();
      return {
        pid: process.pid,
        run,
        since,
        relay,
        engine,
        ...(sent === undefined ? {} : { sent }),
        ...(answer === undefined ? {} : { answer }),
        problems,
      };
    };
    writeRecord(home, record());

    // Ctrl-C, or the lock gone or another's: `watch off`.
    const over = () => io.signal?.aborted === true || lockHolder(home) !== process.pid;
    const pause = (ms: number) => sleep(ms, undefined, { signal: io.signal }).catch(() => {});
    let shown: boolean | undefined;
    void publisher.look().then((yes) => {
      shown = yes;
    });
    while (shown === undefined && !over()) await pause(100);
    if (!over()) {
      if (shown === false) {
        removeRecord(home);
        fail(
          "The running engine did not say that its page shows this sharing, so no state was sent: it may be older than this command, not answering, or serving another home. Restart it with `taskville start`",
        );
      }
      started = true;
      io.stdout(
        `Sharing is on since ${since}. Ctrl-C here or \`taskville watch off\` ends it; the local page shows "Shared".\n`,
      );
    }
    while (!over() && publisher.status().state === "running") {
      await pause(BEAT_MS);
      if (lockHolder(home) !== process.pid) break;
      void publisher.look();
      writeRecord(home, record());
    }
    await publisher.stop();
    if (publisher.status().state === "bad_key") {
      // Kept, so that `status` can say why it ended.
      writeRecord(home, record());
      return EXIT.auth;
    }
    if (readRecord(home)?.pid === process.pid) removeRecord(home);
    io.stdout("Sharing is off.\n");
    return EXIT.ok;
  } finally {
    await publisher?.stop();
    release();
  }
}

// --- off ---

async function off(io: Io, args: string[]): Promise<number> {
  const { context } = parseCommand(io, args, {}, OFF);
  const { home } = context;
  const running = sharing(home);
  // Without its lock the publisher sends nothing more, and the page shows no mark.
  rmSync(join(home, WATCH_LOCK_FILE), { force: true });

  const record = readRecord(home);
  const there = () => {
    const now = readRecord(home);
    return now?.pid === record?.pid && now !== undefined && ownProcessAlive(now.pid);
  };
  const fresh = record !== undefined && Date.now() - record.at < STALE_MS;
  if (fresh) {
    const deadline = Date.now() + OFF_WAIT_MS;
    while (there() && Date.now() < deadline) await sleep(100);
  }
  const left = fresh && there();
  if (!left) removeRecord(home);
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
  if (problems.includes("relay_unreachable")) return "The relay does not answer.";
  return answer === undefined ? "The relay has not answered yet." : `The relay answered ${answer}.`;
}

async function status(io: Io, args: string[]): Promise<number> {
  const { context } = parseCommand(io, args, {}, STATUS);
  const { home } = context;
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
      ...(sent === undefined ? {} : { sent }),
      problems,
    });
    return EXIT.ok;
  }
  if (running !== undefined) {
    io.stdout(`Sharing is on since ${running.since}, to ${running.relay}.\n`);
    io.stdout(`${taking(running)}\n`);
  } else {
    io.stdout("Sharing is off.\n");
    if (last === undefined) return EXIT.ok;
    const until = new Date(last.at).toISOString();
    io.stdout(`It last ran from ${last.since} to about ${until}, to ${last.relay}.\n`);
  }
  io.stdout(
    sent === undefined
      ? "The relay has taken nothing from it.\n"
      : `Last sent at ${sent.at}:\n${sent.body}\n`,
  );
  for (const { message } of problems) io.stdout(`${message}\n`);
  return EXIT.ok;
}

// --- name ---

async function name(io: Io, args: string[]): Promise<number> {
  const { values, context } = parseCommand(
    io,
    args,
    { project: { type: "string" }, sessions: { type: "boolean" }, name: { type: "string" } },
    NAME,
  );
  const { home } = context;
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
  if (id === undefined) setName(home, "sessions", chosen);
  else {
    const project = (await projects(io, home)).find((p) => p.id === id);
    if (project === undefined) {
      fail(`Unknown project ${JSON.stringify(id)}; see taskville project list`, EXIT.notFound);
    }
    setName(home, { project: id }, chosen);
    what = `${visible((project as { name: string }).name)} is`;
  }
  io.stdout(`${what} now shown to others as ${JSON.stringify(chosen)}.\n`);
  return EXIT.ok;
}

// --- reading the key ---

/** Asks on the terminal and shows nothing of what is typed. Ctrl-C and Ctrl-D give nothing. */
export function askHidden(
  question: string,
  input: Readable,
  output: { write(text: string): unknown },
): Promise<string | undefined> {
  output.write(question);
  // Readline takes the terminal out of echoing; what it would show itself goes nowhere.
  const nowhere = new Writable({ write: (_chunk, _encoding, done) => done() });
  const lines = createInterface({ input, output: nowhere, terminal: true, historySize: 0 });
  return new Promise((resolve) => {
    let typed: string | undefined;
    lines.once("line", (line) => {
      typed = line.trim();
      lines.close();
    });
    lines.once("SIGINT", () => lines.close());
    lines.once("close", () => {
      output.write("\n");
      resolve(typed === "" ? undefined : typed);
    });
  });
}

/** The first line of a pipe or a file, and no more of it. */
export async function firstLine(input: Readable): Promise<string | undefined> {
  let text = "";
  for await (const chunk of input) {
    text += String(chunk);
    if (text.includes("\n") || text.length > SECRET_MAX) break;
  }
  const line = (text.split("\n")[0] ?? "").trim();
  return line === "" || line.length > SECRET_MAX ? undefined : line;
}
