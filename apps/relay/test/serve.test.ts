// The relay as it runs here: a real listener on 127.0.0.1 and the rigs in their file.

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { type IncomingMessage, request } from "node:http";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WATCH_MAX_BYTES, type WatchState, watchViewSchema } from "@taskville/protocol";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { jwkOf, sign } from "../../../deploy/staging/test/access-support.ts";
import { keysFile } from "../src/node/keys-file.ts";
import { rigsFile } from "../src/node/rigs-file.ts";
import { type ServeOptions, serveRelay } from "../src/node/serve.ts";
import { AUDIENCE, OWNER, signInKey, state, TEAM } from "./support.ts";

let dir: string;
let path: string;
let running: Awaited<ReturnType<typeof serveRelay>> | undefined;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "relay-serve-"));
  path = join(dir, "rigs.json");
});
afterEach(async () => {
  await running?.close();
  running = undefined;
  rmSync(dir, { recursive: true, force: true });
});

async function start(options: Partial<ServeOptions> = {}) {
  const signIn = await signInKey();
  const relay = await serveRelay({
    rigsPath: path,
    port: 0,
    access: { teamDomain: TEAM, audience: AUDIENCE, fetch: signIn.fetch },
    allowed: () => [OWNER],
    ...options,
  });
  running = relay;
  const host = `127.0.0.1:${relay.port}`;
  const token = () => signIn.token({}, Date.now());

  /** One request on a connection of its own. */
  const call = (
    at: string,
    method: string,
    headers: Record<string, string | string[]>,
    body?: string | string[],
  ) =>
    new Promise<{ status: number; text: string }>((resolve, reject) => {
      const sent = request(
        { host: "127.0.0.1", port: relay.port, path: at, method, headers, agent: false },
        (response) => {
          const chunks: Buffer[] = [];
          response.on("data", (chunk: Buffer) => chunks.push(chunk));
          response.on("end", () =>
            resolve({ status: response.statusCode ?? 0, text: Buffer.concat(chunks).toString() }),
          );
        },
      );
      // A server that has answered may close before the rest of an upload is written.
      sent.on("error", reject);
      if (Array.isArray(body)) {
        for (const part of body) sent.write(part);
        sent.end();
      } else sent.end(body);
    });
  const send = (key: string, sent: WatchState | string) =>
    call(
      "/v1/state",
      "PUT",
      { authorization: `Bearer ${key}` },
      typeof sent === "string" ? sent : JSON.stringify(sent),
    );

  /** An open view stream; `next` waits for the next view. */
  async function watch() {
    const headers = { "cf-access-jwt-assertion": await token() };
    const { sent, response } = await new Promise<{
      sent: ReturnType<typeof request>;
      response: IncomingMessage;
    }>((resolve, reject) => {
      const sent = request(
        { host: "127.0.0.1", port: relay.port, path: "/v1/view", headers, agent: false },
        (response) => resolve({ sent, response }),
      );
      sent.on("error", reject);
      sent.end();
    });
    let buffer = "";
    const chunks = response[Symbol.asyncIterator]();
    return {
      status: response.statusCode,
      async next() {
        for (;;) {
          const match = /^event: view\ndata: (.*)\n\n/.exec(buffer);
          if (match?.[1] !== undefined) {
            buffer = buffer.slice(match[0].length);
            return watchViewSchema.parse(JSON.parse(match[1]));
          }
          const { done, value } = await chunks.next();
          if (done) throw new Error("The stream ended");
          buffer += String(value);
        }
      },
      leave: () => sent.destroy(),
    };
  }

  /** A state whose body never ends. `closed` gives the first line of what was answered. */
  function upload(key: string) {
    const socket = connect(relay.port, "127.0.0.1");
    let got = "";
    socket.on("data", (chunk) => {
      got += chunk;
    });
    socket.on("error", () => {});
    socket.write(
      `PUT /v1/state HTTP/1.1\r\nHost: ${host}\r\nAuthorization: Bearer ${key}\r\n` +
        "Content-Length: 100\r\n\r\n{",
    );
    const closed = new Promise<string>((resolve) => {
      socket.once("close", () => resolve(got.split("\r\n")[0] ?? ""));
    });
    return { socket, closed };
  }

  /** The status of a view, without waiting for a stream to end. */
  const look = (headers: Record<string, string | string[]>) =>
    new Promise<number>((resolve, reject) => {
      const sent = request(
        { host: "127.0.0.1", port: relay.port, path: "/v1/view", headers, agent: false },
        (response) => {
          resolve(response.statusCode ?? 0);
          sent.destroy();
        },
      );
      sent.on("error", reject);
      sent.end();
    });

  /** Uploads, and the first lines of those that have been answered and closed. */
  function uploads(key: string, count: number) {
    const all = Array.from({ length: count }, () => upload(key));
    const answered: string[] = [];
    for (const one of all) void one.closed.then((line) => answered.push(line));
    return { all, answered };
  }

  return { relay, host, token, call, send, watch, look, uploads };
}

const TOO_MANY = "HTTP/1.1 429 Too Many Requests";

/** The keys of the local signer, as a file of the shape Access publishes. */
async function keysAt(at: string) {
  const { pair } = await signInKey();
  writeFileSync(at, JSON.stringify({ keys: [await jwkOf(pair, "k1")] }), { mode: 0o600 });
  return at;
}

/** Waits for something that takes as long as the machine takes. */
async function until(condition: () => boolean, meanwhile: () => Promise<unknown> = async () => {}) {
  while (!condition()) {
    await meanwhile();
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

// Real sockets and a real clock: each test waits for what it needs, however long this machine takes.
describe("the listener", { timeout: 30_000 }, () => {
  it("is on 127.0.0.1 and nowhere else, and takes and shows a state", async () => {
    const key = await rigsFile(path).add("Desk");
    const { relay, send, watch } = await start();
    expect(relay.address).toBe("127.0.0.1");
    expect((await send(key, state())).status).toBe(204);
    const view = await watch();
    expect(view.status).toBe(200);
    expect(await view.next()).toEqual({ rigs: [{ name: "Desk", online: true, state: state() }] });
    view.leave();
  });

  it("answers to its own Host and Origin only", async () => {
    const { call, host } = await start();
    expect((await call("/v1/view", "GET", { host })).status).toBe(401);
    expect(
      (await call("/v1/view", "GET", { host: host.replace("127.0.0.1", "localhost") })).status,
    ).toBe(401);
    expect((await call("/v1/view", "GET", { host: "relay.example" })).status).toBe(403);
    expect((await call("/v1/view", "GET", { origin: "http://relay.example" })).status).toBe(403);
    expect((await call("/v1/view", "GET", { origin: `http://${host}` })).status).toBe(401);
  });

  it("answers 413 to an upload of no declared length that is too long", async () => {
    const key = await rigsFile(path).add("Desk");
    const { call } = await start();
    const parts = Array.from({ length: WATCH_MAX_BYTES / 1024 + 2 }, () => " ".repeat(1024));
    const response = await call("/v1/state", "PUT", { authorization: `Bearer ${key}` }, parts);
    expect(response).toEqual({ status: 413, text: '{"error":"too_large"}' });
  });

  it("drops a cancelled rig from an open view without being told", async () => {
    const key = await rigsFile(path).add("Desk");
    const { send, watch } = await start();
    await send(key, state());
    const view = await watch();
    expect((await view.next()).rigs).toHaveLength(1);
    // Another process: it shares nothing with the server but the file.
    await rigsFile(path).cancel("Desk");
    expect(await view.next()).toEqual({ rigs: [] });
    expect((await send(key, state())).status).toBe(401);
    view.leave();
  });

  it("writes last heard to the file, and reads it after a restart", async () => {
    const key = await rigsFile(path).add("Desk");
    const first = await start();
    await first.send(key, state());
    await first.relay.close();
    expect((await rigsFile(path).list())[0]?.lastHeard).toMatch(/^\d{4}-\d\d-\d\dT[\d:]{8}Z$/);
    const second = await start();
    const view = await second.watch();
    expect((await view.next()).rigs[0]).toMatchObject({ name: "Desk", online: false });
    view.leave();
  });

  it("gives back the place of a viewer who left", async () => {
    const { relay, watch } = await start();
    const view = await watch();
    await view.next();
    expect(relay.viewers()).toBe(1);
    view.leave();
    await until(() => relay.viewers() === 0);
  });

  it("cuts a request that never ends", async () => {
    const key = await rigsFile(path).add("Desk");
    const { relay, host } = await start({ requestMs: 200 });
    const socket = connect(relay.port, "127.0.0.1");
    socket.write(
      `PUT /v1/state HTTP/1.1\r\nHost: ${host}\r\nAuthorization: Bearer ${key}\r\n` +
        "Content-Length: 100\r\n\r\n{",
    );
    socket.resume();
    await new Promise((resolve) => socket.once("close", resolve));
  });

  it("has its bounds on connections and time when none are asked for", async () => {
    const { relay } = await start();
    expect(relay.limits).toEqual({
      connections: 64,
      headersMs: 10_000,
      requestMs: 10_000,
      idleMs: 60_000,
    });
  });

  it("closes the 65th connection while 64 are open", async () => {
    const { relay } = await start();
    const open = async () => {
      const socket = connect(relay.port, "127.0.0.1");
      socket.on("error", () => {});
      socket.resume();
      await new Promise((resolve) => socket.once("connect", resolve));
      return socket;
    };
    const held = [];
    for (let i = 0; i < 64; i++) held.push(await open());
    const last = await open();
    if (!last.closed) await new Promise((resolve) => last.once("close", resolve));
    expect(held.filter((socket) => socket.closed)).toHaveLength(0);
    for (const socket of held) socket.destroy();
  });

  it("lets one rig's key hold two requests, each for ten seconds or so, and no more", async () => {
    const key = await rigsFile(path).add("Desk");
    const other = await rigsFile(path).add("Attic");
    const { send, watch, uploads } = await start();
    const { answered } = uploads(key, 20);
    await until(() => answered.length === 18);
    expect(answered).toEqual(Array(18).fill(TOO_MANY));
    expect((await send(other, state())).status).toBe(204);
    const view = await watch();
    expect((await view.next()).rigs).toHaveLength(2);
    view.leave();
    // The two that were let in are cut when their time is up, and their places come back.
    await until(() => answered.length === 20);
    expect(answered.slice(18)).toEqual(Array(2).fill("HTTP/1.1 408 Request Timeout"));
    let status = 0;
    await until(
      () => status === 204,
      async () => {
        status = (await send(key, state())).status;
      },
    );
  }, 60_000);

  it("gives a rig its places back when it hangs up in the middle", async () => {
    const key = await rigsFile(path).add("Desk");
    const { send, uploads } = await start();
    const { all, answered } = uploads(key, 3);
    await until(() => answered.length === 1);
    expect(answered).toEqual([TOO_MANY]);
    expect((await send(key, state())).status).toBe(429);
    for (const one of all) one.socket.destroy();
    let status = 0;
    await until(
      () => status === 204,
      async () => {
        status = (await send(key, state())).status;
      },
    );
  });

  it("refuses two sign-ins sent over the wire, whichever comes first", async () => {
    const { look, token } = await start();
    const good = await token();
    expect(await look({ "cf-access-jwt-assertion": good })).toBe(200);
    for (const pair of [
      [good, "not.a.jwt"],
      ["not.a.jwt", good],
    ]) {
      expect(await look({ "cf-access-jwt-assertion": pair })).toBe(401);
    }
  });

  it("reads the keys file once, at the start: a change of it waits for a restart", async () => {
    const at = await keysAt(join(dir, "keys.json"));
    const { look, token } = await start({
      access: { teamDomain: TEAM, audience: AUDIENCE, fetch: await keysFile(at) },
    });
    // The verifier asks for the keys with the first sign-in, so that is after the change.
    writeFileSync(at, '{"keys":[]}');
    expect(await look({ "cf-access-jwt-assertion": await token() })).toBe(200);
  });

  it("takes the sign-in keys from a file and asks nobody else", async () => {
    const out = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("called out"));
    try {
      const keys = await keysAt(join(dir, "keys.json"));
      const { look, token } = await start({
        access: { teamDomain: TEAM, audience: AUDIENCE, fetch: await keysFile(keys) },
      });
      expect(await look({ "cf-access-jwt-assertion": await token() })).toBe(200);
      // A key the file does not have is not looked for anywhere else.
      const { pair } = await signInKey();
      const unknown = await sign(
        pair.privateKey,
        { iss: `https://${TEAM}`, aud: [AUDIENCE], email: OWNER, exp: Date.now() / 1000 + 60 },
        { alg: "RS256", kid: "k2" },
      );
      expect(await look({ "cf-access-jwt-assertion": unknown })).toBe(401);
      expect(out).not.toHaveBeenCalled();
    } finally {
      out.mockRestore();
    }
  });

  it("cuts a viewer who takes nothing, and the others carry on", async () => {
    // Sixteen rigs with long states make a view of about a megabyte.
    const keys: string[] = [];
    for (let i = 0; i < 16; i++) keys.push(await rigsFile(path).add(`Rig ${i}`));
    const { relay, host, token, send } = await start({ idleMs: 2000 });
    const long = (name: string): WatchState => ({
      sessionName: "Session",
      projects: Array.from({ length: 64 }, (_, p) => ({
        id: p.toString(16).padStart(16, "0"),
        name,
        agents: Array.from({ length: 3 }, (_, a) => ({
          id: a.toString(16).padStart(16, "0"),
          kind: "session" as const,
          activity: "implementing" as const,
          start: "2026-12-27T12:00Z",
        })),
      })),
    });
    for (const key of keys) expect((await send(key, long("First"))).status).toBe(204);
    const socket = connect(relay.port, "127.0.0.1");
    socket.on("error", () => {});
    socket.write(
      `GET /v1/view HTTP/1.1\r\nHost: ${host}\r\nCf-Access-Jwt-Assertion: ${await token()}\r\n\r\n`,
    );
    socket.pause();
    await until(() => relay.viewers() === 1);
    let change = 0;
    // Every rig has its own allowance, so the view keeps changing until the viewer is cut.
    await until(
      () => relay.viewers() === 0,
      () => send(keys[change % keys.length] as string, long(`Change ${change++}`)),
    );
    socket.destroy();
  });
});
