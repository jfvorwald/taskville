// The relay as `relay serve` runs it, with a local key that signs sign-ins in place of Access, and
// a viewer that reads the view stream.

import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { type IncomingHttpHeaders, request } from "node:http";
import type { Socket } from "node:net";
import { join } from "node:path";
import { jwkOf, keyPair, sign } from "../../../../deploy/staging/test/access-support.ts";
import { type WatchView, watchViewSchema } from "../../../../packages/protocol/src/watch.ts";
import { childEnv, HERE, type Proc, ROOT, runProc, type Stack, startProc, until } from "./proc.ts";

export const RELAY_MAIN = join(ROOT, "apps", "relay", "src", "main.ts");
const broken = join(HERE, "preload", "broken.mjs");

export const TEAM = "team.cloudflareaccess.com";
export const AUDIENCE = "aud-tag-rehearsal";
export const OWNER = "owner@example.invalid";

export async function signer(dir: string) {
  const pair = await keyPair();
  const keys = join(dir, "keys.json");
  writeFileSync(keys, JSON.stringify({ keys: [await jwkOf(pair, "k1")] }), { mode: 0o600 });
  const token = (claims: Record<string, unknown> = {}) => {
    const now = Math.floor(Date.now() / 1000);
    return sign(pair.privateKey, {
      iss: `https://${TEAM}`,
      aud: [AUDIENCE],
      email: OWNER,
      iat: now - 60,
      exp: now + 3600,
      ...claims,
    });
  };
  return { keys, token };
}
export type Signer = Awaited<ReturnType<typeof signer>>;

export async function startRelay(
  stack: Stack,
  dir: string,
  signing: Signer,
  options: { broken?: boolean } = {},
) {
  const home = join(dir, "relay");
  const env = childEnv(dir, {
    RELAY_HOME: home,
    ACCESS_TEAM_DOMAIN: TEAM,
    ACCESS_AUD: AUDIENCE,
    ACCESS_ALLOWED_EMAILS: OWNER,
  });
  const args = options.broken ? ["--import", broken] : [];
  let proc: Proc;
  let port = 0;
  /** What all its processes said, the log of the relay. */
  const logs: Proc[] = [];
  const start = async () => {
    proc = startProc(
      stack,
      [...args, RELAY_MAIN, "serve", "--keys", signing.keys, "--port", String(port)],
      { env },
    );
    logs.push(proc);
    await proc.said("Relay on http://127.0.0.1:");
    port = Number(/Relay on http:\/\/127\.0\.0\.1:(\d+)/.exec(proc.out())?.[1]);
  };

  /** Adds a rig and returns its key. */
  const add = async (name: string): Promise<string> =>
    (await runProc(stack, [RELAY_MAIN, "add", name], { env })).out.trim();
  const cancel = async (name: string): Promise<void> => {
    await runProc(stack, [RELAY_MAIN, "cancel", name], { env });
  };

  return {
    home,
    add,
    cancel,
    start,
    get port() {
      return port;
    },
    get url() {
      return `http://127.0.0.1:${port}`;
    },
    proc: () => proc,
    log: () => logs.map((one) => one.all()).join(""),
    async stop(): Promise<void> {
      await proc.stop();
    },
    /** Every file of the relay's folder, names and contents. */
    files(): string {
      return readdirSync(home, { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile())
        .map(
          (entry) =>
            `${entry.name}\n${readFileSync(join(entry.parentPath, entry.name)).toString()}`,
        )
        .join("\n");
    },
  };
}
export type Relay = Awaited<ReturnType<typeof startRelay>>;

export interface Seen {
  at: number;
  view: WatchView;
  bytes: number;
}

/** Reads the view stream of `url`, keeping every byte and every view with when it came. */
export async function viewer(stack: Stack, url: string, headers: Record<string, string> = {}) {
  let text = "";
  let buffer = "";
  let ended = false;
  let responseHeaders: IncomingHttpHeaders = {};
  let status = 0;
  let socket: Socket | undefined;
  const views: Seen[] = [];
  const req = request(`${url}/v1/view`, { headers, agent: false }, (res) => {
    status = res.statusCode ?? 0;
    responseHeaders = res.headers;
    res.setEncoding("utf8");
    res.on("data", (chunk: string) => {
      const at = performance.now();
      text += chunk;
      buffer += chunk;
      for (let end = buffer.indexOf("\n\n"); end !== -1; end = buffer.indexOf("\n\n")) {
        const frame = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        const data = /^event: view\ndata: (.*)$/.exec(frame)?.[1];
        if (data !== undefined) {
          views.push({
            at,
            view: watchViewSchema.parse(JSON.parse(data)),
            bytes: Buffer.byteLength(frame) + 2,
          });
        }
      }
    });
    res.on("close", () => {
      ended = true;
    });
  });
  req.on("socket", (used) => {
    socket = used;
  });
  req.on("error", () => {
    ended = true;
  });
  req.end();
  stack.add(() => req.destroy());
  await until("an answer to the view", () => status !== 0 || ended);
  return {
    status: () => status,
    headers: () => responseHeaders,
    text: () => text,
    /** Every byte of HTTP it has been sent: headers, framing and keep-alives too. */
    raw: (): number => socket?.bytesRead ?? 0,
    views,
    ended: () => ended,
    latest: (): WatchView | undefined => views.at(-1)?.view,
    /** The first view after `from` that passes, with when it came. */
    async next(
      what: string,
      check: (view: WatchView) => boolean,
      from = 0,
      timeoutMs = 30_000,
    ): Promise<Seen> {
      let index = from;
      return until(
        what,
        () => {
          for (; index < views.length; index++) {
            const seen = views[index] as Seen;
            if (check(seen.view)) return seen;
          }
          return undefined;
        },
        timeoutMs,
        5,
      );
    },
    close: () => req.destroy(),
  };
}
export type Viewer = Awaited<ReturnType<typeof viewer>>;

export const rigIn = (view: WatchView, name: string) => view.rigs.find((rig) => rig.name === name);
export const online = (view: WatchView, ...names: string[]): boolean =>
  names.every((name) => rigIn(view, name)?.online === true);
