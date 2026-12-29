import { constants } from "node:buffer";
import { spawn } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import { createServer, type Server, type ServerResponse } from "node:http";
import { connect } from "node:net";
import { join } from "node:path";
import { Writable } from "node:stream";
import { fileURLToPath } from "node:url";
import { MAX_BATCH_BYTES, type StoredEnvelope } from "@taskville/protocol";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { drained, type Io } from "../src/context.ts";
import { run } from "../src/main.ts";
import { cli, freePort, proving, recordEngine, startServe, tempDir } from "./helpers.ts";

// M11.11 (#579): `taskville events follow --all`, every project on one connection. A scripted
// engine stands in where the order of drops and gaps matters; the last test uses the real one.

function envelope(projectId: string, ingestSequence: number): StoredEnvelope {
  return {
    schemaVersion: 1,
    eventId: `${projectId}-${ingestSequence}`,
    projectId,
    sourceId: "demo",
    sourceEventId: `${projectId}-${ingestSequence}`,
    occurredAt: "2026-10-30T12:00:00.000Z",
    receivedAt: "2026-10-30T12:00:00.000Z",
    ingestSequence,
    type: "agent.finished",
    agentId: "agent-1",
    payload: {},
    evidenceIds: [],
    provenance: "live",
    late: false,
  } as StoredEnvelope;
}

const project = (id: string, head: number) => ({ id, name: id, builtin: false, head });
const registry = (...projects: ReturnType<typeof project>[]) => ({
  event: "registry",
  data: { projects, computedAt: "2026-10-30T12:00:00.000Z" },
});
const event = (projectId: string, sequence: number) => ({
  event: "event",
  data: envelope(projectId, sequence),
});

/** One city connection: the frames it sends, then what becomes of it. */
interface Connection {
  frames: { event: string; data: unknown }[];
  ending: "hold" | "end" | "drop";
}

/**
 * A scripted engine: each city connection takes the next script (the last one is repeated, held
 * open), and the events route pages through `heads`, two events at a time.
 */
function fakeEngine(connections: Connection[]) {
  const requests: string[] = [];
  const open = new Set<ServerResponse>();
  let next = 0;
  const server: Server = createServer(
    proving((req, res) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      requests.push(`${url.pathname}${url.search}`);
      if (url.pathname === "/v1/attention/events") {
        const script = connections[Math.min(next++, connections.length - 1)] as Connection;
        res.writeHead(200, { "Content-Type": "text/event-stream" });
        for (const frame of script.frames) {
          res.write(`event: ${frame.event}\ndata: ${JSON.stringify(frame.data)}\n\n`);
        }
        open.add(res);
        res.on("close", () => open.delete(res));
        if (script.ending === "end") res.end();
        if (script.ending === "drop") setTimeout(() => res.destroy(), 30);
        return;
      }
      const match = /^\/v1\/timelines\/live(?::|%3A)([a-z0-9-]+)\/events$/.exec(url.pathname);
      if (match === null) {
        res.writeHead(404).end();
        return;
      }
      const to = Number(url.searchParams.get("to"));
      const from = Number(url.searchParams.get("cursor") ?? url.searchParams.get("from"));
      const last = Math.min(to, from + 1);
      const events = Array.from({ length: Math.max(0, last - from + 1) }, (_, i) =>
        envelope(match[1] as string, from + i),
      );
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          timelineId: `live:${match[1]}`,
          events,
          nextCursor: last < to ? String(last + 1) : null,
        }),
      );
    }),
  );
  return {
    requests,
    /** City connections whose response is still open. */
    streams: () => open.size,
    /** Bytes written to city connections that the client has not taken yet. */
    unsent: () => [...open].reduce((sum, res) => sum + res.writableLength, 0),
    async listen(): Promise<string> {
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      const address = server.address();
      return `http://127.0.0.1:${typeof address === "object" ? address?.port : 0}`;
    },
    async close(): Promise<void> {
      for (const res of open) res.destroy();
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

let home: ReturnType<typeof tempDir>;
const cleanup: (() => Promise<unknown>)[] = [];
beforeEach(() => {
  home = tempDir();
  writeFileSync(join(home.path, "token"), "t".repeat(43), { mode: 0o600 });
});
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
  home.remove();
});

/** Runs `events follow --all` in process until the test stops it. */
function follow(
  url: string,
  flags: string[] = ["--json"],
  homePath = home.path,
  io: Partial<Io> = {},
) {
  const controller = new AbortController();
  const out = { stdout: "", stderr: "" };
  const exited = run(["events", "follow", "--all", ...flags, "--home", homePath, "--url", url], {
    stdout: (text) => {
      out.stdout += text;
    },
    stderr: (text) => {
      out.stderr += text;
    },
    env: {},
    cwd: homePath,
    signal: controller.signal,
    ...io,
  });
  const lines = () => out.stdout.split("\n").filter((line) => line !== "");
  /** `a 3`: the project and sequence of every envelope on stdout. */
  const printed = () =>
    lines().map((line) => {
      const parsed = JSON.parse(line) as StoredEnvelope;
      return `${parsed.projectId} ${parsed.ingestSequence}`;
    });
  cleanup.push(async () => {
    controller.abort();
    await exited;
  });
  return {
    out,
    lines,
    printed,
    exited,
    stop: () => {
      controller.abort();
      return exited;
    },
    until: (count: number, timeout = 4_000) =>
      vi.waitFor(() => expect(lines().length).toBeGreaterThanOrEqual(count), { timeout }),
  };
}

async function scripted(connections: Connection[], flags?: string[], io?: Partial<Io>) {
  const engine = fakeEngine(connections);
  const url = await engine.listen();
  cleanup.push(() => engine.close());
  recordEngine(home.path, url);
  return { engine, ...follow(url, flags, home.path, io) };
}

/** Waits long enough for anything wrongly repeated to show up. */
const quiet = () => new Promise((resolve) => setTimeout(resolve, 150));

describe("taskville events follow --all", () => {
  it("prints one envelope per line from the registry heads on, and exits 0 on SIGINT", async () => {
    const run_ = await scripted([
      {
        frames: [
          registry(project("a", 3), project("b", 6)),
          event("a", 4),
          event("b", 7),
          { event: "heartbeat", data: { heads: { a: 4, b: 7 } } },
        ],
        ending: "hold",
      },
    ]);
    await run_.until(2);
    await quiet();
    expect(await run_.stop()).toBe(0);
    expect(run_.printed()).toEqual(["a 4", "b 7"]);
    expect(run_.out.stderr).toMatch(/Following 2 projects/);
    expect(run_.engine.requests).toEqual(["/v1/attention/events?view=city"]);
  });

  it("starts each line with the project ID without --json", async () => {
    const run_ = await scripted(
      [{ frames: [registry(project("a", 3)), event("a", 4)], ending: "hold" }],
      [],
    );
    await run_.until(1);
    expect(await run_.stop()).toBe(0);
    expect(run_.lines()).toEqual(["a 4 2026-10-30T12:00:00.000Z agent.finished agent-1"]);
  });

  it.each(["end", "drop"] as const)(
    "after a stream that ends by %s, reads what each project missed and repeats nothing",
    async (ending) => {
      const run_ = await scripted([
        { frames: [registry(project("a", 3), project("b", 6)), event("a", 4)], ending },
        {
          frames: [
            registry(project("a", 9), project("b", 6), project("c", 2)),
            event("a", 9),
            event("a", 10),
          ],
          ending: "hold",
        },
      ]);
      await run_.until(9);
      await quiet();
      expect(await run_.stop()).toBe(0);
      expect(run_.printed()).toEqual([
        "a 4",
        "a 5",
        "a 6",
        "a 7",
        "a 8",
        "a 9",
        "c 1",
        "c 2",
        "a 10",
      ]);
      expect(run_.out.stderr).toMatch(/reconnecting/);
    },
  );

  it("reads a skipped gap of one project from the read routes and goes on", async () => {
    const run_ = await scripted([
      {
        frames: [
          registry(project("a", 3), project("b", 6)),
          { event: "resnapshot", data: { reason: "gap", projectId: "a", head: 8 } },
          event("b", 7),
          event("a", 9),
        ],
        ending: "hold",
      },
    ]);
    await run_.until(7);
    await quiet();
    expect(await run_.stop()).toBe(0);
    expect(run_.printed()).toEqual(["a 4", "a 5", "a 6", "a 7", "a 8", "b 7", "a 9"]);
    expect(run_.out.stderr).toMatch(/resnapshot \(gap\)/);
  });

  it("reconnects after slow_consumer", async () => {
    const run_ = await scripted([
      {
        frames: [
          registry(project("a", 3)),
          { event: "resnapshot", data: { reason: "slow_consumer" } },
        ],
        ending: "end",
      },
      { frames: [registry(project("a", 5))], ending: "hold" },
    ]);
    await run_.until(2);
    await quiet();
    expect(await run_.stop()).toBe(0);
    expect(run_.printed()).toEqual(["a 4", "a 5"]);
    expect(run_.out.stderr).toMatch(/resnapshot \(slow_consumer\)/);
  });

  it("prints a project created while following from its first event", async () => {
    const run_ = await scripted([
      {
        frames: [
          registry(project("a", 3)),
          { event: "project", data: project("c", 1) },
          event("c", 2),
        ],
        ending: "hold",
      },
    ]);
    await run_.until(2);
    await quiet();
    expect(await run_.stop()).toBe(0);
    expect(run_.printed()).toEqual(["c 1", "c 2"]);
  });

  it("goes on from the new head when a project's log is shorter than what it printed", async () => {
    const run_ = await scripted([
      { frames: [registry(project("a", 9))], ending: "end" },
      { frames: [registry(project("a", 2)), event("a", 3)], ending: "hold" },
    ]);
    await run_.until(1);
    expect(await run_.stop()).toBe(0);
    expect(run_.printed()).toEqual(["a 3"]);
  });

  it("asks to update an engine that answers with its attention snapshot, and exits 1", async () => {
    const run_ = await scripted([
      {
        frames: [
          { event: "snapshot", data: { projects: [], computedAt: "2026-10-30T12:00:00.000Z" } },
        ],
        ending: "hold",
      },
    ]);
    expect(await run_.exited).toBe(1);
    expect(run_.out.stderr).toMatch(/update the engine/i);
    expect(run_.out.stdout).toBe("");
    // The connection is let go, so the process can end.
    await vi.waitFor(() => expect(run_.engine.streams()).toBe(0));
  });

  it("sends the token nowhere once the engine recorded in the home is gone", async () => {
    // The first engine's process ends; something else answers on its port.
    let alive = true;
    const engine = fakeEngine([
      { frames: [registry(project("a", 4))], ending: "drop" },
      { frames: [registry(project("a", 9))], ending: "hold" },
    ]);
    const url = await engine.listen();
    cleanup.push(() => engine.close());
    recordEngine(home.path, url);
    const run_ = follow(url, ["--json"], home.path, { isAlive: () => alive });
    await vi.waitFor(() => expect(run_.out.stderr).toMatch(/Following 1 projects/));
    alive = false;
    expect(await run_.exited).toBe(3);
    expect(engine.requests).toHaveLength(1);
    expect(run_.out.stdout).toBe("");
  });

  it("does not read a gap from an engine that is no longer the recorded one", async () => {
    const engine = fakeEngine([
      {
        frames: [
          registry(project("a", 4)),
          { event: "resnapshot", data: { reason: "gap", projectId: "a", head: 9 } },
        ],
        ending: "hold",
      },
    ]);
    const url = await engine.listen();
    cleanup.push(() => engine.close());
    recordEngine(home.path, url);
    let checks = 0;
    const run_ = follow(url, ["--json"], home.path, { isAlive: () => checks++ === 0 });
    expect(await run_.exited).toBe(3);
    expect(engine.requests).toHaveLength(1);
  });

  /** Every look at a process is answered with this error. */
  function signalling(code: string): void {
    const kill = vi.spyOn(process, "kill").mockImplementation(() => {
      throw Object.assign(new Error(code), { code });
    });
    cleanup.push(async () => kill.mockRestore());
  }

  const stale: [string, string | undefined][] = [
    ["no engine is recorded in the home", undefined],
    ["the recorded pid is gone", "ESRCH"],
  ];
  // On Windows the account's own engine, run as administrator, answers EPERM too.
  if (process.platform !== "win32") stale.push(["the recorded pid is another user's", "EPERM"]);

  it.each(stale)("sends the token nowhere when %s", async (_name, code) => {
    const engine = fakeEngine([{ frames: [registry(project("a", 4))], ending: "hold" }]);
    const url = await engine.listen();
    cleanup.push(() => engine.close());
    if (code !== undefined) {
      recordEngine(home.path, url);
      signalling(code);
    }
    const run_ = follow(url);
    expect(await run_.exited).toBe(3);
    expect(engine.requests).toEqual([]);
  });

  it.runIf(process.platform === "win32")(
    "follows the recorded engine whose pid may not be signalled, on Windows",
    async () => {
      signalling("EPERM");
      const run_ = await scripted([
        { frames: [registry(project("a", 4)), event("a", 5)], ending: "hold" },
      ]);
      await run_.until(1);
      expect(run_.printed()).toEqual(["a 5"]);
      expect(await run_.stop()).toBe(0);
    },
  );

  it("takes localhost for the recorded 127.0.0.1, for the stream and for a gap", async () => {
    const engine = fakeEngine([
      {
        frames: [
          registry(project("a", 4)),
          { event: "resnapshot", data: { reason: "gap", projectId: "a", head: 6 } },
        ],
        ending: "hold",
      },
    ]);
    const url = await engine.listen();
    cleanup.push(() => engine.close());
    recordEngine(home.path, url);
    const run_ = follow(url.replace("127.0.0.1", "LOCALHOST"));
    await run_.until(2);
    expect(run_.printed()).toEqual(["a 5", "a 6"]);
    expect(await run_.stop()).toBe(0);
  });

  it("asks for so few events at once that the largest ones fit one JSON text", async () => {
    const run_ = await scripted([
      {
        frames: [
          registry(project("a", 4)),
          { event: "resnapshot", data: { reason: "gap", projectId: "a", head: 5 } },
        ],
        ending: "hold",
      },
    ]);
    await run_.until(1);
    const asked = new URL(run_.engine.requests[1] ?? "", "http://127.0.0.1");
    const limit = Number(asked.searchParams.get("limit"));
    expect(limit).toBeGreaterThan(0);
    expect(limit * MAX_BATCH_BYTES).toBeLessThan(constants.MAX_STRING_LENGTH);
    await run_.stop();
  });

  it("ends without a stack trace when the reader of stdout goes away", async () => {
    const engine = fakeEngine([
      { frames: [registry(project("a", 1)), event("a", 2)], ending: "hold" },
    ]);
    const url = await engine.listen();
    cleanup.push(() => engine.close());
    recordEngine(home.path, url);
    const main = fileURLToPath(new URL("../src/main.ts", import.meta.url));
    const args = [main, "events", "follow", "--all", "--json", "--home", home.path, "--url", url];
    const child = spawn(process.execPath, args, { stdio: ["ignore", "pipe", "pipe"] });
    child.stdout.destroy();
    let stderr = "";
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    const code = await new Promise((resolve) => child.on("close", resolve));
    expect(stderr).toMatch(/Following 1 projects/);
    expect(stderr).not.toMatch(/EPIPE|Error/);
    expect(code).toBe(0);
  }, 20_000);

  it("reads no further while stdout is full", async () => {
    let release: () => void = () => {};
    const full = new Promise<void>((resolve) => {
      release = resolve;
    });
    const run_ = await scripted(
      [
        {
          frames: [registry(project("a", 1)), event("a", 2), event("a", 3)],
          ending: "hold",
        },
      ],
      ["--json"],
      { drained: () => full },
    );
    await run_.until(1);
    await quiet();
    expect(run_.printed()).toEqual(["a 2"]);
    release();
    await run_.until(2);
    expect(run_.printed()).toEqual(["a 2", "a 3"]);
    expect(await run_.stop()).toBe(0);
  });

  // Windows takes a whole write into its own buffers, so the engine's side says nothing about
  // what the client read: none of the 100 MB stayed unsent there.
  it.skipIf(process.platform === "win32")(
    "leaves what it cannot print yet with the engine",
    async () => {
      const frames = Array.from({ length: 200 }, (_, i) => {
        const frame = event("a", i + 2);
        const payload = { summary: "x".repeat(500_000) };
        return { ...frame, data: { ...frame.data, payload } as unknown as StoredEnvelope };
      });
      let interrupt: (error: Error) => void = () => {};
      const full = new Promise<void>((_resolve, reject) => {
        interrupt = reject;
      });
      const run_ = await scripted(
        [{ frames: [registry(project("a", 1)), ...frames], ending: "hold" }],
        ["--json"],
        { drained: () => full },
      );
      // A busy computer takes seconds to write that much.
      await run_.until(1, 15_000);
      await new Promise((resolve) => setTimeout(resolve, 1_000));
      // 100 MB were written; the sockets and one bounded buffer hold a small part of it.
      expect(run_.engine.unsent()).toBeGreaterThan(80_000_000);
      interrupt(new DOMException("stopped", "AbortError"));
      expect(await run_.exited).toBe(0);
    },
    30_000,
  );

  it("waits for a full stream to drain, until it closes or SIGINT", async () => {
    let take: () => void = () => {};
    const out = new Writable({
      highWaterMark: 1,
      write: (_chunk, _encoding, done) => {
        take = done;
      },
    });
    await drained(out);
    out.write("line\n");
    let waited = false;
    const wait = drained(out).then(() => {
      waited = true;
    });
    await quiet();
    expect(waited).toBe(false);
    take();
    await wait;

    out.write("line\n");
    const controller = new AbortController();
    const interrupted = drained(out, controller.signal);
    controller.abort();
    await expect(interrupted).rejects.toMatchObject({ name: "AbortError" });

    const closed = drained(out);
    out.destroy(new Error("EPIPE"));
    await expect(closed).rejects.toMatchObject({
      code: 1,
      message: expect.stringMatching(/EPIPE/),
    });
  });

  it("prints control characters of an agent ID as placeholders without --json", async () => {
    const frame = event("a", 2);
    frame.data = { ...frame.data, agentId: "x\u001b]52;c;AAAA\u0007\ny" } as StoredEnvelope;
    const run_ = await scripted(
      [{ frames: [registry(project("a", 1)), frame], ending: "hold" }],
      [],
    );
    await run_.until(1);
    expect(run_.lines()).toEqual([
      "a 2 2026-10-30T12:00:00.000Z agent.finished x\ufffd]52;c;AAAA\ufffd\ufffdy",
    ]);
    await run_.stop();
  });

  it("starts from the first registry it can read", async () => {
    const run_ = await scripted([
      { frames: [{ event: "registry", data: { projects: null } }], ending: "end" },
      { frames: [registry(project("a", 4)), event("a", 5)], ending: "hold" },
    ]);
    await run_.until(1);
    await quiet();
    expect(run_.printed()).toEqual(["a 5"]);
    await run_.stop();
  });

  it.each(["127.0.0.1", "localhost"])(
    "asks %s directly when Node uses a proxy",
    async (host) => {
      const engine = fakeEngine([
        {
          frames: [
            registry(project("a", 1)),
            { event: "resnapshot", data: { reason: "gap", projectId: "a", head: 3 } },
          ],
          ending: "hold",
        },
      ]);
      const url = await engine.listen();
      cleanup.push(() => engine.close());
      recordEngine(home.path, url);
      const seen: string[] = [];
      const proxy = createServer((req, res) => {
        // A proxied request names its host. Tools on this machine ask new local ports for `/`.
        if (req.url !== "/") seen.push(req.url ?? "");
        res.writeHead(502).end();
      });
      proxy.on("connect", (req, socket) => {
        seen.push(req.url ?? "");
        socket.destroy();
      });
      await new Promise<void>((resolve) => proxy.listen(0, "127.0.0.1", resolve));
      cleanup.push(() => new Promise((resolve) => proxy.close(resolve)));
      const { port } = proxy.address() as { port: number };
      const main = fileURLToPath(new URL("../src/main.ts", import.meta.url));
      const target = url.replace("127.0.0.1", host);
      const args = [
        main,
        "events",
        "follow",
        "--all",
        "--json",
        "--home",
        home.path,
        "--url",
        target,
      ];
      const child = spawn(process.execPath, args, {
        stdio: ["ignore", "pipe", "ignore"],
        env: {
          PATH: process.env.PATH,
          NODE_USE_ENV_PROXY: "1",
          HTTP_PROXY: `http://127.0.0.1:${port}`,
          NO_PROXY: "",
        },
      });
      cleanup.push(async () => child.kill("SIGKILL"));
      const exited = new Promise((resolve) => child.on("exit", resolve));
      let stdout = "";
      child.stdout.on("data", (chunk) => {
        stdout += chunk;
        if (stdout.split("\n").length > 2) child.kill("SIGINT");
      });
      // On Windows the `kill` above ends the process at once, so there is no exit code.
      expect(await exited).toBe(process.platform === "win32" ? null : 0);
      expect(seen).toEqual([]);
      expect(stdout.trim().split("\n")).toHaveLength(2);
    },
    20_000,
  );

  // Windows has no signals to send: `kill()` ends the process at once.
  it.skipIf(process.platform === "win32")(
    "ends on SIGINT while the reader of stdout takes nothing",
    async () => {
      const big = event("a", 2);
      big.data = { ...big.data, payload: { summary: "x".repeat(4_000_000) } } as StoredEnvelope;
      const engine = fakeEngine([{ frames: [registry(project("a", 1)), big], ending: "hold" }]);
      const url = await engine.listen();
      cleanup.push(() => engine.close());
      recordEngine(home.path, url);
      const main = fileURLToPath(new URL("../src/main.ts", import.meta.url));
      const args = [main, "events", "follow", "--all", "--json", "--home", home.path, "--url", url];
      const child = spawn(process.execPath, args, { stdio: ["ignore", "pipe", "ignore"] });
      cleanup.push(async () => child.kill("SIGKILL"));
      await new Promise((resolve) => child.stdout.once("readable", resolve));
      await quiet();
      child.kill("SIGINT");
      expect(await new Promise((resolve) => child.on("exit", resolve))).toBe(0);
    },
    20_000,
  );

  it("exits 3 when the engine is unreachable", async () => {
    // Recorded, so that it is asked there: and nothing answers.
    const url = `http://127.0.0.1:${await freePort()}`;
    recordEngine(home.path, url);
    const run_ = follow(url);
    expect(await run_.exited).toBe(3);
    expect(run_.out.stderr).toContain(`Engine unreachable at ${url}`);
  });

  it.each([
    ["--project", "demo"],
    ["--after", "3"],
  ])("refuses --all together with %s", async (flag, value) => {
    const result = await cli(["events", "follow", "--all", flag, value, "--home", home.path]);
    expect(result.code).toBe(1);
    expect(result.stderr).toMatch(/Usage: taskville events follow/);
    expect(result.stdout).toBe("");
  });

  it("follows every project of a running engine, a new one included", async () => {
    const engineHome = tempDir();
    const port = await freePort();
    const serve = await startServe(engineHome.path, port, () => new Date("2026-10-30T12:00:00Z"));
    cleanup.push(async () => {
      await serve.stop();
      engineHome.remove();
    });
    const at = (...args: string[]) =>
      cli([...args, "--home", engineHome.path, "--url", serve.url], { cwd: engineHome.path });
    const ingest = async (projectId: string, id: string) => {
      const file = join(engineHome.path, `${id}.jsonl`);
      writeFileSync(
        file,
        JSON.stringify({
          schemaVersion: 1,
          projectId,
          sourceId: "adapter:test",
          sourceEventId: id,
          occurredAt: "2026-10-30T12:00:00Z",
          type: "agent.finished",
          agentId: "agent-1",
          payload: {},
          provenance: "live",
        }),
      );
      expect((await at("events", "ingest", "--file", file)).code).toBe(0);
    };
    expect((await at("project", "add", "--id", "a", "--name", "A")).code).toBe(0);
    await ingest("a", "before");

    const run_ = follow(serve.url, ["--json"], engineHome.path);
    await vi.waitFor(() => expect(run_.out.stderr).toMatch(/Following 2 projects/));
    await ingest("a", "after");
    expect((await at("project", "add", "--id", "c", "--name", "C")).code).toBe(0);
    await ingest("c", "first");
    await run_.until(3);
    await quiet();
    expect(await run_.stop()).toBe(0);
    expect(run_.printed()).toEqual(["a 3", "c 1", "c 2"]);
  });

  it("has no engine recorded by the time a stopping engine gives up its port", async () => {
    const engineHome = tempDir();
    const port = await freePort();
    const serve = await startServe(engineHome.path, port, () => new Date("2026-10-30T12:00:00Z"));
    cleanup.push(async () => engineHome.remove());
    const record = join(engineHome.path, "engine.json");
    expect(existsSync(record)).toBe(true);
    // An unfinished request keeps the server closing after it stopped listening.
    const socket = connect(port, "127.0.0.1");
    cleanup.push(async () => socket.destroy());
    socket.on("error", () => {});
    socket.write("GET /health HTTP/1.1\r\n");
    await quiet();
    const stopped = serve.stop();
    const refused = () =>
      new Promise<boolean>((resolve) => {
        const probe = connect(port, "127.0.0.1");
        probe.on("connect", () => {
          probe.destroy();
          resolve(false);
        });
        probe.on("error", () => resolve(true));
      });
    await vi.waitFor(async () => expect(await refused()).toBe(true), 20_000);
    expect(existsSync(record)).toBe(false);
    socket.destroy();
    await stopped;
  });
});
