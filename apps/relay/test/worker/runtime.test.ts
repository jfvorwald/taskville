// The frozen Worker in the real Workers runtime on this computer: made by the release from this
// checkout, set up from the example config it ships, and given test values. Every request the
// Worker makes goes to a service of this test, so nothing reaches the internet, and that service
// hands out the keys of the test's own signer. No deployed setting can do that. No account.
// Requests go over real connections on 127.0.0.1: the runtime then builds each address from the
// `Host` header, as the edge does, so a foreign one is really foreign.

import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http, { type IncomingMessage } from "node:http";
import https from "node:https";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Readable } from "node:stream";
import { WATCH_MAX_BYTES, type WatchView } from "@taskville/protocol";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildWatchRelease } from "../../../../scripts/release/src/watch.ts";
import { LIMITS } from "../../src/limits.ts";
import { AUDIENCE, OWNER, signInKey, state, TEAM } from "../support.ts";
import { rig, secretOf, type TestRig } from "./support.ts";

const ROOT = join(import.meta.dirname, "../../../..");
const HOST = "relay.example.invalid";
const RELEASE_ID = "00112233445566ff";
const CERTS = `https://${TEAM}/cdn-cgi/access/certs`;
const PAGE = '<!doctype html>\n<html lang="en">\n  <head></head>\n  <body></body>\n</html>\n';
const SCRIPT = "console.log('watch');\n";

/** As much of Miniflare and wrangler as is used here. They come with staging's wrangler. */
interface Runtime {
  readonly ready: Promise<URL>;
  setOptions(options: unknown): Promise<void>;
  dispose(): Promise<void>;
}
interface Miniflare {
  Miniflare: new (options: unknown) => Runtime;
  Response: typeof Response;
  convertV4MiniflareOptions(options: Record<string, unknown>): unknown;
}
interface Wrangler {
  unstable_getMiniflareWorkerOptions(config: string): {
    workerOptions: { bindings?: Record<string, unknown> } & Record<string, unknown>;
    main?: string;
  };
}

let scratch: string;
let runtime: Runtime;
/** The frozen folder's config, and the wrangler that would upload it. */
let config: string;
let wranglerBin: string;
let options: (rigs: string, secure?: boolean) => unknown;
let start: (options: unknown) => Runtime;
let token: (claims?: Record<string, unknown>) => Promise<string>;
let desk: TestRig;
let laptop: TestRig;
/** Every address the Worker asked for, and everything it logged. */
const outbound: string[] = [];
const logged: string[] = [];

beforeAll(async () => {
  scratch = mkdtempSync(join(tmpdir(), "tv-watch-runtime-"));
  // Wrangler keeps its files under the home: a throwaway one, so that no login is read or changed.
  const home = join(scratch, "home");
  Object.assign(process.env, {
    HOME: home,
    XDG_CONFIG_HOME: join(home, ".config"),
    WRANGLER_LOG_PATH: join(home, "logs"),
    WRANGLER_SEND_METRICS: "false",
  });

  const web = join(scratch, "web");
  mkdirSync(join(web, "assets"), { recursive: true });
  writeFileSync(join(web, "index.html"), PAGE);
  writeFileSync(join(web, "assets/watch-abc123.js"), SCRIPT);
  const release = await buildWatchRelease({
    root: ROOT,
    outDir: join(scratch, "out"),
    allowDirty: true,
    webDir: web,
  });

  const staging = createRequire(join(ROOT, "deploy/staging/package.json"));
  const wrangler = staging("wrangler") as Wrangler;
  const miniflare = createRequire(staging.resolve("wrangler/package.json"))(
    "miniflare",
  ) as Miniflare;
  config = join(release.directory, "wrangler.example.jsonc");
  wranglerBin = join(dirname(staging.resolve("wrangler/package.json")), "bin/wrangler.js");
  const { workerOptions } = wrangler.unstable_getMiniflareWorkerOptions(config);

  const signIn = await signInKey();
  const keys = await (await signIn.fetch(CERTS)).text();
  token = (claims = {}) => signIn.token(claims, Date.now());
  desk = await rig("Desk");
  laptop = await rig("Laptop");

  const worker = join(release.directory, "worker.js");
  options = (rigs, secure = true) =>
    miniflare.convertV4MiniflareOptions({
      ...workerOptions,
      host: "127.0.0.1",
      port: 0,
      // With a certificate of Miniflare's own.
      https: secure,
      name: "watch",
      modules: [{ type: "ESModule", path: worker, contents: readFileSync(worker, "utf8") }],
      modulesRoot: release.directory,
      bindings: {
        ...workerOptions.bindings,
        RELAY_HOST: HOST,
        RELAY_STAGE: "test",
        RELEASE_ID,
        ACCESS_TEAM_DOMAIN: TEAM,
        ACCESS_AUD: AUDIENCE,
        ACCESS_ALLOWED_EMAILS: OWNER,
        RIGS: rigs,
      },
      outboundService: async (request: Request) => {
        outbound.push(request.url);
        return request.url === CERTS
          ? new miniflare.Response(keys, { headers: { "content-type": "application/json" } })
          : new miniflare.Response("no network here", { status: 599 });
      },
      // Otherwise Miniflare fetches Cloudflare's description of a request from the internet.
      cf: false,
      telemetry: { enabled: false },
      resourcePersistencePath: join(scratch, "storage"),
      handleStructuredLogs: (log: { message: string }) => void logged.push(log.message),
    });
  start = (given) => new miniflare.Miniflare(given);
  runtime = start(options(secretOf(desk, laptop)));
}, 60_000);

afterAll(async () => {
  await runtime?.dispose();
  rmSync(scratch, { recursive: true, force: true });
});

interface Init {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  /** Another runtime than the one over TLS. */
  to?: Runtime;
}

/** One request over its own connection, answered as a `Response` whose body streams. */
async function call(path: string, init: Init = {}): Promise<Response> {
  const { method = "GET", body, to = runtime } = init;
  let { headers = {} } = init;
  // A body's length is said, as the publisher says it, unless the test sends it in chunks.
  if (body !== undefined && headers["transfer-encoding"] === undefined) {
    headers = { "content-length": String(Buffer.byteLength(body)), ...headers };
  }
  const { protocol, port } = await to.ready;
  return new Promise((resolve, reject) => {
    const answered = (answer: IncomingMessage) => {
      const status = answer.statusCode as number;
      const none = method === "HEAD" || status === 204;
      if (none) answer.resume();
      resolve(
        new Response(none ? null : (Readable.toWeb(answer) as ReadableStream<Uint8Array>), {
          status,
          headers: Object.entries(answer.headers).map(([name, value]) => [name, String(value)]),
        }),
      );
    };
    const request = (protocol === "https:" ? https : http).request(
      {
        host: "127.0.0.1",
        port,
        path,
        method,
        headers: { host: HOST, ...headers },
        agent: false,
        // This test's own certificate on 127.0.0.1, which nobody else signed.
        rejectUnauthorized: false,
      },
      answered,
    );
    request.on("error", reject);
    request.end(body);
  });
}
const signed = async (claims: Record<string, unknown> = {}) => ({
  "cf-access-jwt-assertion": await token(claims),
});
/** Each test its own address, so that one test's requests do not count against another's. */
let addresses = 0;
const from = () => `192.0.2.${++addresses}`;
const send = (key: string, headers: Record<string, string> = {}, body = JSON.stringify(state())) =>
  call("/v1/state", {
    method: "PUT",
    headers: {
      authorization: `Bearer ${key}`,
      "content-type": "application/json",
      "cf-connecting-ip": from(),
      ...headers,
    },
    body,
  });

const bye = async (key: string) => {
  const headers = { authorization: `Bearer ${key}`, "cf-connecting-ip": from() };
  return (await call("/v1/state", { method: "DELETE", headers })).status;
};

/** A state whose last byte is held back until `finish`, as a stalling link leaves it. */
async function upload(key: string) {
  const body = JSON.stringify(state());
  const { port } = await runtime.ready;
  const request = https.request({
    host: "127.0.0.1",
    port,
    path: "/v1/state",
    method: "PUT",
    agent: false,
    rejectUnauthorized: false,
    headers: {
      host: HOST,
      authorization: `Bearer ${key}`,
      "content-type": "application/json",
      "content-length": String(Buffer.byteLength(body)),
      "cf-connecting-ip": from(),
    },
  });
  const status = new Promise<number>((resolve, reject) => {
    request.on("response", (answer) => {
      answer.resume();
      resolve(answer.statusCode as number);
    });
    request.on("error", reject);
  });
  request.write(body.slice(0, -1));
  // Long enough for what was sent to reach the relay.
  await new Promise((resolve) => setTimeout(resolve, 500));
  return { status, finish: () => request.end(body.slice(-1)), drop: () => request.destroy() };
}

/** A view stream: its next view, or `"end"` when it closed or broke. */
async function watch(claims: Record<string, unknown> = {}) {
  const response = await call("/v1/view", { headers: await signed(claims) });
  expect(response.status).toBe(200);
  const reader = (response.body as ReadableStream<Uint8Array>).getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  return {
    async next(): Promise<WatchView | "end"> {
      for (;;) {
        const match = /event: view\ndata: (.*)\n\n/.exec(buffer);
        if (match?.[1] !== undefined) {
          buffer = buffer.slice(match.index + match[0].length);
          return JSON.parse(match[1]) as WatchView;
        }
        const read = await reader.read().catch(() => ({ done: true as const, value: undefined }));
        if (read.done) return "end";
        buffer += decoder.decode(read.value, { stream: true });
      }
    },
    cancel: () => reader.cancel().catch(() => {}),
  };
}

const REFUSED = '{"error":"refused"}';

describe("the hosted relay in the Workers runtime", () => {
  it("takes a rig's state and shows it to a view within a second", async () => {
    const view = await watch();
    expect(await view.next()).toEqual({
      rigs: [
        { name: "Desk", online: false },
        { name: "Laptop", online: false },
      ],
    });
    const began = performance.now();
    expect((await send(desk.key)).status).toBe(204);
    const next = await view.next();
    expect(performance.now() - began).toBeLessThan(1_000);
    expect(next).toMatchObject({ rigs: [{ name: "Desk", online: true, state: state() }, {}] });
    const bye = await call("/v1/state", {
      method: "DELETE",
      headers: { authorization: `Bearer ${desk.key}`, "cf-connecting-ip": from() },
    });
    expect(bye.status).toBe(204);
    expect(await view.next()).toMatchObject({ rigs: [{ name: "Desk", online: false }, {}] });
    await view.cancel();
  });

  it("never lets a state sent before a goodbye undo it", async () => {
    const slow = await upload(desk.key);
    expect(await bye(desk.key)).toBe(204);
    slow.finish();
    expect(await slow.status).toBe(204);
    const view = await watch();
    expect(await view.next()).toMatchObject({ rigs: [{ name: "Desk", online: false }, {}] });
    // Watched again: the first state after the goodbye counts.
    expect((await send(desk.key)).status).toBe(204);
    expect(await view.next()).toMatchObject({ rigs: [{ name: "Desk", online: true }, {}] });
    await view.cancel();
    // Off again, as the tests after this expect it. The change also tells the runtime that the view
    // is gone, which it notices only when it writes.
    expect(await bye(desk.key)).toBe(204);
  });

  // The hosted relay runs at Cloudflare. Its local runtime on Windows drops the connection before
  // the answer to a body it never read arrives.
  it.skipIf(process.platform === "win32")(
    "takes a state only where it says its length, as the publisher does",
    async () => {
      const chunked = await send(desk.key, { "transfer-encoding": "chunked" });
      expect(await chunked.text()).toBe('{"error":"length_required"}');
      expect(chunked.status).toBe(411);
    },
  );

  it("gives up a body that stalls, and the goodbye gets through", async () => {
    const both = [await upload(laptop.key), await upload(laptop.key)];
    expect(await bye(laptop.key)).toBe(429);
    expect(await Promise.all(both.map((one) => one.status))).toEqual([400, 400]);
    expect(await bye(laptop.key)).toBe(204);
    for (const one of both) one.drop();
  }, 25_000);

  it("serves the page and its files to a signed-in viewer, marked as the test one", async () => {
    const headers = await signed();
    const page = await call("/", { headers });
    expect(await page.text()).toBe(
      PAGE.replace("<html", `<html data-stage="test" data-release="${RELEASE_ID}"`),
    );
    expect(page.headers.get("content-security-policy")).toContain("script-src 'self';");
    expect(page.headers.get("strict-transport-security")).toBe("max-age=31536000");
    const script = await call("/assets/watch-abc123.js", { headers });
    expect(await script.text()).toBe(SCRIPT);
    expect(script.headers.get("content-type")).toContain("javascript");
    expect((await call("/", { method: "HEAD", headers })).status).toBe(200);
    for (const path of ["/index.html", "/watch.html", "/assets/missing.js", "/nothing"]) {
      expect((await call(path, { headers })).status, path).toBe(404);
    }
  });

  it("refuses somebody signed out, every path with the same answer", async () => {
    const paths = ["/", "/index.html", "/assets/watch-abc123.js", "/v1/view", "/v1/state", "/no"];
    for (const path of paths) {
      for (const method of ["GET", "HEAD", "POST", "OPTIONS"]) {
        const response = await call(path, { method });
        const at = `${method} ${path}`;
        expect(response.status, at).toBe(403);
        expect(await response.text(), at).toBe(method === "HEAD" ? "" : REFUSED);
        expect(response.headers.get("location"), at).toBeNull();
      }
    }
  });

  it("refuses another audience, an expired one, a stranger and a machine's pass", async () => {
    const claims: [string, Record<string, unknown>][] = [
      ["another audience", { aud: ["another"] }],
      ["expired", { exp: Math.floor(Date.now() / 1000) - 1 }],
      ["not on the list", { email: "guest@example.invalid" }],
      ["a machine's", { email: undefined, common_name: "rig.access" }],
    ];
    for (const [name, one] of claims) {
      for (const path of ["/", "/v1/view"]) {
        const response = await call(path, { headers: await signed(one) });
        expect(await response.text(), `${name} ${path}`).toBe(REFUSED);
        expect(response.status).toBe(403);
      }
    }
  });

  it("opens no view for a page elsewhere", async () => {
    const headers = { ...(await signed()), "sec-fetch-site": "cross-site" };
    const response = await call("/v1/view", { headers });
    expect(await response.text()).toBe(REFUSED);
    expect(response.status).toBe(403);
  });

  it("refuses another host", async () => {
    const headers = { ...(await signed()), host: "other.example.invalid" };
    for (const path of ["/", "/v1/view", "/v1/state"]) {
      const response = await call(path, { headers });
      expect(await response.text(), path).toBe('{"error":"forbidden_host"}');
      expect(response.status).toBe(403);
    }
  });

  it("refuses plain http", async () => {
    const plain = start(options(secretOf(desk), false));
    try {
      const response = await call("/", { headers: await signed(), to: plain });
      expect(await response.text()).toBe('{"error":"forbidden_host"}');
    } finally {
      await plain.dispose();
    }
  }, 30_000);

  it("refuses a body over the size", async () => {
    const response = await send(desk.key, {}, "x".repeat(WATCH_MAX_BYTES + 1));
    expect(response.status).toBe(413);
    expect((await send(desk.key, {}, "{")).status).toBe(400);
  });

  it("holds one address to a rate, and no other with it", async () => {
    const flood = { "cf-connecting-ip": "198.51.100.1" };
    const answers = [];
    // Over twice the limit, so that one of two windows holds too many wherever they meet.
    for (let i = 0; i < 90; i++) answers.push((await send("nonsense", flood)).status);
    expect(answers[0]).toBe(401);
    expect(answers).toContain(429);
    // A rig is counted by its ID, so wrong keys from its address do not shut it out.
    expect((await send(desk.key, flood)).status).toBe(204);
  });

  // The local runtime on Windows does not notice that a viewer left; Cloudflare's is not Windows.
  it.skipIf(process.platform === "win32")(
    "frees the place of a viewer whose connection is gone",
    async () => {
      const all = [];
      for (let i = 0; i < LIMITS.viewers; i++) {
        const view = await watch();
        await view.next();
        all.push(view);
      }
      const more = async () => {
        const response = await call("/v1/view", { headers: await signed() });
        await response.body?.cancel();
        return response.status;
      };
      expect(await more()).toBe(429);
      for (const view of all) await view.cancel();
      // As a page that is loaded again, or a phone that was put away: it has to get back in. The
      // runtime notices at the next write, so a rig keeps changing what it says.
      let change = 0;
      const afterAChange = async () => {
        await send(desk.key, {}, JSON.stringify(state(`Change ${++change}`)));
        return more();
      };
      await expect.poll(afterAChange, { timeout: 10_000, interval: 300 }).toBe(200);
    },
    30_000,
  );

  it("ends a view when its sign-in's time is over", async () => {
    const view = await watch({ exp: Math.floor(Date.now() / 1000) + 3 });
    expect(await view.next()).not.toBe("end");
    let got = await view.next();
    while (got !== "end") got = await view.next();
  }, 10_000);

  it("comes back after a restart, with when each rig was last heard", async () => {
    expect((await send(desk.key)).status).toBe(204);
    const open = await watch();
    await open.next();
    await runtime.setOptions(options(secretOf(desk, laptop)));
    let got = await open.next();
    while (got !== "end") got = await open.next();
    const view = await watch();
    const shown = await view.next();
    expect(shown).toMatchObject({ rigs: [{ name: "Desk", online: false }, { name: "Laptop" }] });
    expect(shown === "end" ? undefined : shown.rigs[0]).toHaveProperty("lastHeard");
    await view.cancel();
  }, 30_000);

  it("takes a cancelled rig's key no longer once the secret is changed", async () => {
    await runtime.setOptions(options(secretOf(laptop)));
    expect((await send(desk.key)).status).toBe(401);
    expect((await send(laptop.key)).status).toBe(204);
    const view = await watch();
    expect(await view.next()).toMatchObject({ rigs: [{ name: "Laptop", online: true }] });
    await view.cancel();
  }, 30_000);

  it("is uploaded as one module, worker.js, with nothing beside it", () => {
    const out = join(scratch, "dry-run");
    const { PATH, HOME, XDG_CONFIG_HOME, WRANGLER_LOG_PATH, WRANGLER_SEND_METRICS } = process.env;
    // A dry run uploads nothing. Only what it needs of the environment: no token goes along.
    const said = execFileSync(
      process.execPath,
      [wranglerBin, "deploy", "--dry-run", "--outdir", out, "--config", config],
      {
        cwd: scratch,
        encoding: "utf8",
        env: {
          PATH,
          HOME,
          XDG_CONFIG_HOME,
          WRANGLER_LOG_PATH,
          WRANGLER_SEND_METRICS,
          // Also leaves out the look for a newer version, which would go to the internet.
          WRANGLER_HIDE_BANNER: "true",
          CI: "true",
        },
      },
    );
    expect(said).not.toContain("additional modules");
    expect(readdirSync(out).sort()).toEqual(["README.md", "worker.js"]);
  }, 30_000);

  it("asked nobody for anything but the sign-in's keys, and logged no name or key", () => {
    expect(new Set(outbound)).toEqual(new Set([CERTS]));
    const said = logged.join("\n");
    for (const private_ of ["Desk", "Laptop", "tvw_", OWNER]) expect(said).not.toContain(private_);
  });
});
