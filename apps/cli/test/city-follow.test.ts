import { writeFileSync } from "node:fs";
import { createServer, type Server, type ServerResponse } from "node:http";
import { join } from "node:path";
import type { StoredEnvelope } from "@taskville/protocol";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { run } from "../src/main.ts";
import { cli, freePort, startServe, tempDir } from "./helpers.ts";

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
  const server: Server = createServer((req, res) => {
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
  });
  return {
    requests,
    /** City connections whose response is still open. */
    streams: () => open.size,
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
function follow(url: string, flags: string[] = ["--json"], homePath = home.path) {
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
    until: (count: number) =>
      vi.waitFor(() => expect(lines().length).toBeGreaterThanOrEqual(count)),
  };
}

async function scripted(connections: Connection[], flags?: string[]) {
  const engine = fakeEngine(connections);
  const url = await engine.listen();
  cleanup.push(() => engine.close());
  return { engine, ...follow(url, flags) };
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

  it("exits 3 when the engine is unreachable", async () => {
    const run_ = follow(`http://127.0.0.1:${await freePort()}`);
    expect(await run_.exited).toBe(3);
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
});
