// The hosted relay driven as the Workers runtime drives it, with fakes for its bindings: the front,
// one Durable Object over a storage in memory, the page's files and the rate limit. Sign-in keys
// come from a signer of the test's own. No network.

import { randomBytes } from "node:crypto";
import { vi } from "vitest";
import { digestOf, newRigKey } from "../../src/keys.ts";
import type { Env } from "../../src/worker/env.ts";
import { createFront } from "../../src/worker/front.ts";
import { WatchRelay } from "../../src/worker/object.ts";
import { AUDIENCE, OWNER, signInKey, TEAM } from "../support.ts";

export { AUDIENCE, OWNER, TEAM };

export const HOST = "relay.example.invalid";
export const ORIGIN = `https://${HOST}`;
export const RELEASE_ID = "0123456789abcdef";

export const PAGE =
  '<!doctype html>\n<html lang="en">\n  <head></head>\n  <body></body>\n</html>\n';
export const SCRIPT = "console.log('watch');\n";

export async function rig(name: string) {
  const key = newRigKey();
  return {
    key,
    record: { rig: randomBytes(8).toString("hex"), name, sha256: await digestOf(key) },
  };
}
export type TestRig = Awaited<ReturnType<typeof rig>>;

export const secretOf = (...rigs: TestRig[]) => JSON.stringify({ rigs: rigs.map((r) => r.record) });

/** A body whose end waits until `finish` is called. `reading` says somebody is waiting for it. */
export function slowBody(text: string) {
  let finish = () => {};
  const done = new Promise<void>((resolve) => {
    finish = resolve;
  });
  let waiting = () => {};
  const reading = new Promise<void>((resolve) => {
    waiting = resolve;
  });
  let sent = false;
  const body = new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        if (!sent) {
          sent = true;
          controller.enqueue(new TextEncoder().encode(text));
          return;
        }
        waiting();
        await done;
        controller.close();
      },
    },
    { highWaterMark: 0 },
  );
  return { body, finish, reading };
}

export function fakeStorage() {
  const map = new Map<string, unknown>();
  return {
    map,
    get: async (key: string) => map.get(key),
    put: vi.fn(async (key: string, value: unknown) => void map.set(key, value)),
    delete: vi.fn(async (key: string) => map.delete(key)),
    list: async (options?: { prefix?: string }) =>
      new Map([...map].filter(([key]) => key.startsWith(options?.prefix ?? ""))),
  };
}

export function fakeAssets(files: Record<string, string> = {}) {
  const all: Record<string, string> = {
    "/index.html": PAGE,
    "/assets/watch-abc123.js": SCRIPT,
    ...files,
  };
  return {
    fetch: vi.fn(async (request: Request) => {
      const file = all[new URL(request.url).pathname];
      if (file === undefined) return new Response("nothing here", { status: 404 });
      const type = request.url.endsWith(".js") ? "text/javascript" : "text/html; charset=utf-8";
      return new Response(request.method === "HEAD" ? null : file, {
        headers: { "content-type": type, etag: '"one"' },
      });
    }),
  };
}

export async function makeHosted(overrides: Partial<Env> = {}) {
  const signIn = await signInKey();
  const desk = await rig("Desk");
  const storage = fakeStorage();
  const assets = fakeAssets();
  const rate = { limit: vi.fn(async (_: { key: string }) => ({ success: true })) };
  /** Every request that reached the Durable Object, without its body. */
  const woken: Request[] = [];
  const env = {
    ASSETS: assets,
    STATE_RATE: rate,
    RELAY_HOST: HOST,
    RELAY_STAGE: "live",
    RELEASE_ID,
    ACCESS_TEAM_DOMAIN: TEAM,
    ACCESS_AUD: AUDIENCE,
    ACCESS_ALLOWED_EMAILS: OWNER,
    RIGS: secretOf(desk),
    ...overrides,
  } as Env;
  let object: WatchRelay | undefined;
  env.RELAY = {
    idFromName: (name: string) => name,
    get: () => ({
      fetch: (request: Request) => {
        // Not a clone: a second reader of the body would keep a cancel from coming about.
        woken.push(new Request(request.url, { method: request.method, headers: request.headers }));
        object ??= new WatchRelay({ storage }, env, signIn.fetch);
        return object.fetch(request);
      },
    }),
  };
  const front = createFront({ accessKeys: signIn.fetch });

  const request = (path: string, init: RequestInit & { duplex?: "half" } = {}) => {
    const headers = new Headers(init.headers);
    if (!headers.has("host")) headers.set("host", HOST);
    return new Request(path.includes("://") ? path : `${ORIGIN}${path}`, { ...init, headers });
  };
  const call = (path: string, init: RequestInit & { duplex?: "half" } = {}) =>
    front.fetch(request(path, init), env);
  const signed = async (claims: Record<string, unknown> = {}) => ({
    "cf-access-jwt-assertion": await signIn.token(claims, Date.now()),
  });
  /** A state as the publisher sends it, its length said. */
  const send = (key: string, body: unknown, headers: Record<string, string> = {}) => {
    const text = JSON.stringify(body);
    return call("/v1/state", {
      method: "PUT",
      headers: {
        authorization: `Bearer ${key}`,
        "content-type": "application/json",
        "content-length": String(Buffer.byteLength(text)),
        ...headers,
      },
      body: text,
    });
  };
  const bye = (key: string) =>
    call("/v1/state", { method: "DELETE", headers: { authorization: `Bearer ${key}` } });
  const view = async () => call("/v1/view", { headers: await signed() });
  /** A new Durable Object over the same storage: what eviction and a new version leave. */
  const restart = () => {
    object = undefined;
  };

  return {
    env,
    signIn,
    desk,
    storage,
    assets,
    rate,
    woken,
    request,
    call,
    signed,
    send,
    bye,
    view,
    restart,
  };
}
export type Hosted = Awaited<ReturnType<typeof makeHosted>>;
