import { EDITOR_SCHEMES } from "@taskville/web/src/overlays/agent-panel/code/editorLink.ts";

// These open more than files, so their address must be the file form the page builds.
const VSCODE_FAMILY: ReadonlySet<string> = new Set([
  "vscode",
  "vscode-insiders",
  "vscodium",
  "cursor",
  "windsurf",
]);

function parse(url: string): URL | undefined {
  try {
    return new URL(url);
  } catch {
    return undefined;
  }
}

/** Whether the city's window may show `url`: the one engine's origin, nothing else. */
export function isEngineAddress(url: string, origin: string): boolean {
  return parse(url)?.origin === origin && url.startsWith("http:");
}

/** Whether the city's window may fetch `url`: the engine, and what the page makes itself. */
export function mayRequest(url: string, origin: string): boolean {
  return url.startsWith("data:") || url.startsWith("blob:") || isEngineAddress(url, origin);
}

/** A link of the page that goes to the system: a web page over https, or an editor. */
export function outsideLink(url: string): string | undefined {
  const parsed = parse(url);
  if (parsed === undefined) return undefined;
  const scheme = parsed.protocol.slice(0, -1);
  if (scheme === "https") {
    return parsed.username === "" && parsed.password === "" ? url : undefined;
  }
  if (!EDITOR_SCHEMES.has(scheme)) return undefined;
  return !VSCODE_FAMILY.has(scheme) || parsed.host === "file" ? url : undefined;
}

/** Notifications of the engine's own page are the one permission there is. */
export function permits(permission: string, requester: string, origin: string): boolean {
  return permission === "notifications" && isEngineAddress(requester, origin);
}
