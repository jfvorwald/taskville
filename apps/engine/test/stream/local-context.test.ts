import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { type ProjectState, projectStateHash, reduce, replay } from "@taskville/domain/reducer";
import type { SnapshotResponse, StoredEnvelope } from "@taskville/protocol";
import pino from "pino";
import { afterEach, describe, expect, it } from "vitest";
import { openEvidenceStore } from "../../src/evidence/index.ts";
import { registerFeedRoutes } from "../../src/feed/index.ts";
import { IngestPipeline } from "../../src/ingest/index.ts";
import { bootEngine } from "../../src/stream/index.ts";
import {
  BRIDGE_TOKEN,
  bearer,
  CLI_TOKEN,
  makeApp,
  ORIGIN,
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
  streamRequest,
  useDbPath,
} from "./helpers.ts";

// M11.10 (#578): `title` and `promptLine` reach a paired browser session and no other reader.
// Every other reader gets the state and events without them, and the hash of what it got.

const dbPath = useDbPath();
let engine: Engine | undefined;
// Windows deletes no folder that holds an open database.
const stores: { close(): void }[] = [];
afterEach(() => {
  engine?.close();
  engine = undefined;
  for (const store of stores.splice(0)) store.close();
});

const TITLE = "Synthetic title marker";
const LINE = "Synthetic prompt marker";
/** Matches either marker and either field name, so an empty field would be found too. */
const LOCAL = /Synthetic (title|prompt) marker|"title":|"promptLine":/;

const who = { agentId: "claude-code:s1", sessionId: "s1", sourceId: "claude-code" };
const started = (id: string, title = TITLE) =>
  input(id, {
    ...who,
    type: "session.started",
    payload: { title, workingDirectory: "/repo/synthetic" },
  });
const prompted = (id: string, promptLine = LINE) =>
  input(id, { ...who, type: "session.prompt_submitted", payload: { promptLine } });

type App = ReturnType<typeof makeApp>["app"];
type Reader = "cli" | "session";
const ORDERS: Reader[][] = [
  ["cli", "session"],
  ["session", "cli"],
];

function boot(options: Parameters<typeof bootInProcess>[1] = {}) {
  const booted = bootInProcess(dbPath(), options);
  engine = booted.engine;
  if (engine.storage.project("demo") === undefined) addProject(engine.storage, "demo");
  const secret = booted.pairing.exchange(booted.pairing.issueCode()) ?? "";
  const headers: Record<Reader, Record<string, string>> = {
    cli: bearer(CLI_TOKEN),
    session: { ...sessionHeaders(secret), Origin: ORIGIN },
  };
  return { ...booted, engine: booted.engine, headers };
}

const get = (app: App, path: string, headers: Record<string, string>) =>
  Promise.resolve(app.request(`${BASE}${path}`, { headers }));

async function snapshot(app: App, headers: Record<string, string>): Promise<SnapshotResponse> {
  const res = await get(app, "/v1/projects/demo/snapshot", headers);
  expect(res.status).toBe(200);
  return (await res.json()) as SnapshotResponse;
}

const asState = (body: { state: unknown }): ProjectState => body.state as ProjectState;

/** The state a paired session sees, less the two fields: what every other reader must get. */
function without(state: ProjectState): ProjectState {
  const copy = JSON.parse(JSON.stringify(state)) as ProjectState;
  for (const session of Object.values(copy.sessions) as unknown as Record<string, unknown>[]) {
    delete session.title;
    delete session.promptLine;
  }
  return copy;
}

const stored = () => {
  const projection = engine?.storage.projection<ProjectState>("demo");
  if (!projection) throw new Error("no projection");
  return projection;
};

const envelopes = (frames: Frame[]) => frames.map((frame) => frame.data as StoredEnvelope);

/** Reads `count` event frames of one project's stream, then leaves. */
async function follow(app: App, headers: Record<string, string>, query: string, count: number) {
  const reader = new SseReader(await streamRequest(app, "demo", headers, query));
  const frames = await reader.events(count);
  await reader.cancel();
  return frames;
}

describe("project snapshot", () => {
  it.each(ORDERS)("gives %s first then %s each its own state and hash", async (a, b) => {
    const { app, headers } = boot();
    await ingest(app, [started("s"), prompted("p")]);

    const bodies = {} as Record<Reader, SnapshotResponse>;
    for (const reader of [a, b] as Reader[]) bodies[reader] = await snapshot(app, headers[reader]);
    // And both at once.
    const together = await Promise.all(
      ([a, b] as Reader[]).map((reader) => snapshot(app, headers[reader])),
    );
    expect(together.map((body) => body.stateHash)).toEqual([
      bodies[a as Reader].stateHash,
      bodies[b as Reader].stateHash,
    ]);

    const { cli, session } = bodies;
    expect(asState(session).sessions.s1).toMatchObject({ title: TITLE, promptLine: LINE });
    expect(session.stateHash).toBe(stored().stateHash);
    expect(session.stateHash).toBe(projectStateHash(asState(session)));

    expect(JSON.stringify(cli)).not.toMatch(LOCAL);
    expect(asState(cli)).toEqual(without(asState(session)));
    expect(cli.stateHash).toBe(projectStateHash(asState(cli)));
    expect(cli.stateHash).not.toBe(session.stateHash);
    expect(cli.cursor).toBe(session.cursor);

    // Reading changes nothing that is stored.
    expect(stored().state.sessions.s1).toMatchObject({ title: TITLE, promptLine: LINE });
    expect(projectStateHash(stored().state)).toBe(stored().stateHash);
  });

  it("gives every reader the stored hash when there is nothing to leave out", async () => {
    const { app, headers } = boot();
    await ingest(app, [input("e1")]);
    expect((await snapshot(app, headers.cli)).stateHash).toBe(stored().stateHash);
  });

  it("filters a state replayed from the log when the projection is stale", async () => {
    const { app, headers } = boot();
    await ingest(app, [started("s"), prompted("p")]);
    const head = engine?.storage.head("demo") as number;
    engine?.storage.transaction((tx) =>
      tx.writeProjection({
        projectId: "demo",
        reducerVersion: 1,
        head,
        state: { projectId: "demo" },
      }),
    );
    const cli = await snapshot(app, headers.cli);
    expect(JSON.stringify(cli)).not.toMatch(LOCAL);
    expect(cli.stateHash).toBe(projectStateHash(asState(cli)));
    expect(JSON.stringify(await snapshot(app, headers.session))).toContain(LINE);
  });
});

describe("project event stream", () => {
  it.each(ORDERS)("sends %s and %s their own backlog and live events", async (a, b) => {
    const { app, headers } = boot();
    await ingest(app, [started("s")]);
    const open = {} as Record<Reader, SseReader>;
    for (const reader of [a, b] as Reader[]) {
      open[reader] = new SseReader(await streamRequest(app, "demo", headers[reader]));
    }
    // project.created and session.started are the backlog; the prompt arrives live.
    const frames = {
      cli: await open.cli.events(2),
      session: await open.session.events(2),
    };
    await ingest(app, [prompted("p")]);
    frames.cli.push(...(await open.cli.events(1)));
    frames.session.push(...(await open.session.events(1)));
    await open.cli.cancel();
    await open.session.cancel();

    expect(JSON.stringify(frames.cli)).not.toMatch(LOCAL);
    expect(envelopes(frames.session).map((e) => e.payload)).toEqual(
      expect.arrayContaining([expect.objectContaining({ title: TITLE }), { promptLine: LINE }]),
    );
    // The same events, IDs and order; only the two fields differ.
    expect(frames.cli.map((f) => f.id)).toEqual([1, 2, 3]);
    expect(envelopes(frames.cli).map((e) => e.eventId)).toEqual(
      envelopes(frames.session).map((e) => e.eventId),
    );
    expect(envelopes(frames.cli)[1]?.payload).toEqual({ workingDirectory: "/repo/synthetic" });

    // Each reader's replay of what it was sent matches its own snapshot and hash.
    for (const reader of ["cli", "session"] as const) {
      const state = replay("demo", envelopes(frames[reader]));
      const body = await snapshot(app, headers[reader]);
      expect(projectStateHash(state)).toBe(body.stateHash);
      expect(JSON.parse(JSON.stringify(state))).toEqual(body.state);
    }
  });

  it("sends the same after a reconnect, and onto a snapshot taken midway", async () => {
    const { app, headers } = boot();
    await ingest(app, [started("s"), prompted("p1", `${LINE} one`)]);
    const midway = {
      cli: await snapshot(app, headers.cli),
      session: await snapshot(app, headers.session),
    };
    await ingest(app, [prompted("p2", `${LINE} two`), started("s2", `${TITLE} two`)]);

    for (const reader of ["cli", "session"] as const) {
      const cursor = midway[reader].cursor;
      const headersAt = { ...headers[reader], "Last-Event-ID": String(cursor) };
      const rest = envelopes(await follow(app, headersAt, "", 2));
      const state = rest.reduce(reduce, asState(midway[reader]));
      const final = await snapshot(app, headers[reader]);
      expect(projectStateHash(state)).toBe(final.stateHash);
      expect(JSON.parse(JSON.stringify(state))).toEqual(final.state);
      if (reader === "cli") expect(JSON.stringify(rest)).not.toMatch(LOCAL);
      else expect(JSON.stringify(rest)).toContain(`${LINE} two`);
    }
  });

  it("leaves the fields out of events read back after a missed broadcast", async () => {
    const { app, headers } = boot({ heartbeatMs: 20 });
    const reader = new SseReader(await streamRequest(app, "demo", headers.cli, "?after=1"));
    if (!engine) throw new Error("no engine");
    new IngestPipeline({ storage: engine.storage }).ingest([started("s"), prompted("p")]);
    const frames = await reader.events(2);
    await reader.cancel();
    expect(frames).toHaveLength(2);
    expect(JSON.stringify(frames)).not.toMatch(LOCAL);
  });
});

describe("all-project stream", () => {
  /** Reads until `count` events arrived, keeping every frame. */
  async function until(reader: SseReader, count: number): Promise<Frame[]> {
    const frames: Frame[] = [];
    while (frames.filter((f) => f.event === "event").length < count) {
      const frame = await reader.next();
      if (frame === null) break;
      frames.push(frame);
    }
    return frames;
  }
  const city = async (app: App, headers: Record<string, string>) =>
    new SseReader(await get(app, "/v1/attention/events?view=city", headers));

  it.each(ORDERS)("sends %s and %s their own live events", async (a, b) => {
    const { app, headers } = boot();
    const open = {} as Record<Reader, SseReader>;
    for (const reader of [a, b] as Reader[]) open[reader] = await city(app, headers[reader]);
    await ingest(app, [started("s"), prompted("p")]);
    const cli = await until(open.cli, 2);
    const session = await until(open.session, 2);
    await open.cli.cancel();
    await open.session.cancel();
    expect(JSON.stringify(cli)).not.toMatch(LOCAL);
    expect(JSON.stringify(session)).toContain(TITLE);
    expect(JSON.stringify(session)).toContain(LINE);
  });

  it("leaves the fields out of events read back after a missed broadcast", async () => {
    const { app, headers } = boot({ heartbeatMs: 20 });
    const readers = {
      cli: await city(app, headers.cli),
      session: await city(app, headers.session),
    };
    await readers.cli.next();
    await readers.session.next();
    if (!engine) throw new Error("no engine");
    new IngestPipeline({ storage: engine.storage }).ingest([started("s"), prompted("p")]);
    const cli = await until(readers.cli, 2);
    const session = await until(readers.session, 2);
    await readers.cli.cancel();
    await readers.session.cancel();
    expect(cli.filter((f) => f.event === "event")).toHaveLength(2);
    expect(JSON.stringify(cli)).not.toMatch(LOCAL);
    expect(JSON.stringify(session)).toContain(LINE);
  });
});

describe("readers that are not a paired session", () => {
  const PATHS = [
    "/v1/projects",
    "/v1/projects/demo/snapshot",
    "/v1/projects/demo/timelines",
    "/v1/timelines/live:demo/state?at=999",
    "/v1/timelines/live:demo/state?at=2",
    "/v1/timelines/live:demo/events",
    "/v1/agents/claude-code:s1/crew",
    "/health",
  ];
  const STREAMS = [
    "/v1/projects/demo/events",
    "/v1/attention/events",
    "/v1/attention/events?view=city",
    "/v1/agents/claude-code:s1/feed",
  ];

  /** Everything a stream sends until it goes quiet. */
  async function drain(app: App, path: string, headers: Record<string, string>): Promise<string> {
    const res = await get(app, path, headers);
    expect(res.status).toBe(200);
    const reader = new SseReader(res);
    const frames: Frame[] = [];
    for (;;) {
      const frame = await reader.next(150).catch(() => null);
      if (frame === null) break;
      frames.push(frame);
    }
    await reader.cancel();
    return JSON.stringify(frames);
  }

  async function populated() {
    const booted = boot();
    // The agent feed and crew, as `serve` registers them.
    const evidence = openEvidenceStore(join(dirname(dbPath()), "evidence.db"));
    stores.push(evidence);
    registerFeedRoutes(booted.app, {
      storage: booted.engine.storage,
      hub: booted.engine.hub,
      pairing: booted.pairing,
      evidence,
    });
    await ingest(booted.app, [
      input("r", {
        ...who,
        type: "agent.registered",
        payload: { sourceAgentId: "s1", displayName: "jordan", role: "main", kind: "session" },
      }),
      started("s"),
      prompted("p"),
      input("t", {
        ...who,
        type: "tool_call.started",
        payload: { toolCallId: "tc-1", toolName: "Read" },
      }),
    ]);
    return booted;
  }

  it.each(PATHS)("never sees the fields at %s", async (path) => {
    const { app, headers } = await populated();
    const res = await get(app, path, headers.cli);
    expect(res.status).toBe(200);
    expect(await res.text()).not.toMatch(LOCAL);
  });

  it.each(STREAMS)("never sees the fields on %s", async (path) => {
    const { app, headers } = await populated();
    expect(await drain(app, path, headers.cli)).not.toMatch(LOCAL);
  });

  it("gets nothing with the bridge token", async () => {
    const { app } = await populated();
    for (const path of [...PATHS.filter((p) => p !== "/health"), ...STREAMS]) {
      const res = await get(app, path, bearer(BRIDGE_TOKEN));
      expect(res.status, path).toBe(403);
      expect(await res.text(), path).not.toMatch(LOCAL);
    }
  });
});

describe("restart and revocation", () => {
  it("gives the same states and hashes after a restart", async () => {
    const first = boot();
    await ingest(first.app, [started("s"), prompted("p")]);
    const before = {
      cli: await snapshot(first.app, first.headers.cli),
      session: await snapshot(first.app, first.headers.session),
    };
    first.engine.close();

    const second = boot();
    for (const reader of ["cli", "session"] as const) {
      const after = await snapshot(second.app, second.headers[reader]);
      expect(after.stateHash).toBe(before[reader].stateHash);
      expect(after.state).toEqual(before[reader].state);
      const frames = envelopes(await follow(second.app, second.headers[reader], "", 3));
      expect(projectStateHash(replay("demo", frames))).toBe(before[reader].stateHash);
    }
  });

  it("ends a revoked session's streams and refuses its reads", async () => {
    const { app, headers, pairing } = boot();
    const project = new SseReader(await streamRequest(app, "demo", headers.session, "?after=1"));
    const city = new SseReader(await get(app, "/v1/attention/events?view=city", headers.session));
    await city.next();
    const cli = new SseReader(await streamRequest(app, "demo", headers.cli, "?after=1"));
    pairing.unpairAll();
    await ingest(app, [started("s"), prompted("p")]);

    for (const reader of [project, city]) {
      expect(await reader.next().catch(() => null)).toBeNull();
    }
    expect(JSON.stringify(await cli.events(2))).not.toMatch(LOCAL);
    await cli.cancel();
    for (const path of ["/v1/projects/demo/snapshot", "/v1/timelines/live:demo/events"]) {
      const res = await get(app, path, headers.session);
      expect(res.status).toBe(401);
      expect(await res.text()).not.toMatch(LOCAL);
    }
  });
});

describe("what is written on the way in", () => {
  const PASSWORD = ["synthetic", "planted", "hunter2"].join("-");
  const SECOND = ["synthetic", "second", "line", "marker"].join("-");

  it("keeps a planted secret out of the database, the logs and the answers", async () => {
    const logs: string[] = [];
    const logger = pino({ level: "trace" }, { write: (line: string) => void logs.push(line) });
    const { app, pairing, logLines } = makeApp();
    engine = bootEngine({ app, dbPath: dbPath(), pairing, logger, heartbeatMs: 60_000 });
    addProject(engine.storage, "demo");

    const res = await app.request(`${BASE}/v1/events/batch`, {
      method: "POST",
      headers: { ...bearer(CLI_TOKEN), "Content-Type": "application/json" },
      body: JSON.stringify({
        events: [
          started("s", `password is ${PASSWORD}`),
          prompted("p1", `Fix the form\r\n${SECOND}`),
          prompted("p2", `Run it\napi_key=${PASSWORD}`),
          // Rejected: a field of the wrong type, and an event type that has no such field.
          input("bad", { ...who, type: "session.started", payload: { title: [PASSWORD] } }),
          input("odd", { ...who, type: "session.ended", payload: { promptLine: PASSWORD } }),
        ],
      }),
    });
    const answer = await res.text();
    expect(JSON.parse(answer).results.map((r: { status: string }) => r.status)).toEqual([
      "accepted",
      "accepted",
      "accepted",
      "rejected",
      "rejected",
    ]);
    const folder = dirname(dbPath());
    const files = readdirSync(folder).map((name) => readFileSync(join(folder, name), "latin1"));
    expect(files.join("")).toContain("Fix the form");
    for (const text of [answer, ...files, ...logs, ...logLines]) {
      expect(text).not.toContain(PASSWORD);
      expect(text).not.toContain(SECOND);
    }
  });
});
