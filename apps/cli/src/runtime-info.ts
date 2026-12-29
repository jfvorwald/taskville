// The running engine's record, `<home>/engine.json`: who writes it is `serve`, who trusts it is
// whatever asks that engine anything: the commands and the desktop app. Here too is how they reach
// it: straight to 127.0.0.1.
import { randomBytes, timingSafeEqual } from "node:crypto";
import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync } from "node:fs";
import { Agent, type IncomingMessage, request } from "node:http";
import { join } from "node:path";
import { Readable } from "node:stream";
import { engineProof, PROOF_BYTES } from "@taskville/engine/src/auth/proof.ts";
import {
  privateHomeProblem,
  type RunPowerShell,
  runPowerShell,
  wayProblem,
} from "@taskville/engine/src/config/private-files.ts";
import { privateDirProblem } from "./commands/install-files.ts";

/** `<home>/engine.json`: the running engine's address, for the next `start` to find. */
export interface RuntimeInfo {
  url: string;
  pid: number;
  startedAt: string;
  /** True when the engine reads the p key, so "already running" can say how to get a new link. */
  keyListener?: boolean;
  /** This start's key: the engine proves on `/health` that it holds it (M13.04). */
  proof?: string;
}

/** What a record says, as far as it is believed. */
export interface EngineRecord {
  origin: string;
  pid: number;
  startedAt: string;
  keyListener: boolean | undefined;
  /** Undefined: the engine is one from before keys. */
  proof: string | undefined;
}

/**
 * Why nothing is taken from a home and nothing started for it: another account could have written
 * it, or its engine does not answer.
 */
export interface Refused {
  refused: string;
}

export const RUNTIME_FILE = "engine.json";

/**
 * The loopback origin in an `engine.json` url, or undefined for anything else: the file is
 * untrusted input, so no other host, scheme, path, query or user info is ever fetched or printed.
 */
function loopbackOrigin(raw: string): string | undefined {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return undefined;
  }
  const plain = url.pathname === "/" && url.search === "" && url.hash === "";
  const noUser = url.username === "" && url.password === "";
  if (!plain || !noUser || !/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(url.origin)) {
    return undefined;
  }
  // The engine listens on IPv4 loopback; `localhost` may mean whoever holds the port on [::1].
  return url.origin.replace("//localhost:", "//127.0.0.1:");
}

/** An engine's refusal is one short line: a longer answer is not one, and is read no further. */
async function shortBody(response: Response): Promise<string> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of response.body ?? []) {
    size += chunk.length;
    if (size > 4096) return "";
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

/** What came of asking an address who it is. "no answer": nothing came in time. */
export type Answer = "proved" | "wrong" | "no answer";

/** Asked once more where nothing came, so that one slow moment is not taken for silence. */
async function askTwice(ask: () => Promise<boolean>): Promise<Answer> {
  for (let asked = 1; ; asked++) {
    try {
      return (await ask()) ? "proved" : "wrong";
    } catch (error) {
      // Refused, cut off or unreadable is an answer, and not the engine's.
      if ((error as Error).name !== "TimeoutError") return "wrong";
      if (asked === 2) return "no answer";
    }
  }
}

/** A connection that is gone takes no request: nothing of it left, and it is not made again. */
export class ConnectionGone extends Error {}

/**
 * One connection and no second, so that what proved itself on it is what the token is then sent to.
 * An agent of its own: the global one follows the proxy settings of the environment
 * (`NODE_USE_ENV_PROXY`), and the proxy would be given what is sent.
 */
export function oneConnection(): Agent {
  const agent = new Agent({ keepAlive: true, maxSockets: 1 });
  const connect = agent.createConnection.bind(agent);
  let made = false;
  agent.createConnection = (options, done) => {
    if (made) return void done?.(new ConnectionGone(), undefined as never);
    made = true;
    return connect(options, done);
  };
  return agent;
}

/** How long the head of an answer is waited for, as `fetch` waits. */
const ANSWER_MS = 300_000;

/**
 * One request on `connection` to 127.0.0.1, whatever host `url` names. No redirect is followed: an
 * answer from elsewhere says nothing about this address, and is sent nothing.
 */
export function direct(
  url: string,
  init: { method?: string; headers?: Record<string, string>; body?: string; signal?: AbortSignal },
  connection: Agent,
): Promise<IncomingMessage> {
  const { port, pathname, search } = new URL(url);
  const { body, ...options } = init;
  return new Promise((resolve, reject) => {
    const to = { host: "127.0.0.1", port, path: `${pathname}${search}`, agent: connection };
    const sent = request({ ...to, ...options }, resolve);
    const limit = setTimeout(() => sent.destroy(), ANSWER_MS);
    const failed = (error: Error) => reject(init.signal?.aborted ? init.signal.reason : error);
    sent.on("response", () => clearTimeout(limit));
    // On `close` too: a 101 ends a request with neither an answer nor an error.
    sent.on("error", failed).on("close", () => {
      clearTimeout(limit);
      failed(new Error("The connection closed with no answer"));
    });
    sent.end(body);
  });
}

/** What `direct` got, as `fetch` would give it. */
export function asResponse(incoming: IncomingMessage): Response {
  const { statusCode: status = 502, statusMessage: statusText = "" } = incoming;
  const bare = status === 204 || status === 205 || status === 304;
  if (bare) incoming.resume();
  const body = bare ? null : (Readable.toWeb(incoming) as unknown as ReadableStream<Uint8Array>);
  const headers = new Headers();
  const { rawHeaders: raw } = incoming;
  for (let i = 0; i < raw.length; i += 2) headers.append(raw[i] as string, raw[i + 1] as string);
  return new Response(body, { status, statusText, headers });
}

const health = async (
  origin: string,
  connection: Agent,
  headers: Record<string, string> = {},
  stop?: AbortSignal,
): Promise<Response> => {
  const limit = AbortSignal.timeout(2000);
  const signal = stop === undefined ? limit : AbortSignal.any([stop, limit]);
  return asResponse(await direct(`${origin}/health`, { headers, signal }, connection));
};

/** An engine refuses `/health` to a caller with no credential, in a shape of its own. */
async function refusesAsEngine(origin: string): Promise<boolean> {
  const connection = oneConnection();
  try {
    const response = await health(origin, connection);
    const body = JSON.parse(await shortBody(response)) as { error?: { code?: unknown } } | null;
    return response.status === 401 && body?.error?.code === "unauthorized";
  } finally {
    connection.destroy();
  }
}

export const answersAsTaskville = (origin: string): Promise<boolean> =>
  refusesAsEngine(origin).catch(() => false);

/** A record is one short line. */
const RECORD_LIMIT = 65_536;

/** The open file's text, or "" where it is too long to be a record. */
const shortText = (fd: number, size: number): string =>
  size > RECORD_LIMIT ? "" : readFileSync(fd, "utf8");

/**
 * The record's text, undefined where there is none, or why it is not read: whoever can write it
 * says where the next request with a secret goes. Every reader of `engine.json` reads it here.
 */
export function recordText(
  home: string,
  platform: NodeJS.Platform = process.platform,
  run: RunPowerShell = runPowerShell,
): string | Refused | undefined {
  const path = join(home, RUNTIME_FILE);
  try {
    return platform === "win32" ? checkedOnWindows(home, path, run) : checkedText(home, path);
  } catch (error) {
    // Only what is not there is absent: what cannot be looked at may name anything.
    const { code } = error as NodeJS.ErrnoException;
    return code === "ENOENT" ? undefined : { refused: `cannot read ${path} (${code})` };
  }
}

/**
 * `recordText` on Windows, where no owner or mode says who may change it (M13.02): the home's access
 * check, made once in a run and only where something is recorded. The rules of the way are looked at
 * each time, for a home that was moved since the command line settled it.
 */
function checkedOnWindows(home: string, path: string, run: RunPowerShell): string | Refused {
  const away = wayProblem(home, run);
  if (away !== undefined) return { refused: away };
  if (lstatSync(home).isSymbolicLink()) return { refused: `${home} is a link; refusing to use it` };
  const found = lstatSync(path);
  // Over-long is no record, whoever may write it: nothing of it is believed, so nothing is asked.
  if (found.size > RECORD_LIMIT) return "";
  const problem = privateHomeProblem(home, { platform: "win32", run });
  if (problem !== undefined) return { refused: problem };
  if (!found.isFile()) return { refused: `${path} is not a plain file; refusing to use it` };
  const opened = openSync(path, "r");
  try {
    // Its length again: it can have grown since.
    return shortText(opened, fstatSync(opened).size);
  } finally {
    closeSync(opened);
  }
}

/** `recordText`, throwing where the file system does. */
function checkedText(home: string, path: string): string | Refused {
  const uid = process.getuid?.();
  const dir = lstatSync(home);
  const problem = privateDirProblem(home, dir, uid);
  if (problem !== undefined) {
    // The engine's own start tightens a loose mode: a home of this account with nothing recorded
    // is left to it. The look for a record throws where there is none.
    if (dir.isDirectory() && (uid === undefined || dir.uid === uid)) lstatSync(path);
    return { refused: problem };
  }
  let fd: number;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ELOOP") throw error;
    return { refused: `${path} is a link; refusing to use it` };
  }
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) return { refused: `${path} is not a plain file; refusing to use it` };
    if (uid !== undefined && stat.uid !== uid) {
      return { refused: `${path} is owned by another user` };
    }
    if ((stat.mode & 0o022) !== 0) {
      return { refused: `${path} is writable by group or other; run chmod 600 ${path} first` };
    }
    return shortText(fd, stat.size);
  } finally {
    closeSync(fd);
  }
}

/** What `<home>/engine.json` names, whether or not that engine still runs. */
export function readRecord(
  home: string,
  platform: NodeJS.Platform = process.platform,
  run?: RunPowerShell,
): EngineRecord | Refused | undefined {
  const text = recordText(home, platform, run);
  if (typeof text !== "string") return text;
  let info: Partial<RuntimeInfo>;
  try {
    const parsed: unknown = JSON.parse(text);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return undefined;
    info = parsed as Partial<RuntimeInfo>;
  } catch {
    return undefined;
  }
  const { url, pid, startedAt, proof } = info;
  if (typeof url !== "string" || typeof pid !== "number" || typeof startedAt !== "string") {
    return undefined;
  }
  const origin = loopbackOrigin(url);
  if (origin === undefined) return undefined;
  if (!Number.isInteger(pid) || pid < 1 || pid > 2147483647) return undefined;
  return {
    origin,
    pid,
    startedAt,
    keyListener: typeof info.keyListener === "boolean" ? info.keyListener : undefined,
    proof: typeof proof === "string" && PROOF_BYTES.test(proof) ? proof : undefined,
  };
}

/**
 * Whether what listens at the record's address holds the record's key: asked with a new challenge
 * each time and nothing else, so a process that has merely got the port and the number is told
 * apart. "wrong" for a record with no key. Each asking takes a new `connection`, and closes it
 * unless it proved; a proven one stays open for the caller that gave it, the last one made.
 */
export async function proves(
  { origin, proof }: Pick<EngineRecord, "origin" | "proof">,
  connection?: () => Agent,
  stop?: AbortSignal,
): Promise<Answer> {
  if (proof === undefined) return "wrong";
  return askTwice(async () => {
    const challenge = randomBytes(32).toString("base64url");
    const headers = { "Taskville-Challenge": challenge };
    const agent = connection?.() ?? oneConnection();
    let proved = false;
    try {
      const response = await health(origin, agent, headers, stop);
      // Read to its end, which frees the connection for what follows; an engine's answer is short.
      await shortBody(response);
      const given = Buffer.from(response.headers.get("taskville-proof") ?? "");
      const wanted = Buffer.from(engineProof(proof, origin, challenge));
      proved = given.length === wanted.length && timingSafeEqual(given, wanted);
      return proved;
    } finally {
      // Otherwise a listener that keeps it open is left one more socket at each asking.
      if (!proved || connection === undefined) agent.destroy();
    }
  });
}

/**
 * Whether a recorded process is still alive. One that may not be signalled (EPERM) belongs to
 * another account, so its record is stale; on Windows the account's own engine, run as
 * administrator, says so too.
 */
export function processRuns(pid: number, platform: NodeJS.Platform = process.platform): boolean {
  try {
    process.kill(pid, 0);
  } catch (error) {
    return platform === "win32" && (error as NodeJS.ErrnoException).code === "EPERM";
  }
  return platform !== "linux" || !unreaped(pid);
}

/** Ended, and not yet reaped by its parent: it still takes a signal, and runs nothing. */
function unreaped(pid: number): boolean {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    return stat.slice(stat.lastIndexOf(")") + 2).startsWith("Z");
  } catch {
    return false;
  }
}

/**
 * The live engine of `<home>/engine.json`: its process is alive and what listens there proves it is
 * the one. An engine from before keys (`proven: false`) is only asked whether it answers as one;
 * whoever finds it sends it nothing. Where the process runs and no answer comes, that is said: the
 * engine may only be stopped or stuck.
 */
export async function liveEngine(
  home: string,
  platform: NodeJS.Platform = process.platform,
): Promise<
  { origin: string; keyListener: boolean | undefined; proven: boolean } | Refused | undefined
> {
  // `platform` is for the process's rule alone: the record is read by the rule of this computer.
  const record = readRecord(home);
  if (record === undefined || "refused" in record) return record;
  if (!processRuns(record.pid, platform)) return undefined;
  const { origin, pid, keyListener, proof } = record;
  const proven = proof !== undefined;
  const answer = await (proven ? proves(record) : askTwice(() => refusesAsEngine(origin)));
  if (answer === "no answer") return { refused: silent(home, pid) };
  return answer === "proved" ? { origin, keyListener, proven } : undefined;
}

/** What is said of a recorded engine whose process runs and that gives no answer. */
export const silent = (home: string, pid: number): string =>
  `The engine recorded in ${join(home, RUNTIME_FILE)} does not answer. Try again; if it stays so and process ${pid} is Taskville's engine, end it.`;
