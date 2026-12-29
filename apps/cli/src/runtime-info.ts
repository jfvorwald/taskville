// The running engine's record, `<home>/engine.json`: who writes it is `serve`, who trusts it is
// `taskville start` and the desktop app.
import { readFileSync } from "node:fs";
import { join } from "node:path";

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
    const body = (await response.json()) as { error?: { code?: unknown } } | null;
    return response.status === 401 && body?.error?.code === "unauthorized";
  } catch {
    return false;
  }
}

/** What `<home>/engine.json` names, whether or not that engine still runs. */
export function readRecord(
  home: string,
):
  | { origin: string; pid: number; startedAt: string; keyListener: boolean | undefined }
  | undefined {
  let info: Partial<RuntimeInfo>;
  try {
    const parsed: unknown = JSON.parse(readFileSync(join(home, RUNTIME_FILE), "utf8"));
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
    return true;
  } catch (error) {
    return platform === "win32" && (error as NodeJS.ErrnoException).code === "EPERM";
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
  const record = readRecord(home);
  if (record === undefined || !processRuns(record.pid, platform)) return undefined;
  if (!(await answersAsTaskville(record.origin))) return undefined;
  return { origin: record.origin, keyListener: record.keyListener };
}
