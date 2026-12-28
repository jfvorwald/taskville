import { EDITOR_SCHEMES } from "@taskville/web/src/overlays/agent-panel/code/editorLink.ts";

// Editors open more than files through their schemes (extensions, clones, plugins), so only the
// form that opens a local file passes: `<scheme>://file/<path>`, or `<scheme>://open?...`.
const BY_QUERY: ReadonlyMap<string, { parameter: string; prefix: string }> = new Map([
  ["idea", { parameter: "file", prefix: "/" }],
  ["subl", { parameter: "url", prefix: "file:///" }],
  ["txmt", { parameter: "url", prefix: "file:///" }],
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

/** A local path, not a share on another computer (`//server/...`). */
const localPath = (path: string) => path.startsWith("/") && !path.startsWith("//");

function opensAFile(url: URL, scheme: string): boolean {
  if (url.username !== "" || url.password !== "" || url.port !== "" || url.hash !== "")
    return false;
  const form = BY_QUERY.get(scheme);
  if (form === undefined) {
    return (
      url.host === "file" && url.search === "" && url.pathname !== "/" && localPath(url.pathname)
    );
  }
  if (url.host !== "open" || url.pathname !== "") return false;
  const known = [form.parameter, "line", "column"];
  if ([...url.searchParams.keys()].some((key) => !known.includes(key))) return false;
  const file = url.searchParams.get(form.parameter);
  return file?.startsWith(form.prefix) === true && localPath(file.slice(form.prefix.length - 1));
}

/** A link of the page that goes to the system: a web page over https, or a file in an editor. */
export function outsideLink(url: string): string | undefined {
  const parsed = parse(url);
  if (parsed === undefined) return undefined;
  const scheme = parsed.protocol.slice(0, -1);
  if (scheme === "https") {
    return parsed.username === "" && parsed.password === "" ? url : undefined;
  }
  return EDITOR_SCHEMES.has(scheme) && opensAFile(parsed, scheme) ? url : undefined;
}

/**
 * The page's permissions: notifications, and writing to the clipboard from the main frame (its
 * copy buttons; reading stays refused). Both for the engine's own page only.
 */
export function permits(
  permission: string,
  requester: string,
  origin: string,
  mainFrame: boolean,
): boolean {
  if (!isEngineAddress(requester, origin)) return false;
  if (permission === "notifications") return true;
  return permission === "clipboard-sanitized-write" && mainFrame;
}
