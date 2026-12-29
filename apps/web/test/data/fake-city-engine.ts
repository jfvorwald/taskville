import {
  projectStateHash,
  REDUCER_VERSION,
  replay,
} from "../../../../packages/domain/src/reducer/index.ts";
import {
  type EventType,
  type StoredEnvelope,
  storedEnvelopeSchemas,
} from "../../../../packages/protocol/src/index.ts";
import { SESSION_HEADER } from "../../src/pairing/pair.ts";
import { tick } from "./fake-engine.ts";

// A scripted stand-in for the engine's city stream, snapshot, timeline and project routes
// (contracts/http-api.md), served through a fake `fetch`, with several projects. The logs are
// real domain events, so snapshots are the real reducer's state. `old` answers like an engine
// without the city view.

export const SECRET = "s3cret";

/** Seconds after 10:00:00 UTC on the synthetic day, as a timestamp. */
export const at = (seconds: number): string =>
  new Date(Date.UTC(2026, 9, 30, 10, 0, 0) + seconds * 1000).toISOString();

export const NOW = Date.parse(at(30));

export interface Ids {
  agentId?: string;
  sessionId?: string;
  taskId?: string;
  /** Seconds after 10:00:00, for both `occurredAt` and `receivedAt`. Default 0. */
  at?: number;
  /** When it happened, if that is not when it was received. */
  occurred?: number;
  /** Read from a spool after the fact. */
  late?: boolean;
  /** The reducer closes a request only for an engine source. */
  sourceId?: string;
}

let nextEventId = 0;

/** A stored-envelope builder for one project, with sequences from 1. */
export function eventLog(projectId: string) {
  let seq = 0;
  return (
    type: EventType,
    payload: Record<string, unknown> = {},
    ids: Ids = {},
  ): StoredEnvelope => {
    seq += 1;
    nextEventId += 1;
    const time = at(ids.at ?? 0);
    return storedEnvelopeSchemas[type].parse({
      schemaVersion: 1,
      projectId,
      sourceId: ids.sourceId ?? "test",
      sourceEventId: `e-${seq}`,
      occurredAt: ids.occurred === undefined ? time : at(ids.occurred),
      type,
      payload,
      evidenceIds: [],
      provenance: "live",
      late: ids.late === true,
      eventId: `00000000-0000-4000-8000-${nextEventId.toString(16).padStart(12, "0")}`,
      receivedAt: time,
      ingestSequence: seq,
      ...(ids.agentId === undefined ? {} : { agentId: ids.agentId }),
      ...(ids.sessionId === undefined ? {} : { sessionId: ids.sessionId }),
      ...(ids.taskId === undefined ? {} : { taskId: ids.taskId }),
    }) as StoredEnvelope;
  };
}

export type Emit = ReturnType<typeof eventLog>;

export const register = (emit: Emit, agentId: string, seconds = 0): StoredEnvelope =>
  emit(
    "agent.registered",
    { sourceAgentId: `src-${agentId}`, displayName: agentId, role: "dev", kind: "session" },
    { agentId, at: seconds },
  );

/** `count` events of one agent, so a log can be grown to any length. */
export const filler = (emit: Emit, count: number, agentId = "a1"): StoredEnvelope[] =>
  Array.from({ length: count }, () => emit("agent.connected", {}, { agentId }));

export interface FakeProject {
  name: string;
  builtin: boolean;
  log: StoredEnvelope[];
}

interface Stream {
  view: "city" | "project";
  projectId: string;
  controller: ReadableStreamDefaultController<Uint8Array>;
}

interface Hold {
  match: (url: string) => boolean;
  /** The answer is made when the request arrives, not when it is released. */
  computeFirst: boolean;
  waiting: (() => void)[];
}

interface Fault {
  match: (url: string) => boolean;
  times: number;
  respond: () => Response;
}

const encoder = new TextEncoder();

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

export const sse = (event: string, data: unknown, id?: number): string =>
  `${id === undefined ? "" : `id: ${id}\n`}event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;

export const isStream = (url: string): boolean =>
  url.includes("/v1/attention/events") || /\/v1\/projects\/[^/]+\/events\?/.test(url);
export const isSnapshot = (url: string): boolean => url.includes("/snapshot");
export const isTimeline = (url: string): boolean => url.includes("/v1/timelines/");

export class FakeCityEngine {
  readonly projects = new Map<string, FakeProject>();
  requests: { url: string; headers: Headers }[] = [];
  /** Answer like an engine that does not know `view=city`. */
  old = false;
  down = false;
  /** Takes a city stream and sends nothing on it, as an engine that hangs. */
  mute = false;
  revoked = false;
  reducerVersion = REDUCER_VERSION;
  /** Cuts timeline pages shorter than the asked limit. */
  pageLimit: number | undefined;
  /** Serves one project's next snapshot at this sequence instead of the head. */
  snapshotAt = new Map<string, number>();
  /** Most reads (everything but the streams) in progress at once. */
  maxReading = 0;
  /** Requests whose signal was aborted before they were answered. */
  aborted: string[] = [];
  private reading = 0;
  private streams = new Set<Stream>();
  private holds: Hold[] = [];
  private faults: Fault[] = [];

  add(projectId: string, events: readonly StoredEnvelope[] = [], builtin = false): void {
    this.projects.set(projectId, { name: `Project ${projectId}`, builtin, log: [...events] });
  }

  log(projectId: string): StoredEnvelope[] {
    return this.project(projectId).log;
  }

  hash(projectId: string): string {
    return projectStateHash(replay(projectId, this.log(projectId)));
  }

  /** Appends without sending: what a viewer misses while it is not connected. */
  append(...events: StoredEnvelope[]): void {
    for (const event of events) this.project(event.projectId).log.push(event);
  }

  publish(...events: StoredEnvelope[]): void {
    this.append(...events);
    for (const event of events) {
      this.send("event", event);
      for (const stream of this.streams) {
        if (stream.view === "project" && stream.projectId === event.projectId) {
          this.write(stream, sse("event", event, event.ingestSequence));
        }
      }
    }
  }

  /** A project created while clients are connected: its `project` frame, then its events. */
  create(projectId: string, events: readonly StoredEnvelope[] = []): void {
    this.add(projectId);
    this.send("project", { id: projectId, name: `Project ${projectId}`, builtin: false, head: 0 });
    this.publish(...events);
  }

  /** A frame to every city stream. */
  send(event: string, data: unknown): void {
    this.raw(sse(event, data));
  }

  raw(text: string): void {
    for (const stream of this.streams) if (stream.view === "city") this.write(stream, text);
  }

  heartbeat(heads?: Record<string, number>): void {
    this.send("heartbeat", {
      heads: heads ?? Object.fromEntries([...this.projects].map(([id, p]) => [id, p.log.length])),
    });
  }

  gap(projectId: string): void {
    this.send("resnapshot", { reason: "gap", projectId, head: this.log(projectId).length });
  }

  slowConsumer(): void {
    this.send("resnapshot", { reason: "slow_consumer" });
    this.end();
  }

  end(): void {
    const open = [...this.streams];
    this.streams.clear();
    for (const stream of open) stream.controller.close();
  }

  drop(): void {
    const open = [...this.streams];
    this.streams.clear();
    for (const stream of open) stream.controller.error(new TypeError("network error"));
  }

  get openStreams(): number {
    return this.streams.size;
  }

  get cityUrls(): string[] {
    return this.requests.map((r) => r.url).filter((u) => u.includes("/v1/attention/events"));
  }

  get snapshotUrls(): string[] {
    return this.requests.map((r) => r.url).filter(isSnapshot);
  }

  get timelineUrls(): string[] {
    return this.requests.map((r) => r.url).filter(isTimeline);
  }

  /** Keeps matching requests unanswered until released. */
  hold(match: (url: string) => boolean, options: { computeFirst?: boolean } = {}) {
    const hold: Hold = { match, computeFirst: options.computeFirst === true, waiting: [] };
    this.holds.push(hold);
    return {
      held: () => hold.waiting.length,
      /** Answers what is waiting and keeps holding. */
      step: () => {
        for (const go of hold.waiting.splice(0)) go();
      },
      release: () => {
        this.holds = this.holds.filter((h) => h !== hold);
        for (const go of hold.waiting.splice(0)) go();
      },
    };
  }

  /** Answers the next `times` matching requests with `respond`, which may throw. */
  fail(match: (url: string) => boolean, respond: () => Response, times = 1): void {
    this.faults.push({ match, respond, times });
  }

  fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    const headers = new Headers(init?.headers);
    const signal = init?.signal ?? undefined;
    this.requests.push({ url, headers });
    const read = !isStream(url);
    if (read) {
      this.reading += 1;
      this.maxReading = Math.max(this.maxReading, this.reading);
    }
    try {
      await tick();
      const hold = this.holds.find((h) => h.match(url));
      const early = hold?.computeFirst ? this.answer(url, headers, signal) : undefined;
      if (hold !== undefined) await this.wait(hold, url, signal);
      if (signal?.aborted) {
        this.aborted.push(url);
        throw new DOMException("aborted", "AbortError");
      }
      return early ?? this.answer(url, headers, signal);
    } finally {
      if (read) this.reading -= 1;
    }
  };

  private wait(hold: Hold, url: string, signal: AbortSignal | undefined): Promise<void> {
    return new Promise((resolve, reject) => {
      const onAbort = () => {
        hold.waiting = hold.waiting.filter((go) => go !== resolve);
        this.aborted.push(url);
        reject(new DOMException("aborted", "AbortError"));
      };
      if (signal?.aborted) return onAbort();
      signal?.addEventListener("abort", onAbort, { once: true });
      hold.waiting.push(resolve);
    });
  }

  private answer(url: string, headers: Headers, signal: AbortSignal | undefined): Response {
    if (this.down) throw new TypeError("fetch failed");
    if (this.revoked || headers.get(SESSION_HEADER) !== SECRET) {
      return json({ error: "unauthorized" }, 401);
    }
    const fault = this.faults.find((f) => f.times > 0 && f.match(url));
    if (fault !== undefined) {
      fault.times -= 1;
      return fault.respond();
    }
    const { pathname, searchParams } = new URL(url, "http://127.0.0.1");
    const parts = pathname.split("/").slice(2).map(decodeURIComponent);
    if (pathname === "/v1/attention/events") return this.attention(searchParams, signal);
    if (pathname === "/v1/projects") return this.list();
    const [area, id = "", leaf] = parts;
    const projectId = area === "timelines" ? id.replace(/^live:/, "") : id;
    if (!this.projects.has(projectId)) return json({ error: "unknown_project" }, 404);
    if (area === "timelines" && leaf === "events") return this.timeline(id, searchParams);
    if (leaf === "snapshot") return this.snapshot(projectId);
    if (leaf === "events") {
      const after = Number(searchParams.get("after"));
      const backlog = this.log(projectId)
        .filter((e) => e.ingestSequence > after)
        .map((e) => sse("event", e, e.ingestSequence));
      return this.open("project", projectId, backlog, signal);
    }
    return json({ error: "not_found" }, 404);
  }

  private attention(params: URLSearchParams, signal: AbortSignal | undefined): Response {
    if (this.mute) return this.open("city", "", [], signal);
    if (this.old) {
      const first = sse("snapshot", { projects: [], computedAt: at(30) });
      return this.open("city", "", [first], signal);
    }
    const selected = params.get("selected");
    if (selected !== null && !this.projects.has(selected)) {
      return json({ error: "unknown_project" }, 404);
    }
    const projects = [...this.projects]
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([id, p]) => ({ id, name: p.name, builtin: p.builtin, head: p.log.length }));
    return this.open("city", "", [sse("registry", { projects, computedAt: at(30) })], signal);
  }

  private list(): Response {
    return json({
      projects: [...this.projects].map(([id, p]) => ({
        id,
        name: p.name,
        roots: [],
        builtin: p.builtin,
        head: p.log.length,
        lastEventAt: p.log.at(-1)?.receivedAt ?? null,
      })),
    });
  }

  private snapshot(projectId: string): Response {
    const log = this.log(projectId);
    const cursor = this.snapshotAt.get(projectId) ?? log.length;
    this.snapshotAt.delete(projectId);
    const state = replay(projectId, log.slice(0, cursor));
    return json({
      projectId,
      cursor: state.head,
      reducerVersion: this.reducerVersion,
      stateHash: projectStateHash(state),
      state,
      attention: [],
      computedAt: at(30),
    });
  }

  private timeline(timelineId: string, params: URLSearchParams): Response {
    const log = this.log(timelineId.replace(/^live:/, ""));
    const from = Number(params.get("cursor") ?? params.get("from") ?? 1);
    const to = Math.min(Number(params.get("to") ?? log.length), log.length);
    const limit = Math.min(Number(params.get("limit") ?? 200), this.pageLimit ?? 1000);
    const events = log.filter((e) => e.ingestSequence >= from && e.ingestSequence <= to);
    const page = events.slice(0, limit);
    const last = page.at(-1)?.ingestSequence;
    const nextCursor = last !== undefined && last < to ? String(last + 1) : null;
    return json({ timelineId, events: page, nextCursor });
  }

  private open(
    view: Stream["view"],
    projectId: string,
    first: readonly string[],
    signal: AbortSignal | undefined,
  ): Response {
    let self: Stream | undefined;
    const body = new ReadableStream<Uint8Array>({
      start: (controller) => {
        self = { view, projectId, controller };
        for (const text of first) controller.enqueue(encoder.encode(text));
        this.streams.add(self);
      },
      cancel: () => {
        if (self) this.streams.delete(self);
      },
    });
    signal?.addEventListener("abort", () => {
      if (self) this.streams.delete(self);
      try {
        self?.controller.error(new DOMException("aborted", "AbortError"));
      } catch {
        // already closed
      }
    });
    return new Response(body, { status: 200, headers: { "Content-Type": "text/event-stream" } });
  }

  private write(stream: Stream, text: string): void {
    stream.controller.enqueue(encoder.encode(text));
  }

  private project(projectId: string): FakeProject {
    const project = this.projects.get(projectId);
    if (project === undefined) throw new Error(`no project ${projectId}`);
    return project;
  }
}
