// The small front of the rehearsal, on 127.0.0.1. It stands where the real one will and does what
// the security review of the relay asks of that one (#689):
//
// - takes out every sign-in header that came from outside, on the rigs' path too, and adds the
//   local sign-in on the view alone;
// - decides by the path as it reads once escapes and dots are resolved, so `/v1/state/../view` and
//   `/v1/%76iew` are the view;
// - lets `/v1/state` through without a sign-in, with bounds of its own on rate, size and
//   connections;
// - sends the relay the `Host` it expects, and neither keeps nor holds back the stream or a body;
// - logs no header and no key: what it logs is one code per refusal.
//
// The page's files are served from the folder it is given. Nothing here listens beyond loopback.

import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import {
  type ClientRequest,
  createServer,
  type IncomingHttpHeaders,
  type IncomingMessage,
  request,
  type ServerResponse,
} from "node:http";
import { extname, join, sep } from "node:path";
import { WATCH_MAX_BYTES } from "../../../packages/protocol/src/watch.ts";

/** What the front bounds on the rigs' path, on top of the relay's own bounds for each key. */
export const FRONT_LIMITS = { perSecond: 40, atOnce: 16 };

export interface FrontOptions {
  /** The relay's port on 127.0.0.1. */
  relayPort: () => number;
  /** A sign-in token for one request, as the local signer makes it. */
  signIn: () => Promise<string>;
  /** The folder of the built page. */
  page: string;
  log?: (code: string) => void;
}

/**
 * What the page's files may do: nothing, but for scripts, styles, pictures and connections of its
 * own origin. The browser test opens the built page under this and sees no violation.
 */
export const PAGE_POLICY = [
  "default-src 'none'",
  "script-src 'self'",
  "connect-src 'self'",
  // React Aria writes one rule into the page, the same every time: by its hash and no other.
  "style-src 'self' 'sha256-38RhXrc7EdReTKsOm23ZPOCUgniTUUcjky8QOOrQx6o='",
  // The page's icons are pictures written into its own script and styles.
  "img-src 'self' data:",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join("; ");

/** The file that `/` is: a build of the watch page calls its entry `watch.html`. */
export const entryOf = (page: string): string | undefined =>
  ["index.html", "watch.html"].find((name) => existsSync(join(page, name)));

/** Headers that say who is signed in. Whatever came from outside is dropped. */
const SIGN_IN = /^(cf-|cookie$|x-forwarded-|forwarded$|x-taskville-)/;

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".webp": "image/webp",
  ".woff2": "font/woff2",
  ".wasm": "application/wasm",
  ".ico": "image/x-icon",
};

/**
 * The path as the rules read it: escapes decoded once, `.` and `..` resolved, empty parts gone.
 * Undefined for one that cannot be read one way: a broken escape, an escaped slash, a backslash or
 * a control character.
 */
export function normalPath(url: string): string | undefined {
  const raw = url.split("?")[0]?.split("#")[0] ?? "";
  if (!raw.startsWith("/")) return undefined;
  const parts: string[] = [];
  for (const part of raw.slice(1).split("/")) {
    let decoded: string;
    try {
      decoded = decodeURIComponent(part);
    } catch {
      return undefined;
    }
    // biome-ignore lint/suspicious/noControlCharactersInRegex: the point is to find them
    if (/[/\\\u0000-\u001f\u007f]/.test(decoded)) return undefined;
    if (decoded === "" || decoded === ".") continue;
    if (decoded === "..") parts.pop();
    else parts.push(decoded);
  }
  return `/${parts.join("/")}`;
}

/** What stays between this request and the front. No trailer is passed on, so none is named. */
const HERE_ONLY = new Set(["connection", "trailer"]);

function clean(headers: IncomingHttpHeaders): IncomingHttpHeaders {
  return Object.fromEntries(
    Object.entries(headers).filter(([name]) => !SIGN_IN.test(name) && !HERE_ONLY.has(name)),
  );
}

export async function startFront(options: FrontOptions) {
  const root = realpathSync(options.page);
  const log = options.log ?? (() => {});
  let tokens = FRONT_LIMITS.perSecond;
  let filled = performance.now();
  let rigRequests = 0;
  let hosts: string[] = [];

  const refuse = (res: ServerResponse, status: number, code: string): void => {
    log(code);
    res.writeHead(status, {
      "content-type": "application/json",
      "cache-control": "no-store",
      connection: "close",
    });
    res.end(JSON.stringify({ error: code }));
  };

  /**
   * Opens one request to the relay, whose answer is passed on as it comes. The caller sends the
   * body and ends it. Its headers go at once, so the relay has requests in the order they came.
   */
  function open(
    req: IncomingMessage,
    res: ServerResponse,
    path: string,
    headers: IncomingHttpHeaders,
  ): ClientRequest {
    const port = options.relayPort();
    const origin = headers.origin === undefined ? {} : { origin: `http://127.0.0.1:${port}` };
    const upstream = request(
      {
        host: "127.0.0.1",
        port,
        method: req.method,
        path,
        agent: false,
        headers: { ...headers, ...origin, host: `127.0.0.1:${port}` },
      },
      (answer) => {
        // Already refused here.
        if (res.headersSent) return void answer.resume();
        res.writeHead(answer.statusCode ?? 502, answer.headers);
        res.flushHeaders();
        answer.pipe(res);
        answer.on("close", () => res.end());
      },
    );
    upstream.on("error", () => {
      // Cut off here and answered already.
      if (res.writableEnded) return;
      if (res.headersSent) res.destroy();
      else refuse(res, 502, "relay_unreachable");
    });
    res.on("close", () => upstream.destroy());
    upstream.flushHeaders();
    return upstream;
  }

  /** The rigs' path: no sign-in, bounded here as well as in the relay. */
  function rig(req: IncomingMessage, res: ServerResponse): void {
    const now = performance.now();
    tokens = Math.min(
      FRONT_LIMITS.perSecond,
      tokens + ((now - filled) / 1000) * FRONT_LIMITS.perSecond,
    );
    filled = now;
    const refused =
      tokens < 1
        ? ([429, "too_fast"] as const)
        : rigRequests >= FRONT_LIMITS.atOnce
          ? ([429, "too_many"] as const)
          : Number(req.headers["content-length"] ?? 0) > WATCH_MAX_BYTES
            ? ([413, "too_large"] as const)
            : undefined;
    if (refused !== undefined) {
      refuse(res, refused[0], refused[1]);
      return;
    }
    tokens -= 1;
    rigRequests++;
    res.once("close", () => rigRequests--);
    // The body goes on as it comes, counted: one that declares no length is cut at the bound.
    const upstream = open(req, res, "/v1/state", clean(req.headers));
    let length = 0;
    req.on("data", (chunk: Buffer) => {
      if (length > WATCH_MAX_BYTES) return;
      length += chunk.length;
      if (length > WATCH_MAX_BYTES) {
        if (!res.headersSent) refuse(res, 413, "too_large");
        upstream.destroy();
      } else if (!upstream.write(chunk)) {
        req.pause();
        upstream.once("drain", () => req.resume());
      }
    });
    req.on("error", () => {});
    req.on("end", () => {
      if (length <= WATCH_MAX_BYTES) upstream.end();
    });
  }

  async function view(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (req.method !== "GET") return refuse(res, 405, "method_not_allowed");
    const headers = clean(req.headers);
    // A rig's key has no business here.
    delete headers.authorization;
    headers["cf-access-jwt-assertion"] = await options.signIn();
    // The viewer may have left meanwhile: the relay is then asked for nothing.
    if (res.destroyed) return;
    // A view has no body, whatever it declares.
    delete headers["content-length"];
    delete headers["transfer-encoding"];
    open(req, res, "/v1/view", headers).end();
  }

  function file(req: IncomingMessage, res: ServerResponse, path: string): void {
    if (req.method !== "GET" && req.method !== "HEAD") {
      refuse(res, 405, "method_not_allowed");
      return;
    }
    let found: string;
    let body: Buffer;
    try {
      found = realpathSync(join(root, path === "/" ? (entryOf(root) ?? "index.html") : path));
      // A link out of the folder is not followed.
      if (!found.startsWith(`${root}${sep}`) || !statSync(found).isFile()) throw new Error();
      body = readFileSync(found);
    } catch {
      refuse(res, 404, "not_found");
      return;
    }
    res.writeHead(200, {
      "content-type": TYPES[extname(found)] ?? "application/octet-stream",
      "content-length": body.length,
      "cache-control": "no-store",
      "content-security-policy": PAGE_POLICY,
      "referrer-policy": "no-referrer",
      "x-content-type-options": "nosniff",
    });
    res.end(req.method === "HEAD" ? undefined : body);
  }

  const server = createServer((req, res) => {
    // Only its own name: a page elsewhere that points a name at this computer gets nothing.
    const host = req.headers.host?.toLowerCase();
    const origin = req.headers.origin?.toLowerCase();
    if (host === undefined || !hosts.includes(host)) return refuse(res, 403, "forbidden_host");
    if (origin !== undefined && !hosts.some((one) => origin === `http://${one}`)) {
      return refuse(res, 403, "forbidden_origin");
    }
    const path = normalPath(req.url ?? "");
    if (path === undefined) return refuse(res, 400, "bad_path");
    if (path === "/v1/state") return rig(req, res);
    if (path === "/v1/view") {
      view(req, res).catch(() => refuse(res, 500, "internal"));
      return;
    }
    if (path === "/v1" || path.startsWith("/v1/")) return refuse(res, 404, "not_found");
    file(req, res, path);
  });
  server.requestTimeout = 10_000;
  server.headersTimeout = 10_000;
  server.maxConnections = 64;
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  const port = typeof address === "object" && address !== null ? address.port : 0;
  hosts = [`127.0.0.1:${port}`, `localhost:${port}`];

  return {
    port,
    url: `http://127.0.0.1:${port}`,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}
export type Front = Awaited<ReturnType<typeof startFront>>;
