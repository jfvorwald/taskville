// M12.08 (#733): the publisher and a relay elsewhere. Before the rig's key is sent the relay's
// certificate and name are checked, and nothing switches that off. Every server here is on this
// computer and every certificate is made here.

import { spawn } from "node:child_process";
import { request } from "node:https";
import { createServer, isIP } from "node:net";
import { join } from "node:path";
import tls from "node:tls";
import { pathToFileURL } from "node:url";
import { watchStateSchema } from "@taskville/protocol";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type RelayAddress, relayAddress } from "../../src/watch/address.ts";
import { type PublisherOptions, problemSentence, start } from "../../src/watch/publisher.ts";
import { type RelayTrust, relayClient } from "../../src/watch/relay.ts";
import { authority, type Pair, RELAY_NAME } from "./certs.ts";
import { machinePass, putKey, rigKey, spellings, testEngine, testRelay } from "./helpers.ts";
import { tlsListener, tlsRelay, toThisComputer } from "./tls-helpers.ts";

const cleanup: (() => unknown)[] = [];
afterEach(async () => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  for (const close of cleanup.splice(0).reverse()) await close();
});

const WAIT = { timeout: 20_000, interval: 50 };
const key = rigKey();
const pass = machinePass();
const rig = { key, pass };

const address = (url: string): RelayAddress => {
  const found = relayAddress(url);
  if (found === undefined) throw new Error(`refused in the test: ${url}`);
  expect(isIP(found.host)).toBe(0);
  return found;
};

async function listener(pair: Pair, options?: Parameters<typeof tlsListener>[1]) {
  const running = await tlsListener(pair, options);
  cleanup.push(() => running.close());
  return running;
}

/** Puts a state twice, so that what one refused connection leaves behind helps no second one. */
async function refused(server: Awaited<ReturnType<typeof tlsListener>>, trust: RelayTrust) {
  const client = relayClient(address(server.url), rig, trust);
  expect(await client.put('{"synthetic":true}')).toBeUndefined();
  expect(await client.goodbye()).toBeUndefined();
  // Both came, and both are gone, with whatever they sent.
  await vi.waitFor(() => {
    const { connections, open, refused: why } = server.seen;
    // Once, on GitHub, eight came. Should it happen again, this says who they were.
    expect([connections, open], `turned away: ${why.join(", ")}`).toEqual([2, 0]);
  }, WAIT);
  expect(server.seen.bytes).toBe("");
}

describe("a relay whose certificate is not good", { timeout: 30_000 }, () => {
  it("gets the key where it is good: what the other tests here look for", async () => {
    const ca = authority();
    const server = await listener(ca.issue(RELAY_NAME));
    const client = relayClient(address(server.url), rig, {
      ca: ca.cert,
      lookup: toThisComputer,
    });
    expect(await client.put("{}")).toEqual({ status: 204 });
    expect(server.seen.bytes).toContain(`Authorization: Bearer ${key}`);
    expect(server.seen.bytes).toContain(`Host: ${RELAY_NAME}:${server.port}`);
    expect(server.seen.bytes).toContain(`CF-Access-Client-Id: ${pass.id}`);
    expect(server.seen.bytes).toContain(`CF-Access-Client-Secret: ${pass.secret}`);
  });

  it("gets no byte with a certificate for another name", async () => {
    const ca = authority();
    const server = await listener(ca.issue("other.taskville.test"));
    await refused(server, { ca: ca.cert, lookup: toThisComputer });
  });

  it("gets no byte with a certificate that has expired", async () => {
    const ca = authority();
    const day = 24 * 60 * 60 * 1_000;
    const server = await listener(
      ca.issue(RELAY_NAME, {
        from: new Date(Date.now() - 30 * day),
        to: new Date(Date.now() - day),
      }),
    );
    await refused(server, { ca: ca.cert, lookup: toThisComputer });
  });

  it("gets no byte with an authority that is not known", async () => {
    const server = await listener(authority().issue(RELAY_NAME));
    await refused(server, { lookup: toThisComputer });
  });

  it("gets no byte where the environment switches Node's check off", async () => {
    const server = await listener(authority().issue(RELAY_NAME));
    vi.stubEnv("NODE_TLS_REJECT_UNAUTHORIZED", "0");
    await refused(server, { lookup: toThisComputer });
    // The switch was on: an ordinary request of any program now gets through.
    const status = await new Promise((resolve, reject) => {
      const sent = request({
        host: RELAY_NAME,
        port: server.port,
        lookup: toThisComputer,
        path: "/control",
        agent: false,
      });
      sent.on("response", (response) => resolve(response.statusCode));
      sent.on("error", reject);
      sent.end();
    });
    expect(status).toBe(204);
    expect(server.seen.bytes).toContain("GET /control");
  });

  it("gets no byte where it offers nothing newer than TLS 1.1", async () => {
    const ca = authority();
    const old = { minVersion: "TLSv1", maxVersion: "TLSv1.1", ciphers: "DEFAULT@SECLEVEL=0" };
    const server = await listener(ca.issue(RELAY_NAME), old as tls.SecureContextOptions);
    // As `--tls-min-v1.0` would leave Node's defaults.
    const before = { min: tls.DEFAULT_MIN_VERSION, ciphers: tls.DEFAULT_CIPHERS };
    cleanup.push(() => {
      tls.DEFAULT_MIN_VERSION = before.min;
      tls.DEFAULT_CIPHERS = before.ciphers;
    });
    tls.DEFAULT_MIN_VERSION = "TLSv1";
    tls.DEFAULT_CIPHERS = "DEFAULT@SECLEVEL=0";
    const client = relayClient(address(server.url), rig, { ca: ca.cert, lookup: toThisComputer });
    expect(await client.put("{}")).toBeUndefined();
    expect(server.seen.bytes).toBe("");
  });
});

describe("a request to a relay elsewhere", { timeout: 30_000 }, () => {
  async function relay() {
    const running = await tlsRelay();
    cleanup.push(() => running.close());
    return running;
  }

  it("is the one the wire fixes, and its certificate is checked each time", async () => {
    const running = await relay();
    const client = relayClient(address(running.url), { key }, running.trust);
    expect(await client.put("{}")).toEqual({ status: 204 });
    expect(await client.put("{}")).toEqual({ status: 204 });
    expect(await client.goodbye()).toEqual({ status: 204 });
    expect(running.received.map((r) => `${r.method} ${r.path}`)).toEqual([
      "PUT /v1/state",
      "PUT /v1/state",
      "DELETE /v1/state",
    ]);
    expect(running.received[0]?.headers).toEqual({
      host: `${RELAY_NAME}:${running.port}`,
      authorization: `Bearer ${key}`,
      "content-type": "application/json",
      "content-length": "2",
      connection: expect.any(String),
    });
    // A session that is taken up again is not checked for its name again, so none is kept.
    expect(running.resumed).toEqual([false, false, false]);
  });

  it("carries the pass for machines on each request where there is one", async () => {
    const running = await relay();
    const client = relayClient(address(running.url), rig, running.trust);
    await client.put("{}");
    await client.goodbye();
    for (const { headers } of running.received) {
      expect(headers["cf-access-client-id"]).toBe(pass.id);
      expect(headers["cf-access-client-secret"]).toBe(pass.secret);
      expect(headers.authorization).toBe(`Bearer ${key}`);
    }
    expect(running.received).toHaveLength(2);
  });

  it("shows neither key nor pass where Node's own debugging is switched on", async () => {
    const running = await relay();
    const client = pathToFileURL(join(import.meta.dirname, "../../src/watch/relay.ts")).href;
    // In a process of its own: Node reads the switch when it starts.
    const script = `
      const { relayClient } = await import(${JSON.stringify(client)});
      const lookup = (_name, options, done) => options.all
        ? done(null, [{ address: "127.0.0.1", family: 4 }]) : done(null, "127.0.0.1", 4);
      const address = { host: ${JSON.stringify(RELAY_NAME)}, port: ${running.port}, tls: true };
      const trust = { ca: ${JSON.stringify(running.trust.ca)}, lookup };
      const answer = await relayClient(address, ${JSON.stringify(rig)}, trust).put("{}");
      process.exit(answer?.status === 204 ? 0 : 1);`;
    const child = spawn(process.execPath, ["--input-type=module", "-e", script], {
      env: { PATH: process.env.PATH, NODE_DEBUG: "http*,https,tls,net,stream" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    cleanup.push(() => child.kill());
    let said = "";
    for (const output of [child.stdout, child.stderr]) {
      output.on("data", (chunk: Buffer) => {
        said += chunk.toString();
      });
    }
    expect(await new Promise((resolve) => child.on("close", resolve)), said).toBe(0);
    // The switch was on: Node told of the connection, with the relay's name.
    expect(said).toMatch(/createConnection/);
    for (const secret of [key, pass.id, pass.secret].flatMap(spellings)) {
      expect(said).not.toContain(secret);
    }
  });

  it("says unconfirmed, not unsent, where the answer is lost after the request left", async () => {
    const ca = authority();
    const sockets: tls.TLSSocket[] = [];
    let got = "";
    // Takes the request and cuts the connection.
    const cutting = tls.createServer(ca.issue(RELAY_NAME), (socket) => {
      sockets.push(socket);
      socket.on("data", (chunk: Buffer) => {
        got += chunk.toString("latin1");
        socket.destroy();
      });
    });
    await new Promise<void>((resolve) => cutting.listen(0, "127.0.0.1", resolve));
    cleanup.push(() => new Promise((resolve) => cutting.close(resolve)));
    const port = (cutting.address() as { port: number }).port;
    const trust = { ca: ca.cert, lookup: toThisComputer };
    const client = relayClient(address(`https://${RELAY_NAME}:${port}`), rig, trust);
    expect(await client.put("{}")).toEqual({ status: 0 });
    expect(got).toContain(key);
  });

  it("has no answer where no TLS comes of the connection", async () => {
    // Takes the handshake's first bytes and closes.
    const closing = createServer((socket) => socket.once("data", () => socket.destroy()));
    await new Promise<void>((resolve) => closing.listen(0, "127.0.0.1", resolve));
    cleanup.push(() => new Promise((resolve) => closing.close(resolve)));
    const port = (closing.address() as { port: number }).port;
    const client = relayClient(address(`https://${RELAY_NAME}:${port}`), rig, {
      lookup: toThisComputer,
    });
    expect(await client.put("{}")).toBeUndefined();
  });

  it.each([301, 302, 307, 308])("follows no %i redirect", async (status) => {
    const running = await relay();
    const plain = await testRelay();
    cleanup.push(() => plain.close());
    running.reply(() => ({ status, headers: { Location: `${plain.url}/v1/state` } }));
    const client = relayClient(address(running.url), rig, running.trust);
    expect(await client.put("{}")).toEqual({ status });
    expect(plain.received).toEqual([]);
    expect(running.received).toHaveLength(1);
  });
});

describe("the publisher and a relay elsewhere", { timeout: 90_000 }, () => {
  /** An engine with one project whose name changes at every look, so there is always news. */
  async function rig() {
    const engine = await testEngine();
    cleanup.push(() => engine.remove());
    await engine.project("kite-fen", "Kite Fen");
    const relay = await tlsRelay();
    cleanup.push(() => relay.close());
    const rigsKey = rigKey();
    putKey(engine.home, rigsKey, relay.url);
    let looks = 0;
    const publish = (options: Partial<PublisherOptions> = {}) => {
      const publisher = start({
        home: engine.home,
        relay: relay.url,
        names: () => ({ projects: { "kite-fen": `Paper Tern ${++looks}` } }),
        trust: relay.trust,
        ...options,
      });
      cleanup.push(() => publisher.stop());
      return publisher;
    };
    return { engine, relay, key: rigsKey, publish };
  }

  it("sends a change at most every 4 seconds, and only what may be sent", async () => {
    const run = await rig();
    const publisher = run.publish();
    await vi.waitFor(() => expect(run.relay.states().length).toBeGreaterThanOrEqual(3), {
      ...WAIT,
      timeout: 30_000,
    });
    const puts = run.relay.received.filter((r) => r.method === "PUT");
    const apart = puts.slice(1).map((r, i) => r.at - (puts[i] as { at: number }).at);
    // By the server's clock, which a slow handshake moves a little.
    for (const ms of apart) expect(ms).toBeGreaterThan(3_600);
    expect(new Set(run.relay.states()).size).toBe(puts.length);
    for (const body of run.relay.states()) {
      expect(watchStateSchema.parse(JSON.parse(body))).toEqual(JSON.parse(body));
    }
    expect(puts.every((r) => r.headers.authorization === `Bearer ${run.key}`)).toBe(true);
    expect(publisher.status().relay).toBe(run.relay.url);
  });

  it("sends a relay on this computer four a second, as before", async () => {
    const run = await rig();
    const near = await testRelay();
    cleanup.push(() => near.close());
    putKey(run.engine.home, run.key, near.url);
    run.publish({ relay: near.url, trust: undefined });
    await vi.waitFor(() => expect(near.states().length).toBeGreaterThan(0), WAIT);
    const from = near.states().length;
    await new Promise((resolve) => setTimeout(resolve, 2_000));
    expect(near.states().length - from).toBeGreaterThanOrEqual(5);
  });

  it.each([
    [403, {}],
    [302, { Location: "https://sign-in.taskville.test/" }],
  ])(
    "says at %i that the relay's front refused this computer, and waits",
    async (status, headers) => {
      const run = await rig();
      const front = machinePass();
      putKey(run.engine.home, `${run.key},${front.id},${front.secret}`, run.relay.url);
      run.relay.reply(() => ({ status, headers }));
      const logged: string[] = [];
      const publisher = run.publish({ log: (code) => logged.push(code) });
      await vi.waitFor(() => expect(publisher.status().problems).toContain("front_refused"), WAIT);
      await new Promise((resolve) => setTimeout(resolve, 3_000));
      // The usual back-off: one try, and at most one more in these seconds.
      expect(run.relay.received.length).toBeLessThanOrEqual(2);
      expect(run.relay.received[0]?.headers["cf-access-client-secret"]).toBe(front.secret);
      expect(publisher.status()).toMatchObject({ state: "running", answer: status });
      expect(logged).toEqual(["front_refused"]);
      const sentence = problemSentence("front_refused", { home: "h", relay: run.relay.url });
      // The relay's own Worker answers 403 too, to an address that is not the one it was set up for.
      expect(sentence).toMatch(/refused this computer.*pass.*or.*set up for another address/);
      // And what it took before stays on the page for a while.
      expect(sentence).toMatch(/nothing new is taken.*45 seconds at most/);
      expect(sentence).not.toContain(front.secret);
    },
  );

  it("asks a front that keeps refusing once every 5 minutes, and says since when", async () => {
    const run = await rig();
    const front = machinePass();
    putKey(run.engine.home, `${run.key},${front.id},${front.secret}`, run.relay.url);
    run.relay.reply(() => ({ status: 403 }));
    // Only the sender's clock: the requests and the engine keep real time.
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const from = new Date().toISOString();
    const publisher = run.publish();
    const ticks = async (count: number) => {
      for (let i = 0; i < count; i++) {
        await vi.advanceTimersByTimeAsync(250);
        await new Promise((resolve) => setTimeout(resolve, 2));
      }
    };
    for (let i = 0; run.relay.received.length < 10 && i < 3_000; i++) await ticks(1);
    await new Promise((resolve) => setTimeout(resolve, 200));
    const since = publisher.status().refusedSince as string;
    expect(since >= from && since <= new Date().toISOString()).toBe(true);
    // 4 minutes and more, then past 5.
    await ticks(1_100);
    expect(run.relay.received).toHaveLength(10);
    await ticks(120);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(run.relay.received).toHaveLength(11);
    expect(publisher.status()).toMatchObject({ refusedSince: since, problems: ["front_refused"] });
    // Let in again: one try, and the row is over.
    run.relay.reply(() => ({ status: 204 }));
    await ticks(1_220);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(publisher.status().refusedSince).toBeUndefined();
    expect(publisher.status().problems).toEqual([]);
  });

  it("still takes 401 for a refused rig key", async () => {
    const run = await rig();
    run.relay.reply(() => ({ status: 401 }));
    const publisher = run.publish();
    await vi.waitFor(() => expect(publisher.status().state).toBe("bad_key"), WAIT);
    expect(publisher.status().problems).toEqual(["bad_key"]);
  });

  it("sends neither key nor pass to another relay than the one they were given for", async () => {
    const run = await rig();
    const front = machinePass();
    putKey(run.engine.home, `${run.key},${front.id},${front.secret}`, run.relay.url);
    const first = run.publish();
    await vi.waitFor(() => expect(run.relay.states().length).toBeGreaterThan(0), WAIT);
    await first.stop();
    // Another relay whose certificate is good: only the address stands in the way.
    const ca = authority();
    const second = await listener(ca.issue(RELAY_NAME));
    let said = "";
    try {
      run.publish({ relay: second.url, trust: { ca: ca.cert, lookup: toThisComputer } });
    } catch (error) {
      said = `${(error as Error).message}\n${(error as Error).stack}`;
    }
    expect(said).toContain(`was given for ${run.relay.url}, so it is not sent to ${second.url}.`);
    expect(said).not.toContain(run.key);
    expect(said).not.toContain(front.secret);
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect([second.seen.connections, second.seen.bytes]).toEqual([0, ""]);
  });

  it.each([
    ["another name", "https://other.taskville.test:PORT"],
    ["another port", `https://${RELAY_NAME}:1`],
    ["this computer", "http://127.0.0.1:PORT"],
    ["no relay at all, as an older file", undefined],
  ])("does not connect with a key that was given for %s", async (_name, given) => {
    const run = await rig();
    const server = await listener(authority().issue(RELAY_NAME));
    putKey(run.engine.home, run.key, given?.replace("PORT", String(server.port)));
    expect(() => run.publish({ relay: server.url, trust: { lookup: toThisComputer } })).toThrow(
      `so it is not sent to ${server.url}.`,
    );
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(server.seen.connections).toBe(0);
  });

  it("does not start with a pass for a relay on this computer, and says why", async () => {
    const run = await rig();
    const near = await testRelay();
    cleanup.push(() => near.close());
    const front = machinePass();
    putKey(run.engine.home, `${run.key},${front.id},${front.secret}`);
    let said = "";
    try {
      run.publish({ relay: near.url, trust: undefined });
    } catch (error) {
      said = `${(error as Error).message}\n${(error as Error).stack}`;
    }
    expect(said).toMatch(/pass for machines.*only.*https/);
    expect(said).not.toContain(front.secret);
    expect(said).not.toContain(run.key);
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(near.received).toEqual([]);
  });

  it("does not say that nothing is sent where an answer was lost", async () => {
    const run = await rig();
    const front = machinePass();
    // The relay gets the state and drops the connection over it.
    run.relay.reply(() => "cut");
    putKey(run.engine.home, `${run.key},${front.id},${front.secret}`, run.relay.url);
    const publisher = run.publish();
    await vi.waitFor(
      () => expect(publisher.status().problems).toContain("relay_unconfirmed"),
      WAIT,
    );
    expect(run.relay.states().length).toBeGreaterThan(0);
    expect(publisher.status().problems).not.toContain("relay_unreachable");
    expect(publisher.status().answer).toBeUndefined();
    for (const relay of [run.relay.url, "http://127.0.0.1:4790"]) {
      const sentence = problemSentence("relay_unconfirmed", { home: "h", relay });
      expect(sentence).toMatch(/could not be confirmed.*tries again/);
      expect(sentence).toMatch(/network/);
      expect(sentence).not.toMatch(/nothing is sent/);
    }
    expect(problemSentence("relay_unconfirmed", { home: "h", relay: run.relay.url })).toMatch(
      /certificate/,
    );
  });

  it("sends nothing to a relay whose certificate is not good, and says that", async () => {
    const run = await rig();
    const server = await listener(authority().issue(RELAY_NAME));
    putKey(run.engine.home, run.key, server.url);
    const publisher = run.publish({ relay: server.url, trust: { lookup: toThisComputer } });
    await vi.waitFor(
      () => expect(publisher.status().problems).toContain("relay_unreachable"),
      WAIT,
    );
    await publisher.stop();
    expect(server.seen.bytes).toBe("");
    expect(publisher.status().sent).toBeUndefined();
    expect(problemSentence("relay_unreachable", { home: "h", relay: server.url })).toMatch(
      /certificate/,
    );
  });
});
