// The running engine's record, `<home>/engine.json`: who writes it is `serve`, who trusts it is
// `taskville start` and the desktop app.
import { randomBytes, timingSafeEqual } from "node:crypto";
import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync } from "node:fs";
import { join } from "node:path";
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

/** `/health`, no redirect followed: an answer from elsewhere says nothing about this address. */
const health = (origin: string, headers: Record<string, string> = {}) =>
  fetch(`${origin}/health`, { headers, redirect: "manual", signal: AbortSignal.timeout(2000) });

/** An engine refuses `/health` to a caller with no credential, in a shape of its own. */
async function refusesAsEngine(origin: string): Promise<boolean> {
  const response = await health(origin);
  const body = JSON.parse(await shortBody(response)) as { error?: { code?: unknown } } | null;
  return response.status === 401 && body?.error?.code === "unauthorized";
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
): EngineRecord | Refused | undefined {
  const text = recordText(home, platform);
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
 * apart. No body is read. "wrong" for a record with no key.
 */
export async function proves({
  origin,
  proof,
}: Pick<EngineRecord, "origin" | "proof">): Promise<Answer> {
  if (proof === undefined) return "wrong";
  return askTwice(async () => {
    const challenge = randomBytes(32).toString("base64url");
    const response = await health(origin, { "Taskville-Challenge": challenge });
    await response.body?.cancel();
    const given = Buffer.from(response.headers.get("taskville-proof") ?? "");
    const wanted = Buffer.from(engineProof(proof, origin, challenge));
    return given.length === wanted.length && timingSafeEqual(given, wanted);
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
  if (answer === "no answer") {
    const file = join(home, RUNTIME_FILE);
    return {
      refused: `The engine recorded in ${file} does not answer. Try again; if it stays so and process ${pid} is Taskville's engine, end it.`,
    };
  }
  return answer === "proved" ? { origin, keyListener, proven } : undefined;
}
