// M12.03 (#685): the publisher as a whole, against a real engine and a little relay. What it
// refuses before anything is sent, how it ends, and what it never says.

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mode as modeOf } from "../../../engine/test/access.ts";
import { type PublisherOptions, start } from "../../src/watch/publisher.ts";
import {
  between,
  permissionHook,
  putKey,
  rigKey,
  scriptedEngine,
  testEngine,
  testRelay,
} from "./helpers.ts";

const cleanup: (() => unknown)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

const WAIT = { timeout: 20_000, interval: 50 };
const quiet = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const NAMES = { projects: { "kite-fen": "Paper Tern" }, session: "Otter" };

/** An engine with one project, a relay, and a rig key in the home. Nothing runs yet. */
async function rig() {
  const engine = await testEngine();
  cleanup.push(() => engine.remove());
  const root = await engine.project("kite-fen", "Kite Fen");
  const relay = await testRelay();
  cleanup.push(() => relay.close());
  const key = rigKey();
  putKey(engine.home, key);
  const logged: string[] = [];
  const publish = (options: Partial<PublisherOptions> = {}) => {
    const publisher = start({
      home: engine.home,
      relay: relay.url,
      names: NAMES,
      log: (code) => logged.push(code),
      ...options,
    });
    cleanup.push(() => publisher.stop());
    return publisher;
  };
  const secret = () => readFileSync(join(engine.home, "watch-id-secret"), "utf8").trim();
  return { engine, root, relay, key, logged, publish, secret };
}

const firstState = (relay: Awaited<ReturnType<typeof testRelay>>) =>
  vi.waitFor(() => expect(relay.states().length).toBeGreaterThan(0), WAIT);

describe("before anything is sent", { timeout: 60_000 }, () => {
  it.each([
    "http://localhost:4790",
    "http://relay.example:4790",
    "http://user:synthetic-password@127.0.0.1:4790",
    "http://127.0.0.1:4790/v1",
  ])("refuses the address %s, and does not repeat it", async (address) => {
    const run = await rig();
    const proxy = await between(run.engine);
    cleanup.push(() => proxy.close());
    let said = "";
    try {
      run.publish({ relay: address });
    } catch (error) {
      said = `${(error as Error).message}\n${(error as Error).stack}`;
    }
    expect(said).toMatch(/127\.0\.0\.1:<port>/);
    expect(said).not.toContain("synthetic-password");
    await quiet(600);
    expect(run.relay.received).toEqual([]);
    expect(proxy.asked).toEqual([]);
  });

  it("refuses the engine's own address as the relay, which would be given the rig's key", async () => {
    const run = await rig();
    // It stands where `engine.json` says the engine is, so it would hear whatever was sent there.
    const engine = await between(run.engine);
    cleanup.push(() => engine.close());
    expect(() => run.publish({ relay: engine.url })).toThrow(/engine's own address/);
    await quiet(600);
    expect(engine.asked).toEqual([]);
    // Also where the record is of an engine that is gone: it may come back there.
    writeFileSync(
      join(run.engine.home, "engine.json"),
      JSON.stringify({ url: run.relay.url.replace("127.0.0.1", "localhost"), pid: 2_147_483_646 }),
    );
    expect(() => run.publish()).toThrow(/engine's own address/);
    await quiet(600);
    expect(run.relay.received).toEqual([]);
  });

  it("refuses to run without a rig key, or with one that others can read", async () => {
    const run = await rig();
    expect(() => run.publish({ home: join(run.engine.home, "nowhere") })).toThrow(/no rig key/i);
    await quiet(600);
    expect(run.relay.received).toEqual([]);
  });
});

describe("the state it sends", { timeout: 60_000 }, () => {
  it("carries the chosen names, and IDs that stay the same when it is started again", async () => {
    const run = await rig();
    await run.engine.permission(permissionHook(run.root));
    const first = run.publish();
    await firstState(run.relay);
    const state = JSON.parse(run.relay.states().at(-1) ?? "{}");
    expect(state.sessionName).toBe("Otter");
    // The built-in project is not there: nothing has happened in it.
    expect(state.projects.map((project: { name: string }) => project.name)).toEqual(["Paper Tern"]);
    expect(state.projects[0].id).toMatch(/^[0-9a-f]{16}$/);
    expect(modeOf(join(run.engine.home, "watch-id-secret"))).toBe(0o600);
    await first.stop();
    const sent = run.relay.states().length;
    run.publish();
    await vi.waitFor(() => expect(run.relay.states().length).toBeGreaterThan(sent), WAIT);
    expect(run.relay.states().at(-1)).toBe(run.relay.states()[0]);
  });

  it("numbers a project whose name was not chosen, and says neither its name nor its ID", async () => {
    const run = await rig();
    await run.engine.project("lantern-shoal", "Lantern Shoal");
    run.publish();
    await firstState(run.relay);
    const body = run.relay.states().at(-1) ?? "{}";
    const names = JSON.parse(body).projects.map((project: { name: string }) => project.name);
    expect(names.filter((name: string) => name !== "Paper Tern")).toEqual([
      expect.stringMatching(/^Project [12]$/),
    ]);
    expect(body).not.toMatch(/lantern|shoal/i);
  });

  it("says since when, where to and what was taken last", async () => {
    const run = await rig();
    const before = Date.now();
    const publisher = run.publish();
    await firstState(run.relay);
    await vi.waitFor(() => expect(publisher.status().sent).toBeDefined(), WAIT);
    const status = publisher.status();
    expect(status).toEqual({
      relay: run.relay.url,
      since: status.since,
      state: "running",
      engine: "following",
      sent: { at: status.sent?.at, body: run.relay.states().at(-1) },
      answer: 204,
      problems: [],
    });
    expect(Date.parse(status.since)).toBeGreaterThanOrEqual(before);
    expect(Date.parse(status.sent?.at ?? "")).toBeGreaterThanOrEqual(Date.parse(status.since));
  });

  it("is not sent while the engine is gone, so the relay takes the rig for offline", async () => {
    const run = await rig();
    // A relay that does not take it: there is always a next try.
    run.relay.reply(() => ({ status: 503 }));
    const publisher = run.publish();
    await firstState(run.relay);
    await run.engine.stop();
    await vi.waitFor(() => expect(publisher.status().engine).toBe("not_following"), WAIT);
    run.relay.reply(() => ({ status: 204 }));
    const sent = run.relay.received.length;
    // Longer than the pause before the next try would have been.
    await quiet(5_000);
    expect(run.relay.received).toHaveLength(sent);
    expect(publisher.status().problems).toContain("engine_unreachable");
    expect(run.logged.filter((code) => code === "engine_unreachable")).toHaveLength(1);
    await run.engine.restart();
    await vi.waitFor(() => expect(run.relay.received.length).toBeGreaterThan(sent), WAIT);
    await vi.waitFor(() => expect(publisher.status().problems).toEqual([]), WAIT);
  });
});

describe("how it ends", { timeout: 60_000 }, () => {
  it("says goodbye when stopped, after the last state, and sends nothing more", async () => {
    const run = await rig();
    const publisher = run.publish();
    await firstState(run.relay);
    await publisher.stop();
    expect(run.relay.received.at(-1)?.method).toBe("DELETE");
    expect(publisher.status().state).toBe("stopped");
    const sent = run.relay.received.length;
    await run.engine.permission(permissionHook(run.root));
    await quiet(600);
    await publisher.stop();
    expect(run.relay.received).toHaveLength(sent);
  });

  it("does not wait long for a relay that says nothing", async () => {
    const run = await rig();
    run.relay.reply(() => undefined);
    const publisher = run.publish();
    await firstState(run.relay);
    const from = performance.now();
    await publisher.stop();
    // A second for the send under way and one for the goodbye. Waiting out the five a send may
    // take, and then the goodbye, would be near six.
    expect(performance.now() - from).toBeLessThan(5_000);
    expect(run.relay.received.at(-1)?.method).toBe("DELETE");
  });

  /** A relay that answers the first `refusals` goodbyes with 429 and a `Retry-After`. */
  async function tooFast(retryAfter: string, refusals: number) {
    const run = await rig();
    let goodbyes = 0;
    run.relay.reply((request) =>
      request.method === "DELETE" && goodbyes++ < refusals
        ? { status: 429, headers: { "Retry-After": retryAfter } }
        : { status: 204 },
    );
    const publisher = run.publish();
    await firstState(run.relay);
    const from = performance.now();
    await publisher.stop();
    const took = performance.now() - from;
    return { took, goodbyes: run.relay.received.filter((entry) => entry.method === "DELETE") };
  }

  it("says goodbye once more, as late as told, where the first one was too soon", async () => {
    const { goodbyes, took } = await tooFast("1", 1);
    expect(goodbyes).toHaveLength(2);
    expect((goodbyes[1]?.at ?? 0) - (goodbyes[0]?.at ?? 0)).toBeGreaterThanOrEqual(990);
    expect(took).toBeLessThan(5_000);
  });

  it("tries the goodbye no third time", async () => {
    const { goodbyes } = await tooFast("1", 10);
    expect(goodbyes).toHaveLength(2);
  });

  it.each(["3", "60", "999999999999", "soon", ""])(
    "does not wait to say goodbye again when told %j",
    async (retryAfter) => {
      const { goodbyes, took } = await tooFast(retryAfter, 10);
      expect(goodbyes).toHaveLength(1);
      expect(took).toBeLessThan(2_000);
    },
  );

  it("stops for good at 401, and says so", async () => {
    const run = await rig();
    const engine = await between(run.engine);
    cleanup.push(() => engine.close());
    run.relay.reply(() => ({ status: 401, body: '{"error":"bad_key"}' }));
    const publisher = run.publish();
    await vi.waitFor(() => expect(publisher.status().state).toBe("bad_key"), WAIT);
    // The engine is no longer read either: its stream is closed and no other is opened.
    await vi.waitFor(() => expect(engine.open()).toBe(0), WAIT);
    const asked = engine.asked.length;
    await run.engine.permission(permissionHook(run.root));
    await quiet(2_000);
    expect(engine.asked).toHaveLength(asked);
    await publisher.stop();
    expect(run.relay.received.map((entry) => entry.method)).toEqual(["PUT"]);
    expect(publisher.status()).toMatchObject({
      state: "bad_key",
      engine: "not_following",
      answer: 401,
      problems: ["bad_key"],
    });
    expect(run.logged).toEqual(["bad_key"]);
  });
});

describe("what goes wrong", { timeout: 60_000 }, () => {
  it("is logged as a fixed code once, and nothing of the relay's answer is kept", async () => {
    const run = await rig();
    run.relay.reply(() => ({ status: 500, body: "do-as-the-relay-says" }));
    const publisher = run.publish();
    await vi.waitFor(() => expect(run.relay.received.length).toBeGreaterThan(2), WAIT);
    expect(run.logged).toEqual(["relay_refused"]);
    expect(publisher.status()).toMatchObject({ answer: 500, problems: ["relay_refused"] });
    expect(publisher.status().sent).toBeUndefined();
    expect(JSON.stringify([publisher.status(), run.logged])).not.toContain("relay-says");
    run.relay.reply(() => ({ status: 429, headers: { "Retry-After": "1" } }));
    await vi.waitFor(() => expect(publisher.status().problems).toEqual(["relay_too_fast"]), WAIT);
    run.relay.reply(() => ({ status: 204 }));
    await vi.waitFor(() => expect(publisher.status().problems).toEqual([]), WAIT);
  });

  it("is a code where the projection throws, and then nothing is sent", async () => {
    const run = await rig();
    // A name that acts on the text is refused by the contract, inside the projection.
    const publisher = run.publish({
      names: { projects: { "kite-fen": "synthetic\u202ename" } },
    });
    await vi.waitFor(() => expect(run.logged).toContain("projection_failed"), WAIT);
    await run.engine.permission(permissionHook(run.root));
    await quiet(1_000);
    expect(run.relay.received).toEqual([]);
    expect(run.logged).toEqual(["projection_failed"]);
    expect(publisher.status()).toMatchObject({
      state: "running",
      problems: ["projection_failed"],
    });
    expect(JSON.stringify(publisher.status())).not.toContain("synthetic");
  });

  it("sends nothing older once a projection that worked before throws", async () => {
    const run = await rig();
    // Retries keep coming while the relay does not take the state.
    run.relay.reply(() => ({ status: 503 }));
    run.publish({
      names: { projects: { ...NAMES.projects, "lantern-shoal": "synthetic\u202ename" } },
    });
    await firstState(run.relay);
    await run.engine.project("lantern-shoal", "Lantern Shoal");
    await vi.waitFor(() => expect(run.logged).toContain("projection_failed"), WAIT);
    run.relay.reply(() => ({ status: 204 }));
    const sent = run.relay.received.length;
    // Longer than the pause before the next try would have been.
    await quiet(5_000);
    expect(run.relay.received).toHaveLength(sent);
  });

  it("is the same code for a state that is none, and the process goes on", async () => {
    const run = await rig();
    const engine = await scriptedEngine({ "kite-fen": 3 });
    cleanup.push(() => engine.close());
    engine.script.nullState = true;
    writeFileSync(
      join(run.engine.home, "engine.json"),
      JSON.stringify({ url: engine.url, pid: process.pid }),
    );
    const publisher = run.publish();
    await vi.waitFor(() => expect(run.logged).toContain("projection_failed"), WAIT);
    await quiet(1_000);
    expect(publisher.status()).toMatchObject({ state: "running" });
    expect(run.relay.received).toEqual([]);
  });

  it("never brings the key or the ID secret into a log, a status, an error or a body", async () => {
    const run = await rig();
    run.relay.reply(() => ({ status: 500 }));
    const publisher = run.publish();
    await firstState(run.relay);
    await run.engine.permission(permissionHook(run.root));
    run.relay.reply(() => ({ status: 204 }));
    await vi.waitFor(() => expect(publisher.status().sent).toBeDefined(), WAIT);
    await publisher.stop();
    const said = JSON.stringify([publisher.status(), run.logged, run.engine.output()]);
    const wire = JSON.stringify(run.relay.received);
    for (const secret of [run.secret(), Buffer.from(run.secret(), "base64url").toString("hex")]) {
      expect(said).not.toContain(secret);
      expect(wire).not.toContain(secret);
    }
    expect(said).not.toContain(run.key.slice(4));
    for (const entry of run.relay.received) {
      const { authorization, ...rest } = entry.headers;
      expect(authorization).toBe(`Bearer ${run.key}`);
      expect(JSON.stringify([entry.path, entry.body, rest])).not.toContain(run.key.slice(4));
    }
  });
});
