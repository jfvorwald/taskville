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

const CONTROL = /\p{Cc}/u;

/**
 * A local path: not a share on another computer (`//server/...` or `/\\server\...`), nor a
 * Windows object path (`/??/...`), which can name one.
 */
const localPath = (path: string) => /^\/(?![/\\]|\?\?[/\\])/.test(path) && !CONTROL.test(path);

/** `raw` as the editor will read it: decoded once, with nothing still encoded afterwards. */
function decoded(raw: string): string | undefined {
  try {
    const text = decodeURIComponent(raw);
    return /%[0-9a-f]{2}/i.test(text) ? undefined : text;
  } catch {
    return undefined;
  }
}

function opensAFile(url: URL, scheme: string): boolean {
  if (url.username !== "" || url.password !== "" || url.port !== "" || url.hash !== "")
    return false;
  const form = BY_QUERY.get(scheme);
  if (form === undefined) {
    const path = decoded(url.pathname);
    return (
      url.host === "file" &&
      url.search === "" &&
      path !== undefined &&
      path !== "/" &&
      localPath(path)
    );
  }
  if (url.host !== "open" || url.pathname !== "") return false;
  const known = [form.parameter, "line", "column"];
  let file: string | undefined;
  // Read by hand: `searchParams` passes a malformed escape on, and reads a plus as a space.
  for (const pair of url.search.slice(1).split("&")) {
    const [key = "", ...rest] = pair.split("=");
    const value = decoded(rest.join("="));
    if (!known.includes(key) || value === undefined) return false;
    if (key !== form.parameter) {
      if (!/^\d+$/.test(value)) return false;
      continue;
    }
    // Which of two files an editor opens is its own business.
    if (file !== undefined) return false;
    file = value;
  }
  return file?.startsWith(form.prefix) === true && localPath(file.slice(form.prefix.length - 1));
}

/** A link of the page that goes to the system: a web page over https, or a file in an editor. */
export function outsideLink(url: string): string | undefined {
  // The parser drops some control characters, and `url` itself is what would be handed on.
  const parsed = CONTROL.test(url) ? undefined : parse(url);
  if (parsed === undefined) return undefined;
  const scheme = parsed.protocol.slice(0, -1);
  if (scheme === "https") {
    return parsed.username === "" && parsed.password === "" ? url : undefined;
  }
  return EDITOR_SCHEMES.has(scheme) && opensAFile(parsed, scheme) ? url : undefined;
}

/**
 * The page's one permission: writing to the clipboard from the main frame just after a press (its
 * copy buttons; reading stays refused), for the engine's own page only. Not notifications: the app
 * tells a person itself, without names, and a second one from the page would say the same twice.
 */
export function permits(
  permission: string,
  requester: string,
  origin: string,
  mainFrame: boolean,
  pressed = false,
): boolean {
  if (!isEngineAddress(requester, origin)) return false;
  return permission === "clipboard-sanitized-write" && mainFrame && pressed;
}
