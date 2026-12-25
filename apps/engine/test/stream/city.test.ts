import { DatabaseSync } from "node:sqlite";
import { cityFrameSchema, type StoredEnvelope } from "@taskville/protocol";
import { SSEStreamingApi } from "hono/streaming";
import { afterEach, describe, expect, it, vi } from "vitest";
import { IngestPipeline } from "../../src/ingest/index.ts";
import { createProject, registerProjectRoutes } from "../../src/projects/index.ts";
import {
  BRIDGE_TOKEN,
  bearer,
  CLI_TOKEN,
  type makeApp,
  postJson,
  sessionHeaders,
} from "../http/helpers.ts";
import {
  addProject,
  BASE,
  bootInProcess,
  type Engine,
  type Frame,
  ingest,
  input,
  SseReader,
  useDbPath,
} from "./helpers.ts";

// M11.11 (#579): `GET /v1/attention/events?view=city`, every project on one connection.

const dbPath = useDbPath();
let engine: Engine | undefined;
afterEach(() => {
  vi.restoreAllMocks();
  engine?.close();
  engine = undefined;
});

type App = ReturnType<typeof makeApp>["app"];

const cityRequest = (app: App, headers: Record<string, string>, query = "") =>
  Promise.resolve(app.request(`${BASE}/v1/attention/events?view=city${query}`, { headers }));

/** `count` events of one project, with source IDs unique to it. */
const events = (projectId: string, from: number, count = 1) =>
  Array.from({ length: count }, (_, i) => input(`${projectId}-${from + i}`, { projectId }));

/** Projects `a` (head 1) and `b` (head 6), beside the built-in Unsorted project. */
async function setup(
  options: Parameters<typeof bootInProcess>[1] = {},
  register: (booted: ReturnType<typeof bootInProcess>) => void = () => {},
) {
  const booted = bootInProcess(dbPath(), options);
  engine = booted.engine;
  register(booted); // Before the first request: Hono takes no route after it.
  addProject(engine.storage, "a");
  addProject(engine.storage, "b");
  await ingest(booted.app, events("b", 1, 5));
  return booted;
}

/** Commits events that no stream is told about, as another connection to the database would. */
function commitUnannounced(batch: unknown[]): void {
  if (!engine) throw new Error("engine not booted");
  new IngestPipeline({ storage: engine.storage }).ingest(batch);
}

/** Holds the first matching SSE write until `release`: a client that has not taken it yet. */
function pauseFirstWrite(
  matches: (message: { event?: string; data: unknown }) => boolean = () => true,
) {
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let held = false;
  const original = SSEStreamingApi.prototype.writeSSE;
  vi.spyOn(SSEStreamingApi.prototype, "writeSSE").mockImplementation(async function (
    this: SSEStreamingApi,
    message,
  ) {
    if (!held && matches(message)) {
      held = true;
      await gate;
    }
    return original.call(this, message);
  });
  return { release: () => release(), held: () => held };
}

type Sequences = Record<string, number[]>;

/** Adds every event frame's sequence under its project until the stream is quiet for `quietMs`. */
async function collect(reader: SseReader, into: Sequences, quietMs = 250): Promise<Frame[]> {
  const frames: Frame[] = [];
  for (;;) {
    let frame: Frame | null;
    try {
      frame = await reader.next(quietMs);
    } catch {
      return frames;
    }
    if (frame === null) return frames;
    frames.push(frame);
    if (frame.event !== "event") continue;
    const event = frame.data as StoredEnvelope;
    const list = into[event.projectId] ?? [];
    list.push(event.ingestSequence);
    into[event.projectId] = list;
  }
}

describe("view=city bootstrap", () => {
  it("loses and repeats nothing committed while the registry is being written", async () => {
    const { app } = await setup();
    const pause = pauseFirstWrite();
    const first = new SseReader(await cityRequest(app, bearer(CLI_TOKEN)));
    await vi.waitFor(() => expect(pause.held()).toBe(true));
    await ingest(app, [...events("a", 1), ...events("b", 6), ...events("a", 2)]);
    pause.release();
    const sequencesByProject: Sequences = {};
    const before = await collect(first, sequencesByProject);
    await first.cancel();
    const second = new SseReader(await cityRequest(app, bearer(CLI_TOKEN)));
    const after = await collect(second, sequencesByProject);
    await second.cancel();

    expect(sequencesByProject).toEqual({ a: [2, 3], b: [7] });
    const heads = (frame: Frame | undefined) => {
      expect(frame?.event).toBe("registry");
      const data = frame?.data as { projects: { id: string; head: number }[] };
      return data.projects.map((p) => [p.id, p.head]);
    };
    expect(heads(before[0])).toEqual([
      ["a", 1],
      ["b", 6],
      ["unsorted", 1],
    ]);
    expect(heads(after[0])).toEqual([
      ["a", 3],
      ["b", 7],
      ["unsorted", 1],
    ]);
  });
});

/** A city stream that has delivered its registry, so what happens next happens to a live stream. */
async function open(app: App, headers = bearer(CLI_TOKEN), query = "") {
  const res = await cityRequest(app, headers, query);
  expect(res.status).toBe(200);
  const reader = new SseReader(res);
  const registry = await reader.next();
  expect(registry?.event).toBe("registry");
  return reader;
}

/** The next `count` frames, each checked against the protocol. */
async function take(reader: SseReader, count: number): Promise<Frame[]> {
  const frames: Frame[] = [];
  while (frames.length < count) {
    const frame = await reader.next();
    if (frame === null) break;
    cityFrameSchema.parse(frame);
    frames.push(frame);
  }
  return frames;
}

/** `registry`, `event a 2`, `project c`, and so on: what a frame says, in few words. */
function brief(frame: Frame): string {
  if (frame.event === "event") {
    const event = frame.data as StoredEnvelope;
    return `event ${event.projectId} ${event.ingestSequence}`;
  }
  if (frame.event === "project") {
    const project = frame.data as { id: string; head: number };
    return `project ${project.id} ${project.head}`;
  }
  if (frame.event === "resnapshot") {
    const data = frame.data as { reason: string; projectId?: string; head?: number };
    return ["resnapshot", data.reason, data.projectId, data.head]
      .filter((part) => part !== undefined)
      .join(" ");
  }
  return frame.event;
}

const range = (projectId: string, from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, i) => `event ${projectId} ${from + i}`);

async function settled(check: () => boolean): Promise<void> {
  await vi.waitFor(() => expect(check()).toBe(true));
}

describe("view=city frames", () => {
  it("starts with a registry of every project, then sends each committed event with no id", async () => {
    const { app } = await setup();
    const reader = new SseReader(await cityRequest(app, bearer(CLI_TOKEN)));
    const registry = await reader.next();
    expect(cityFrameSchema.parse(registry)).toEqual(registry);
    expect(registry?.data).toMatchObject({
      projects: [
        { id: "a", name: "a", builtin: false, head: 1 },
        { id: "b", name: "b", builtin: false, head: 6 },
        { id: "unsorted", name: "Unsorted", builtin: true, head: 1 },
      ],
    });
    await ingest(app, [...events("b", 10), ...events("a", 10)]);
    const frames = await take(reader, 2);
    expect(frames.map(brief)).toEqual(["event b 7", "event a 2"]);
    expect(frames.every((frame) => frame.id === undefined)).toBe(true);
    await reader.cancel();
  });

  it("opens while another connection to the database is writing", async () => {
    const { app } = await setup();
    const other = new DatabaseSync(dbPath());
    try {
      other.exec("BEGIN IMMEDIATE");
      const from = performance.now();
      const reader = await open(app);
      expect(performance.now() - from).toBeLessThan(2_000);
      await reader.cancel();
    } finally {
      other.close();
    }
  });

  it("leaves the feed without a view as it was", async () => {
    const at = new Date("2026-10-30T11:00:00.000Z");
    const { app } = await setup({ now: () => at });
    for (const query of ["", "?selected=a", "?selected=nowhere"]) {
      const res = await app.request(`${BASE}/v1/attention/events${query}`, {
        headers: bearer(CLI_TOKEN),
      });
      const reader = res.body?.getReader();
      const chunk = await reader?.read();
      expect(new TextDecoder().decode(chunk?.value)).toBe(
        'event: snapshot\ndata: {"projects":[],"computedAt":"2026-10-30T11:00:00.000Z"}\n\n',
      );
      await reader?.cancel();
    }
  });

  it("answers 400 for another view and 404 for an unknown selected project", async () => {
    const { app } = await setup();
    const get = (query: string) =>
      app.request(`${BASE}/v1/attention/events${query}`, { headers: bearer(CLI_TOKEN) });
    for (const query of ["?view=all", "?view=", "?view=City"]) {
      const res = await get(query);
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({
        error: expect.objectContaining({ code: "bad_request" }),
      });
    }
    for (const query of ["?view=city&observer=1", "?view=city&observer="]) {
      expect((await get(query)).status).toBe(400);
    }
    for (const query of ["?view=city&selected=nowhere", "?view=city&selected="]) {
      const res = await get(query);
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual({
        error: expect.objectContaining({ code: "unknown_project" }),
      });
    }
    expect(engine?.hub.openStreams()).toBe(0);
    const reader = await open(app, bearer(CLI_TOKEN), "&selected=a");
    await reader.cancel();
  });

  it("accepts a browser session and refuses the bridge token", async () => {
    const { app, pairing } = await setup();
    const session = pairing.exchange(pairing.issueCode()) ?? "";
    const reader = await open(app, sessionHeaders(session));
    await reader.cancel();
    expect((await cityRequest(app, bearer(BRIDGE_TOKEN))).status).toBe(403);
  });
});

describe("view=city stream lifetime", () => {
  it("ends a browser session's stream on unpair and leaves a CLI stream open", async () => {
    const { app, pairing } = await setup();
    const session = pairing.exchange(pairing.issueCode()) ?? "";
    const browser = await open(app, sessionHeaders(session));
    const cli = await open(app);
    pairing.unpairAll();
    expect(await browser.next()).toBeNull();
    await settled(() => engine?.hub.subscriberCount() === 1);
    await ingest(app, events("a", 10));
    expect((await take(cli, 1)).map(brief)).toEqual(["event a 2"]);
    await cli.cancel();
  });

  it("counts toward the stream cap", async () => {
    const { app } = await setup({ maxStreams: 1 });
    const reader = await open(app);
    const second = await cityRequest(app, bearer(CLI_TOKEN));
    expect(second.status).toBe(503);
    expect(await second.json()).toEqual({
      error: expect.objectContaining({ code: "too_many_streams" }),
    });
    const project = await app.request(`${BASE}/v1/projects/a/events`, {
      headers: bearer(CLI_TOKEN),
    });
    expect(project.status).toBe(503);
    await reader.cancel();
  });

  it("leaves no subscriber behind after a disconnect", async () => {
    const { app } = await setup();
    const reader = await open(app);
    expect(engine?.hub.subscriberCount()).toBe(1);
    await reader.cancel();
    await settled(() => engine?.hub.subscriberCount() === 0 && engine.hub.openStreams() === 0);
  });

  it("ends with the engine", async () => {
    const { app } = await setup();
    const reader = await open(app);
    engine?.close();
    expect(engine?.hub.openStreams()).toBe(0);
    expect(engine?.hub.subscriberCount()).toBe(0);
    engine = undefined;
    await reader.cancel().catch(() => {});
  });

  it("cuts off a client whose queue fills, with resnapshot slow_consumer", async () => {
    const { app } = await setup({ queueLimit: 5 });
    const res = await cityRequest(app, bearer(CLI_TOKEN));
    for (let i = 0; i < 20; i++) await ingest(app, events("a", 10 + i));
    expect(engine?.hub.subscriberCount()).toBe(0);
    const reader = new SseReader(res);
    const frames = await take(reader, 100);
    expect(brief(frames.at(-1) as Frame)).toBe("resnapshot slow_consumer");
    expect(frames.length).toBeLessThan(12);
    await settled(() => engine?.hub.openStreams() === 0);
  });

  it("sends the registry before the cut-off when the queue fills while it is written", async () => {
    const { app } = await setup({ queueLimit: 2 });
    const pause = pauseFirstWrite((message) => message.event === "registry");
    const reader = new SseReader(await cityRequest(app, bearer(CLI_TOKEN)));
    await settled(pause.held);
    await ingest(app, events("a", 10, 3));
    pause.release();
    expect((await take(reader, 2)).map((frame) => frame.event)).toEqual(["registry", "resnapshot"]);
    expect(await reader.next()).toBeNull();
  });

  it("aborts a cut-off stream that is never read", async () => {
    const { app } = await setup({ queueLimit: 5, drainTimeoutMs: 40 });
    const res = await cityRequest(app, bearer(CLI_TOKEN));
    for (let i = 0; i < 20; i++) await ingest(app, events("a", 10 + i));
    expect(engine?.hub.openStreams()).toBe(1);
    await settled(() => engine?.hub.openStreams() === 0);
    await res.body?.cancel().catch(() => {});
  });

  it("aborts a stream whose client takes nothing for the drain timeout", async () => {
    const { app } = await setup({ drainTimeoutMs: 40 });
    const res = await cityRequest(app, bearer(CLI_TOKEN));
    for (let i = 0; i < 5; i++) await ingest(app, events("a", 10 + i));
    await settled(() => engine?.hub.openStreams() === 0 && engine.hub.subscriberCount() === 0);
    await res.body?.cancel().catch(() => {});
  });
});

describe("view=city project creation", () => {
  /** The project route wired to the engine's announcement, as `taskville serve` does it. */
  const withProjectRoute = () =>
    setup({}, ({ app, engine: booted }) =>
      registerProjectRoutes(app, {
        storage: booted.storage,
        onCreated: booted.announceProject,
      }),
    );

  it("announces a project created through the route before any of its events", async () => {
    const { app } = await withProjectRoute();
    const reader = await open(app);
    const created = await app.request(
      `${BASE}/v1/projects`,
      postJson({ id: "c", name: "See", roots: ["/srv/c"] }, bearer(CLI_TOKEN)),
    );
    expect(created.status).toBe(201);
    await ingest(app, events("c", 10));
    const frames = await take(reader, 2);
    expect(frames.map(brief)).toEqual(["project c 1", "event c 2"]);
    expect(frames[0]?.data).toEqual({ id: "c", name: "See", builtin: false, head: 1 });
    await reader.cancel();
  });

  it("announces what createProject made once, and nothing for a project already there", async () => {
    const { app } = await setup();
    const reader = await open(app);
    if (!engine) throw new Error("engine not booted");
    const project = { id: "c", name: "See", roots: ["/srv/c"] };
    const options = { onCreated: engine.announceProject };
    expect(createProject(engine.storage, project, options)).toBe(true);
    expect(createProject(engine.storage, project, options)).toBe(false);
    engine.announceProject("c");
    await ingest(app, events("c", 10));
    expect((await take(reader, 2)).map(brief)).toEqual(["project c 1", "event c 2"]);
    await reader.cancel();
  });

  it("announces a project it was not told about when its first event arrives", async () => {
    const { app } = await setup();
    const reader = await open(app);
    if (engine) addProject(engine.storage, "c");
    await ingest(app, events("c", 10));
    // Its head is already past that event, which the reader takes from the read routes.
    expect((await take(reader, 1)).map(brief)).toEqual(["project c 2"]);
    await ingest(app, events("c", 11));
    expect((await take(reader, 1)).map(brief)).toEqual(["event c 3"]);
    await reader.cancel();
  });

  it("finds a project it was not told about at the next heartbeat", async () => {
    const { app } = await setup({ heartbeatMs: 40 });
    const reader = await open(app);
    if (engine) addProject(engine.storage, "c");
    const frames: Frame[] = [];
    while (!frames.some((f) => f.event === "project")) frames.push(...(await take(reader, 1)));
    const heartbeat = (await take(reader, 1))[0];
    expect(heartbeat).toEqual({
      event: "heartbeat",
      data: { heads: { a: 1, b: 6, c: 1, unsorted: 1 } },
    });
    expect(frames.filter((f) => f.event === "project").map(brief)).toEqual(["project c 1"]);
    await reader.cancel();
  });
});

describe("view=city gaps", () => {
  it("reads a small gap in one project back from storage, when its next event arrives", async () => {
    const { app } = await setup();
    const reader = await open(app);
    commitUnannounced(events("a", 10, 3));
    await ingest(app, events("a", 20));
    await ingest(app, [...events("b", 20), ...events("a", 21)]);
    expect((await take(reader, 6)).map(brief)).toEqual([
      ...range("a", 2, 5),
      "event b 7",
      "event a 6",
    ]);
    await reader.cancel();
  });

  it("reads back a gap of 256 events", async () => {
    const { app } = await setup();
    const reader = await open(app);
    commitUnannounced(events("a", 1000, 255));
    await ingest(app, events("a", 20));
    const frames = await take(reader, 256);
    expect(frames.map(brief)).toEqual(range("a", 2, 257));
    await reader.cancel();
  });

  it("skips a gap of 257 events with resnapshot gap and goes on from the new head", async () => {
    const { app } = await setup();
    const reader = await open(app);
    commitUnannounced(events("a", 1000, 256));
    await ingest(app, events("a", 20));
    await ingest(app, [...events("b", 20), ...events("a", 21)]);
    expect((await take(reader, 3)).map(brief)).toEqual([
      "resnapshot gap a 258",
      "event b 7",
      "event a 259",
    ]);
    await reader.cancel();
  });

  it("finds a gap at the next heartbeat when no event announces it", async () => {
    const { app } = await setup({ heartbeatMs: 40 });
    const reader = await open(app);
    commitUnannounced([...events("a", 10, 2), ...events("b", 100, 300)]);
    const frames: Frame[] = [];
    while (!frames.some((f) => f.event === "heartbeat")) frames.push(...(await take(reader, 1)));
    expect(frames.map(brief)).toEqual([...range("a", 2, 3), "resnapshot gap b 306", "heartbeat"]);
    expect(frames.at(-1)?.data).toEqual({ heads: { a: 3, b: 306, unsorted: 1 } });
    // Nothing is left to recover: the next frame is the next heartbeat.
    expect((await take(reader, 1)).map(brief)).toEqual(["heartbeat"]);
    await reader.cancel();
  });

  it("never cuts off a client for what one heartbeat check finds", async () => {
    const { app } = await setup({ heartbeatMs: 40, queueLimit: 2 });
    const reader = await open(app);
    for (const id of ["c", "d", "e", "f"]) if (engine) addProject(engine.storage, id);
    const announced = new Set<string>();
    while (announced.size < 4) {
      const [frame] = await take(reader, 1);
      if (!frame) throw new Error("stream ended");
      expect(frame.event).not.toBe("resnapshot");
      if (frame.event === "project") announced.add(brief(frame));
    }
    expect([...announced]).toEqual(["project c 1", "project d 1", "project e 1", "project f 1"]);
    await reader.cancel();
  });

  it("makes a heartbeat check that found the queue full as soon as there is room", async () => {
    const beats: (() => void)[] = [];
    const real = globalThis.setInterval;
    vi.spyOn(globalThis, "setInterval").mockImplementation(((fn: () => void, ms: number) => {
      if (ms !== 54_321) return real(fn, ms);
      beats.push(fn);
      return real(() => {}, 1_000_000);
    }) as typeof setInterval);
    const { app } = await setup({ heartbeatMs: 54_321, queueLimit: 2 });
    const reader = await open(app);
    const pause = pauseFirstWrite((message) => message.event === "event");
    await ingest(app, events("b", 20));
    await settled(pause.held);
    await ingest(app, events("b", 21, 2)); // The queue is full.
    commitUnannounced(events("a", 10));
    expect(beats).toHaveLength(1);
    beats[0]?.();
    pause.release();
    expect((await take(reader, 5)).map(brief)).toEqual([
      ...range("b", 7, 9),
      "event a 2",
      "heartbeat",
    ]);
    await reader.cancel();
  });

  it("keeps a commit made while a page read from storage is being written", async () => {
    const { app } = await setup();
    const reader = await open(app);
    commitUnannounced(events("a", 10, 3));
    const pause = pauseFirstWrite((message) => message.event === "event");
    await ingest(app, events("a", 20));
    await settled(pause.held);
    await ingest(app, events("a", 21, 2));
    commitUnannounced(events("a", 30));
    await ingest(app, events("a", 31));
    pause.release();
    const sequences: Sequences = {};
    await collect(reader, sequences);
    expect(sequences).toEqual({ a: [2, 3, 4, 5, 6, 7, 8, 9] });
    await reader.cancel();
  });
});
