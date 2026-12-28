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
  return plain && noUser && /^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(url.origin)
    ? url.origin
    : undefined;
}

/** A live engine recorded in `<home>/engine.json`: its pid is alive and /health answers. */
export async function liveEngine(
  home: string,
): Promise<{ origin: string; keyListener: boolean | undefined } | undefined> {
  let info: Partial<RuntimeInfo>;
  try {
    const parsed: unknown = JSON.parse(readFileSync(join(home, RUNTIME_FILE), "utf8"));
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return undefined;
    info = parsed as Partial<RuntimeInfo>;
  } catch {
    return undefined;
  }
  if (typeof info.url !== "string" || typeof info.pid !== "number") return undefined;
  const origin = loopbackOrigin(info.url);
  if (origin === undefined) return undefined;
  if (!Number.isInteger(info.pid) || info.pid < 1 || info.pid > 2147483647) return undefined;
  try {
    process.kill(info.pid, 0);
  } catch (error) {
    // EPERM means the process exists but is not ours.
    if ((error as NodeJS.ErrnoException).code !== "EPERM") return undefined;
  }
  try {
    await fetch(`${origin}/health`, { signal: AbortSignal.timeout(2000) });
    return {
      origin,
      keyListener: typeof info.keyListener === "boolean" ? info.keyListener : undefined,
    };
  } catch {
    return undefined;
  }
}
