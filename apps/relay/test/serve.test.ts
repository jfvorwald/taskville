// The relay as it runs here: a real listener on 127.0.0.1 and the rigs in their file.

import { mkdtempSync, rmSync } from "node:fs";
import { type IncomingMessage, request } from "node:http";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WATCH_MAX_BYTES, type WatchState, watchViewSchema } from "@taskville/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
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
    headers: Record<string, string>,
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

  return { relay, host, token, call, send, watch };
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
