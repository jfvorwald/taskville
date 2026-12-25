import { type ProjectState, projectStateHash, replay } from "@taskville/domain/reducer";
import { type StoredEnvelope, storedEnvelopeSchemas } from "@taskville/protocol";
import { afterEach, describe, expect, it } from "vitest";
import { clientContentHash } from "../../src/storage/index.ts";
import { bearer, CLI_TOKEN, ORIGIN, sessionHeaders } from "../http/helpers.ts";
import {
  addProject,
  bootInProcess,
  type Engine,
  getJson,
  ingest,
  input,
  useDbPath,
} from "./helpers.ts";

// M11.10 (#578): timeline state and event pages leave `title` and `promptLine` out for every
// reader but a paired session, on the live recording and on archives.

const dbPath = useDbPath();
let engine: Engine | undefined;
afterEach(() => {
  engine?.close();
  engine = undefined;
});

const TITLE = "Synthetic title marker";
const LINE = "Synthetic prompt marker";
const LOCAL = /Synthetic (title|prompt) marker|"title":|"promptLine":/;
const who = { agentId: "claude-code:s1", sessionId: "s1", sourceId: "claude-code" };

interface StateBody {
  at: number;
  stateHash: string;
  state: ProjectState;
}
interface EventsBody {
  events: StoredEnvelope[];
  nextCursor: string | null;
}

async function boot(prompts = 3) {
  const booted = bootInProcess(dbPath());
  engine = booted.engine;
  addProject(engine.storage, "demo");
  const secret = booted.pairing.exchange(booted.pairing.issueCode()) ?? "";
  const headers = {
    cli: bearer(CLI_TOKEN),
    session: { ...sessionHeaders(secret), Origin: ORIGIN },
  };
  await ingest(booted.app, [
    input("s", { ...who, type: "session.started", payload: { title: TITLE } }),
    ...Array.from({ length: prompts }, (_, i) =>
      input(`p${i}`, {
        ...who,
        type: "session.prompt_submitted",
        payload: { promptLine: `${LINE} ${i}` },
      }),
    ),
  ]);
  return { ...booted, engine: booted.engine, headers };
}

type Booted = Awaited<ReturnType<typeof boot>>;

async function state(
  booted: Booted,
  reader: "cli" | "session",
  at: number | string,
  id = "live:demo",
) {
  const { body, status } = await getJson<StateBody>(
    booted.app,
    `/v1/timelines/${id}/state?at=${at}`,
    booted.headers[reader],
  );
  expect(status).toBe(200);
  return body;
}

async function pages(booted: Booted, reader: "cli" | "session", limit: number, id = "live:demo") {
  const events: StoredEnvelope[] = [];
  let cursor: string | null = null;
  do {
    const query: string = `limit=${limit}${cursor === null ? "" : `&cursor=${cursor}`}`;
    const { body }: { body: EventsBody } = await getJson<EventsBody>(
      booted.app,
      `/v1/timelines/${id}/events?${query}`,
      booted.headers[reader],
    );
    events.push(...body.events);
    cursor = body.nextCursor;
  } while (cursor !== null);
  return events;
}

/** Both reads of one position, in both orders: what was sent always matches its hash. */
async function compare(booted: Booted, at: number | string, line: string, id = "live:demo") {
  for (const order of [
    ["cli", "session"],
    ["session", "cli"],
  ] as const) {
    const bodies = {} as Record<"cli" | "session", StateBody>;
    for (const reader of order) bodies[reader] = await state(booted, reader, at, id);
    const { cli, session } = bodies;
    expect(session.state.sessions.s1).toMatchObject({ title: TITLE, promptLine: line });
    expect(session.stateHash).toBe(projectStateHash(session.state));
    expect(JSON.stringify(cli)).not.toMatch(LOCAL);
    expect(cli.stateHash).toBe(projectStateHash(cli.state));
    expect(cli.stateHash).not.toBe(session.stateHash);
    expect(cli.at).toBe(session.at);
  }
}

describe("live timeline", () => {
  it("filters state at the head, at an earlier position and by time", async () => {
    const booted = await boot();
    const head = booted.engine.storage.head("demo") as number;
    await compare(booted, head, `${LINE} 2`);
    await compare(booted, head - 1, `${LINE} 1`);
    await compare(booted, "2999-01-01T00:00:00Z", `${LINE} 2`);
    // The head state is the stored one, and so is its hash, for the paired session only.
    const stored = booted.engine.storage.projection<ProjectState>("demo");
    expect((await state(booted, "session", head)).stateHash).toBe(stored?.stateHash);
    expect(stored?.state.sessions.s1?.promptLine).toBe(`${LINE} 2`);
  });

  it("filters state replayed from a checkpoint", async () => {
    const booted = await boot(510);
    expect(booted.engine.storage.checkpoints().sequences("demo")).toContain(500);
    await compare(booted, 500, `${LINE} 497`);
    await compare(booted, 505, `${LINE} 502`);
  });

  it("pages events without the fields, and each replay matches its state", async () => {
    const booted = await boot();
    const head = booted.engine.storage.head("demo") as number;
    for (const reader of ["cli", "session"] as const) {
      const events = await pages(booted, reader, 1);
      expect(events.map((e) => e.ingestSequence)).toEqual([1, 2, 3, 4, 5]);
      expect(projectStateHash(replay("demo", events))).toBe(
        (await state(booted, reader, head)).stateHash,
      );
      if (reader === "cli") expect(JSON.stringify(events)).not.toMatch(LOCAL);
      else expect(JSON.stringify(events)).toContain(`${LINE} 2`);
    }
  });

  it("gives nothing more to a cursor that a paired session was handed", async () => {
    const booted = await boot();
    const first = await getJson<EventsBody>(
      booted.app,
      "/v1/timelines/live:demo/events?limit=1",
      booted.headers.session,
    );
    const next = await getJson<EventsBody>(
      booted.app,
      `/v1/timelines/live:demo/events?cursor=${first.body.nextCursor}`,
      booted.headers.cli,
    );
    expect(next.body.events.length).toBeGreaterThan(0);
    expect(JSON.stringify(next.body)).not.toMatch(LOCAL);
  });
});

describe("archive timeline", () => {
  const ARCHIVE = "3f0a6c1e-0b2d-4a5e-9c71-2d4f8a1b6e90";

  it("filters an archive's state and events the same way", async () => {
    const booted = await boot(0);
    const envelope = (sequence: number, type: "session.started" | "session.prompt_submitted") =>
      storedEnvelopeSchemas[type].parse({
        schemaVersion: 1,
        eventId: `00000000-0000-4000-8000-00000000000${sequence}`,
        projectId: "demo",
        sourceId: "claude-code",
        sourceEventId: `a${sequence}`,
        occurredAt: `2026-10-01T10:00:0${sequence}Z`,
        receivedAt: `2026-10-01T10:00:0${sequence}Z`,
        ingestSequence: sequence,
        type,
        agentId: who.agentId,
        sessionId: "s1",
        payload: type === "session.started" ? { title: TITLE } : { promptLine: LINE },
        evidenceIds: [],
        provenance: "imported",
        late: false,
      }) as StoredEnvelope;
    const archives = booted.engine.storage.archives();
    archives.create({
      id: ARCHIVE,
      projectId: "demo",
      kind: "transcripts",
      label: "synthetic",
      root: "/repo/synthetic",
      createdAt: "2026-10-30T12:00:00Z",
    });
    const written = [envelope(1, "session.started"), envelope(2, "session.prompt_submitted")];
    archives.complete(ARCHIVE, {
      events: written.map((e) => ({ envelope: e, contentHash: clientContentHash(e) })),
      counts: { read: 2, imported: 2, skipped: 0, malformed: 0 },
      finishedAt: "2026-10-30T12:00:00Z",
    });

    const id = `archive:${ARCHIVE}`;
    await compare(booted, 2, LINE, id);
    expect(JSON.stringify(await pages(booted, "cli", 1, id))).not.toMatch(LOCAL);
    expect(JSON.stringify(await pages(booted, "session", 1, id))).toContain(LINE);
  });
});
