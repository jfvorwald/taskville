// The running engine's record, `<home>/engine.json`: who writes it is `serve`, who trusts it is
// `taskville start` and the desktop app.
import { lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { privateDirProblem } from "./commands/install-files.ts";
import { readPlain } from "./watch/state.ts";

/** `<home>/engine.json`: the running engine's address, for the next `start` to find. */
export interface RuntimeInfo {
  url: string;
  pid: number;
  startedAt: string;
  /** True when the engine reads the p key, so "already running" can say how to get a new link. */
  keyListener?: boolean;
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

/**
 * An engine refuses `/health` to a caller with no credential, in a shape of its own. No redirect
 * is followed: an answer from elsewhere says nothing about this address.
 */
export async function answersAsTaskville(origin: string): Promise<boolean> {
  try {
    const response = await fetch(`${origin}/health`, {
      redirect: "manual",
      signal: AbortSignal.timeout(2000),
    });
    const body = JSON.parse(await shortBody(response)) as { error?: { code?: unknown } } | null;
    return response.status === 401 && body?.error?.code === "unauthorized";
  } catch {
    return false;
  }
}

/**
 * The record's text, where only this account can have written it: whoever can write it says where
 * the next request with a secret goes.
 */
function recordText(home: string, platform: NodeJS.Platform): string | undefined {
  const path = join(home, RUNTIME_FILE);
  // Windows has no owner or mode to read here: its own check belongs in this branch (M13.02).
  if (platform === "win32") return readFileSync(path, "utf8");
  if (privateDirProblem(home, lstatSync(home), process.getuid?.()) !== undefined) return undefined;
  return readPlain(path, 65_536)?.text;
}

/** What `<home>/engine.json` names, whether or not that engine still runs. */
export function readRecord(
  home: string,
  platform: NodeJS.Platform = process.platform,
):
  | { origin: string; pid: number; startedAt: string; keyListener: boolean | undefined }
  | undefined {
  let info: Partial<RuntimeInfo>;
  try {
    const parsed: unknown = JSON.parse(recordText(home, platform) ?? "");
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return undefined;
    info = parsed as Partial<RuntimeInfo>;
  } catch {
    return undefined;
  }
  const { url, pid, startedAt } = info;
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
  };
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
 * A live engine recorded in `<home>/engine.json`: its process is alive and what listens there
 * answers as Taskville.
 */
export async function liveEngine(
  home: string,
  platform: NodeJS.Platform = process.platform,
): Promise<{ origin: string; keyListener: boolean | undefined } | undefined> {
  const record = readRecord(home, platform);
  if (record === undefined || !processRuns(record.pid, platform)) return undefined;
  if (!(await answersAsTaskville(record.origin))) return undefined;
  return { origin: record.origin, keyListener: record.keyListener };
}
