// M12.03 (#685): the publisher keeps one whole state per project and nothing else: a snapshot,
// and the domain's reducer over the events after it. A scripted engine stands in, so that events
// can go missing and streams can drop when the test says.

import { writeFileSync } from "node:fs";
import { createServer, type ServerResponse } from "node:http";
import { join } from "node:path";
import { REDUCER_VERSION, replay } from "@taskville/domain/reducer";
import type { StoredEnvelope } from "@taskville/protocol";
import { afterEach, describe, expect, it, vi } from "vitest";
import { loadMoment } from "../../../../fixtures/moments/index.ts";
import { followEngine } from "../../src/watch/reader.ts";
import { tempDir } from "../helpers.ts";

const moment = loadMoment("everyday");
const eventsOf = (id: string) =>
  moment.events.map((event) => event.stored).filter((event) => event.projectId === id);
const KITE = "kite-fen";
const LANTERN = "lantern-shoal";

const cleanup: (() => unknown)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

async function scriptedEngine(heads: Record<string, number>) {
  const script = {
    heads: { ...heads },
    builtin: new Set<string>(),
    version: REDUCER_VERSION,
    asked: [] as string[],
  };
  const streams = new Set<ServerResponse>();
  const frame = (res: ServerResponse, event: string, data: unknown) =>
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  const server = createServer((req, res) => {
    const path = req.url ?? "";
    script.asked.push(path);
    if (path.startsWith("/v1/attention/events")) {
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      const projects = Object.entries(script.heads).map(([id, head]) => ({
        id,
        name: id,
        builtin: script.builtin.has(id),
        head,
      }));
      frame(res, "registry", { projects, computedAt: "2026-01-15T12:00:00.000Z" });
      streams.add(res);
      res.on("close", () => streams.delete(res));
      return;
    }
    const id = /^\/v1\/projects\/([a-z-]+)\/snapshot$/.exec(path)?.[1] ?? "";
    const head = script.heads[id] ?? 0;
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(
      JSON.stringify({
        projectId: id,
        cursor: head,
        reducerVersion: script.version,
        stateHash: "x",
        state: { ...replay(id, eventsOf(id).slice(0, head)), reducerVersion: script.version },
        attention: [],
        computedAt: "2026-01-15T12:00:00.000Z",
      }),
    );
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const url = `http://127.0.0.1:${typeof address === "object" ? address?.port : 0}`;
  cleanup.push(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });
  return {
    script,
    url,
    streams: () => streams.size,
    snapshots: () => script.asked.filter((path) => path.endsWith("/snapshot")),
    send(event: string, data: unknown): void {
      for (const res of streams) frame(res, event, data);
    },
    event(projectId: string, sequence: number, more: Partial<StoredEnvelope> = {}): void {
      script.heads[projectId] = Math.max(script.heads[projectId] ?? 0, sequence);
      this.send("event", { ...eventsOf(projectId)[sequence - 1], ...more });
    },
    drop(): void {
      for (const res of streams) res.destroy();
    },
  };
}

function reading(url: string | undefined) {
  const home = tempDir("taskville-watch-reader-");
  writeFileSync(join(home.path, "token"), "t".repeat(43), { mode: 0o600 });
  if (url !== undefined) {
    writeFileSync(join(home.path, "engine.json"), JSON.stringify({ url, pid: process.pid }));
  }
  const abort = new AbortController();
  const problems: (string | undefined)[] = [];
  const reader = followEngine({
    home: home.path,
    signal: abort.signal,
    changed: () => {},
    problem: (code) => problems.push(code),
  });
  cleanup.push(async () => {
    abort.abort();
    await reader.ended;
    home.remove();
  });
  return { reader, abort, problems };
}

/** Each project's head, or undefined while nothing is whole. */
const heads = (reader: ReturnType<typeof followEngine>) => {
  const states = reader.states();
  return states && Object.fromEntries(states.map((state) => [state.projectId, state.head]));
};
const settled = (reader: ReturnType<typeof followEngine>, expected: Record<string, number>) =>
  vi.waitFor(() => expect(heads(reader)).toEqual(expected), { timeout: 10_000 });
const stateOf = (reader: ReturnType<typeof followEngine>, id: string) =>
  reader.states()?.find((state) => state.projectId === id);
const expected = (id: string, head: number) => replay(id, eventsOf(id).slice(0, head));
const quiet = (ms = 200) => new Promise((resolve) => setTimeout(resolve, ms));

describe("the states the publisher keeps", () => {
  it("are a snapshot per project and the reducer over the events after it", async () => {
    const engine = await scriptedEngine({ [KITE]: 5, [LANTERN]: 1 });
    const { reader } = reading(engine.url);
    await settled(reader, { [KITE]: 5, [LANTERN]: 1 });
    // One already in the snapshot, then two new ones.
    engine.event(KITE, 5);
    engine.event(KITE, 6);
    engine.event(KITE, 7);
    await settled(reader, { [KITE]: 7, [LANTERN]: 1 });
    expect(stateOf(reader, KITE)).toEqual(expected(KITE, 7));
    expect(engine.snapshots()).toHaveLength(2);
  });

  it("are read again where an event is missing, and where the engine says it skipped", async () => {
    const engine = await scriptedEngine({ [KITE]: 3 });
    const { reader } = reading(engine.url);
    await settled(reader, { [KITE]: 3 });
    engine.event(KITE, 8);
    await settled(reader, { [KITE]: 8 });
    expect(stateOf(reader, KITE)).toEqual(expected(KITE, 8));
    engine.script.heads[KITE] = 12;
    engine.send("resnapshot", { reason: "gap", projectId: KITE, head: 12 });
    await settled(reader, { [KITE]: 12 });
    expect(stateOf(reader, KITE)).toEqual(expected(KITE, 12));
    expect(engine.snapshots()).toHaveLength(3);
  });

  it("are read again where the reducer cannot take an event", async () => {
    const engine = await scriptedEngine({ [KITE]: 3 });
    const { reader } = reading(engine.url);
    await settled(reader, { [KITE]: 3 });
    engine.event(KITE, 4, { payload: null as never });
    await settled(reader, { [KITE]: 4 });
    expect(stateOf(reader, KITE)).toEqual(expected(KITE, 4));
    expect(engine.snapshots()).toHaveLength(2);
  });

  it("take in a project made while reading", async () => {
    const engine = await scriptedEngine({ [KITE]: 3 });
    const { reader } = reading(engine.url);
    await settled(reader, { [KITE]: 3 });
    engine.script.heads[LANTERN] = 1;
    engine.send("project", { id: LANTERN, name: LANTERN, builtin: false, head: 1 });
    await settled(reader, { [KITE]: 3, [LANTERN]: 1 });
  });

  it.each([
    ["the stream drops", (engine: Awaited<ReturnType<typeof scriptedEngine>>) => engine.drop()],
    [
      "the engine cut a slow reader off",
      (engine: Awaited<ReturnType<typeof scriptedEngine>>) => {
        engine.send("resnapshot", { reason: "slow_consumer" });
        engine.drop();
      },
    ],
  ])("are read anew after %s, and are not whole in between", async (_name, cut) => {
    const engine = await scriptedEngine({ [KITE]: 3, [LANTERN]: 1 });
    const { reader } = reading(engine.url);
    await settled(reader, { [KITE]: 3, [LANTERN]: 1 });
    // Another log now: a project is gone and the other's head went back.
    engine.script.heads = { [KITE]: 2 };
    cut(engine);
    await vi.waitFor(() => expect(reader.states()).toBeUndefined(), { interval: 5 });
    await settled(reader, { [KITE]: 2 });
    expect(engine.streams()).toBe(1);
  });

  it("leave out the built-in project until something happened in it", async () => {
    const engine = await scriptedEngine({ [KITE]: 3, [LANTERN]: 1 });
    engine.script.builtin.add(LANTERN);
    const { reader } = reading(engine.url);
    await settled(reader, { [KITE]: 3 });
    engine.event(LANTERN, 2);
    await settled(reader, { [KITE]: 3, [LANTERN]: 2 });
  });
});

describe("an engine that cannot be read", () => {
  it("is not read into a state of another reducer version, and is asked again only now and then", async () => {
    const engine = await scriptedEngine({ [KITE]: 3 });
    engine.script.version = REDUCER_VERSION + 1;
    const { reader, problems } = reading(engine.url);
    await vi.waitFor(() => expect(problems).toContain("engine_version"));
    await quiet(1_200);
    expect(reader.states()).toBeUndefined();
    // Pauses of 250, 500 and 1000 ms: no more than a few tries in this time.
    expect(engine.snapshots().length).toBeLessThanOrEqual(4);
    engine.script.version = REDUCER_VERSION;
    await settled(reader, { [KITE]: 3 });
    expect(problems.at(-1)).toBeUndefined();
  });

  it("is said to be unreachable while no engine is recorded, and is sent nothing", async () => {
    const engine = await scriptedEngine({ [KITE]: 3 });
    const { reader, problems } = reading(undefined);
    await vi.waitFor(() => expect(problems).toContain("engine_unreachable"));
    await quiet(600);
    expect(reader.states()).toBeUndefined();
    expect(engine.script.asked).toEqual([]);
  });

  it("ends at once when told to stop, also while it waits to try again", async () => {
    const { reader, abort, problems } = reading(undefined);
    await vi.waitFor(() => expect(problems).toContain("engine_unreachable"));
    // By now the pause is two seconds long and has only just begun.
    await quiet(2_000);
    const from = performance.now();
    abort.abort();
    await reader.ended;
    expect(performance.now() - from).toBeLessThan(1_000);
  });
});
