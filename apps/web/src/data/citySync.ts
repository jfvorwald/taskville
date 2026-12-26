import { SESSION_HEADER } from "../pairing/pair.ts";
import { isUnread, RECENT_LIMIT } from "./city.ts";
import type {
  CityAudience,
  CitySync,
  CitySyncOptions,
  ProjectView,
  RecentEvents,
} from "./cityTypes.ts";
import {
  attentionSchema,
  type CityFrame,
  type CityProject,
  cityFrameSchema,
  type ProjectState,
  REDUCER_VERSION,
  type StoredEnvelope,
  snapshotResponseSchema,
  storedEnvelopeSchema,
  timestampSchema,
} from "./domain.ts";
import { readSseFrames } from "./sse.ts";
import { createDataStore, type DataState, type SyncError } from "./store.ts";
import { backoffMs, startSync } from "./sync.ts";

// Keeps a CityStore in step with the engine over one stream of every project
// (`/v1/attention/events?view=city`, contracts/http-api.md). Each project has its own position:
// snapshot at cursor N, then the stream's events above N, each once. The events up to N, for the
// recent line, are read from its timeline once the project is live. The registry that opens a
// stream says which projects fell behind while disconnected. An engine without the view is
// followed one project at a time.

/** Snapshot, timeline and project reads in progress at once, across all projects. */
const READS_AT_ONCE = 3;
/** Of those, recent events: a timeline that does not answer leaves room for the projects. */
const TAILS_AT_ONCE = 2;
/** A read not answered in full by then is given up and asked again. */
const READ_LIMIT_MS = 30_000;
/** Stream events held for projects still being read, in all. */
const BUFFER_LIMIT = 1000;

/** A 401: the session is over. */
class Unauthorized extends Error {}
/** An answer that is not a success. */
class Status extends Error {
  readonly status: number;
  constructor(status: number) {
    super(`HTTP ${status}`);
    this.status = status;
  }
}
/** A run of events that does not continue from the project's cursor: take a snapshot. */
class Gap extends Error {}
/** Retrying will not help this project. */
class Fatal extends Error {
  readonly code: SyncError;
  constructor(code: SyncError) {
    super(code);
    this.code = code;
  }
}

interface Tracked {
  readonly id: string;
  /** Aborts this project's reads when it is removed or must be read anew. */
  generation: AbortController;
  /** The highest sequence known to exist. */
  target: number;
  /** The next read must be a snapshot. */
  full: boolean;
  failed: boolean;
  /** Stream events not yet applied. */
  buffer: StoredEnvelope[];
  /** Events applied since the snapshot while the tail is unavailable. */
  since: StoredEnvelope[];
  /** Counts snapshot loads, so a tail read for an earlier one is dropped. */
  loads: number;
  working: boolean;
  retrying: boolean;
}

export function startCitySync(options: CitySyncOptions): CitySync {
  const { store, secret, fallbackProjectId } = options;
  const doFetch = options.fetch ?? globalThis.fetch.bind(globalThis);
  const sleep = options.sleep ?? abortableSleep;
  const headers = { [SESSION_HEADER]: secret };
  const keepsTail = options.surface !== "watch";
  const gate = limiter(READS_AT_ONCE);
  const tails = limiter(TAILS_AT_ONCE);
  const root = new AbortController();
  const projects = new Map<string, Tracked>();
  const tasks = new Set<Promise<unknown>>();

  const asked = ({ selected, observer }: CityAudience): CityAudience => ({
    ...(selected === undefined ? {} : { selected }),
    observer: observer || options.surface === "watch",
  });

  let audience = asked(options.audience ?? { observer: false });
  /** A selected project the engine said it does not have. */
  let refused: string | undefined;
  /** Aborted to reconnect at once, as for a changed audience. */
  let wake = new AbortController();
  let single = false;
  /** The signal of the open city stream; its reads end with it. */
  let stream = AbortSignal.abort();
  /** Reconnects since the stream last held: until a live event or a heartbeat. */
  let attempt = 0;

  store.getState().clear();

  const view = (id: string) => store.getState().projects.get(id);
  const cursorOf = (id: string) => view(id)?.cursor ?? 0;

  function spawn(task: Promise<unknown>): void {
    const settled = task.catch(() => {});
    tasks.add(settled);
    void settled.then(() => tasks.delete(settled));
  }

  async function idle(): Promise<void> {
    while (tasks.size > 0) await Promise.all(tasks);
  }

  function track(id: string): Tracked {
    const project: Tracked = {
      id,
      generation: new AbortController(),
      target: 0,
      full: true,
      failed: false,
      buffer: [],
      since: [],
      loads: 0,
      working: false,
      retrying: false,
    };
    projects.set(id, project);
    return project;
  }

  /** Ends the project's reads; what they return is dropped. */
  function supersede(project: Tracked): void {
    project.generation.abort();
    project.generation = new AbortController();
    project.working = false;
    project.retrying = false;
  }

  function remove(id: string): void {
    const project = projects.get(id);
    if (project) supersede(project);
    projects.delete(id);
    store.getState().removeProject(id);
  }

  /** The session is over: what was held is no longer the viewer's to see. */
  function revoke(): void {
    if (root.signal.aborted) return;
    projects.clear();
    store.getState().clear();
    store.getState().setStream({ connection: "failed", error: "unauthorized" });
    root.abort();
  }

  // --- Reads ---

  function read(url: string, signal: AbortSignal): Promise<unknown> {
    return gate(signal, async () => {
      const response = await doFetch(url, { headers, signal: limited(signal) });
      signal.throwIfAborted();
      if (!response.ok) {
        await response.body?.cancel().catch(() => {});
        if (response.status === 401) throw new Unauthorized();
        throw new Status(response.status);
      }
      // Malformed JSON is the server's fault; a body that fails to download is retried.
      const body: unknown = await response.json().catch((error: unknown) => {
        if (error instanceof SyntaxError) return undefined;
        throw error;
      });
      signal.throwIfAborted();
      return body;
    });
  }

  async function readSnapshot(
    id: string,
    signal: AbortSignal,
  ): Promise<{ state: ProjectState; computedAt: string }> {
    const body = await read(`/v1/projects/${encodeURIComponent(id)}/snapshot`, signal).catch(
      (error: unknown) => {
        if (error instanceof Status && error.status === 404) throw new Fatal("unknown_project");
        throw error;
      },
    );
    const parsed = snapshotResponseSchema.safeParse(body);
    if (!parsed.success) throw new Fatal("bad_response");
    const snapshot = parsed.data;
    if (snapshot.reducerVersion !== REDUCER_VERSION) throw new Fatal("reducer_mismatch");
    const state = snapshot.state as unknown as ProjectState;
    if (state.head !== snapshot.cursor || state.projectId !== id) throw new Fatal("bad_response");
    return { state, computedAt: snapshot.computedAt };
  }

  /** Exactly the events `from` to `to`, following the pages' cursors. */
  async function readEvents(
    id: string,
    from: number,
    to: number,
    signal: AbortSignal,
  ): Promise<StoredEnvelope[]> {
    const timeline = encodeURIComponent(`live:${id}`);
    const path = `/v1/timelines/${timeline}/events?from=${from}&to=${to}&limit=${RECENT_LIMIT}`;
    const events: StoredEnvelope[] = [];
    let cursor: string | null = null;
    do {
      const next: string = cursor === null ? "" : `&cursor=${encodeURIComponent(cursor)}`;
      const page = (await read(`${path}${next}`, signal)) as
        | { events?: unknown; nextCursor?: unknown }
        | undefined;
      if (!Array.isArray(page?.events)) throw new Gap();
      cursor = typeof page.nextCursor === "string" ? page.nextCursor : null;
      if (page.events.length === 0 && cursor !== null) throw new Gap();
      for (const item of page.events) {
        const event = storedEnvelopeSchema.safeParse(item);
        if (
          !event.success ||
          event.data.projectId !== id ||
          event.data.ingestSequence !== from + events.length ||
          event.data.ingestSequence > to
        ) {
          throw new Gap();
        }
        events.push(event.data);
      }
    } while (cursor !== null);
    if (events.length !== to - from + 1) throw new Gap();
    return events;
  }

  const readTail = (id: string, head: number, signal: AbortSignal) =>
    tails(signal, () => readEvents(id, Math.max(1, head - RECENT_LIMIT + 1), head, signal));

  const unread = (id: string) => {
    const found = view(id);
    return keepsTail && found?.state != null && isUnread(found.recent);
  };

  const asRecent = (events: readonly StoredEnvelope[]): RecentEvents => ({
    status: (events[0]?.ingestSequence ?? 1) === 1 ? "complete" : "clipped",
    events,
  });

  // --- One project ---

  /** Applies the project's next event; false when the reducer refuses it. */
  function apply(project: Tracked, event: StoredEnvelope, live: boolean): boolean {
    const collecting = unread(project.id);
    if (collecting) project.since = [...project.since, event].slice(-RECENT_LIMIT);
    try {
      store.getState().applyEvent(project.id, event, { live });
    } catch {
      return false;
    }
    if (live) attempt = 0;
    // A full run since the snapshot is a tail of its own; the older events need no read.
    if (collecting && project.since.length === RECENT_LIMIT) {
      store.getState().setRecent(project.id, asRecent(project.since));
    }
    return true;
  }

  /** Applies the buffered events that continue from the cursor. */
  function drain(project: Tracked, signal: AbortSignal): void {
    while (!signal.aborted && !project.full) {
      const event = project.buffer[0];
      const cursor = cursorOf(project.id);
      if (!event || event.ingestSequence > cursor + 1) return;
      project.buffer.shift();
      if (event.ingestSequence <= cursor) continue;
      if (!apply(project, event, true)) project.full = true;
    }
  }

  /** Asks for the tail until it is read, while the project stays as it is. */
  function fetchTail(project: Tracked, stop: AbortSignal): void {
    if (project.retrying || project.failed || !unread(project.id)) return;
    project.retrying = true;
    const { generation } = project;
    const signal = AbortSignal.any([stop, generation.signal]);
    const task = async () => {
      for (let n = 0; ; n += 1) {
        if (n > 0) await sleep(backoffMs(n), signal);
        if (signal.aborted || !unread(project.id)) return;
        const { loads } = project;
        const head = cursorOf(project.id);
        try {
          const events = await readTail(project.id, head, signal);
          if (signal.aborted) return;
          if (project.loads !== loads) continue;
          if (!unread(project.id)) return;
          const later = project.since.filter((event) => event.ingestSequence > head);
          project.since = [];
          const tail = [...events, ...later].slice(-RECENT_LIMIT);
          store.getState().setRecent(project.id, asRecent(tail));
          return;
        } catch (error) {
          if (error instanceof Unauthorized) return revoke();
          if (signal.aborted) return;
          if (project.loads === loads && unread(project.id)) {
            store.getState().setRecent(project.id, { status: "unavailable", events: [] });
          }
        }
      }
    };
    spawn(
      task().finally(() => {
        if (project.generation === generation) project.retrying = false;
      }),
    );
  }

  async function readAll(project: Tracked, signal: AbortSignal): Promise<void> {
    const { state, computedAt } = await readSnapshot(project.id, signal);
    signal.throwIfAborted();
    try {
      load(project, state, computedAt);
    } catch {
      // The state lacks something the store reads.
      throw new Fatal("bad_response");
    }
    project.full = false;
    project.target = Math.max(project.target, state.head);
  }

  /** Puts a snapshot in the store. The project does not wait for its tail. */
  function load(project: Tracked, state: ProjectState, observedAt: string | null): void {
    project.since = [];
    project.loads += 1;
    const status = keepsTail ? "loading" : "unavailable";
    const recent = keepsTail && state.head === 0 ? asRecent([]) : ({ status, events: [] } as const);
    store.getState().loadProject(project.id, { state, observedAt, recent });
  }

  async function readRange(
    project: Tracked,
    from: number,
    to: number,
    signal: AbortSignal,
  ): Promise<void> {
    const events = await readEvents(project.id, from, to, signal).catch((error: unknown) => {
      if (error instanceof Status && error.status === 404) throw new Gap();
      throw error;
    });
    for (const event of events) {
      signal.throwIfAborted();
      if (!apply(project, event, false)) throw new Gap();
    }
  }

  function fail(project: Tracked, error: SyncError): void {
    project.failed = true;
    project.buffer = [];
    store.getState().setProjectConnection(project.id, "failed", error);
  }

  function live(project: Tracked): void {
    store.getState().setProjectConnection(project.id, "live");
    fetchTail(project, stream);
  }

  /** Reads until the project has everything known to exist. */
  async function catchUp(project: Tracked, signal: AbortSignal): Promise<void> {
    store
      .getState()
      .setProjectConnection(project.id, view(project.id)?.state ? "stale" : "loading");
    for (let tries = 0; ; tries += 1) {
      drain(project, signal);
      if (signal.aborted) return;
      const cursor = cursorOf(project.id);
      if (!project.full && cursor >= project.target) break;
      if (tries > 0) await sleep(backoffMs(tries - 1), signal);
      if (signal.aborted) return;
      try {
        // Up to the first buffered event, which is then applied as the live one it is.
        const first = project.buffer[0]?.ingestSequence;
        const end = first === undefined ? project.target : Math.min(project.target, first - 1);
        if (project.full || !keepsTail || end - cursor > RECENT_LIMIT) {
          await readAll(project, signal);
        } else await readRange(project, cursor + 1, end, signal);
      } catch (error) {
        if (error instanceof Unauthorized) return revoke();
        if (signal.aborted) return;
        if (error instanceof Fatal) return fail(project, error.code);
        if (error instanceof Gap) project.full = true;
      }
    }
    project.working = false;
    live(project);
  }

  /** Brings one project up to date, unless a read of it is already doing so. */
  function kick(project: Tracked): void {
    if (stream.aborted || project.failed || project.working) return;
    drain(project, stream);
    if (stream.aborted) return;
    if (!project.full && cursorOf(project.id) >= project.target) {
      live(project);
      return;
    }
    project.working = true;
    const { generation } = project;
    spawn(
      catchUp(project, AbortSignal.any([stream, generation.signal])).finally(() => {
        if (project.generation === generation) project.working = false;
      }),
    );
  }

  // --- The city stream ---

  function list({ id, name, builtin, head }: CityProject): Tracked {
    store.getState().addProject(id, name, builtin);
    const project = projects.get(id);
    if (project) return project;
    const added = track(id);
    added.target = head;
    return added;
  }

  function registry(listed: readonly CityProject[]): void {
    const ids = new Set(listed.map((p) => p.id));
    for (const id of [...projects.keys()]) if (!ids.has(id)) remove(id);
    const found = listed.map((entry) => {
      const project = list(entry);
      // A head below the cursor is another log: nothing held carries over.
      if (entry.head < cursorOf(entry.id)) project.full = true;
      project.target = entry.head;
      return project;
    });
    // After the projects are listed, so a live city is never an empty one by mistake.
    store.getState().setStream({ mode: "city", connection: "live", error: null });
    for (const project of found) kick(project);
  }

  function buffer(event: StoredEnvelope): void {
    const project = projects.get(event.projectId);
    if (!project || project.failed) return;
    const sequence = event.ingestSequence;
    project.target = Math.max(project.target, sequence);
    if (!project.full && sequence <= cursorOf(project.id)) return;
    project.buffer.push(event);
    let total = 0;
    let largest = project;
    for (const other of projects.values()) {
      total += other.buffer.length;
      if (other.buffer.length > largest.buffer.length) largest = other;
    }
    // What is dropped stays below its target, so the project is read again for it.
    if (total > BUFFER_LIMIT) largest.buffer = [];
    kick(project);
  }

  function handle(frame: CityFrame): void {
    switch (frame.event) {
      case "registry":
        registry(frame.data.projects);
        break;
      case "event":
        buffer(frame.data);
        break;
      case "project": {
        const project = list(frame.data);
        project.target = Math.max(project.target, frame.data.head);
        kick(project);
        break;
      }
      case "heartbeat":
        attempt = 0;
        for (const [id, head] of Object.entries(frame.data.heads)) {
          const project = projects.get(id);
          if (!project || head <= project.target) continue;
          project.target = head;
          kick(project);
        }
        break;
      case "resnapshot": {
        if (frame.data.reason === "slow_consumer") throw new Error("cut off");
        const project = projects.get(frame.data.projectId);
        if (!project || project.failed) break;
        supersede(project);
        project.full = true;
        project.buffer = [];
        project.target = frame.data.head;
        kick(project);
      }
    }
  }

  /** One city stream until it ends; true when the engine has no city view. */
  async function follow(signal: AbortSignal): Promise<boolean> {
    const { selected, observer } = audience;
    const query = new URLSearchParams({ view: "city" });
    if (selected !== undefined && selected !== refused) query.set("selected", selected);
    if (observer) query.set("observer", "true");
    const response = await doFetch(`/v1/attention/events?${query}`, {
      headers: { ...headers, Accept: "text/event-stream" },
      signal,
    });
    if (signal.aborted || !response.ok || response.body === null) {
      await response.body?.cancel().catch(() => {});
      if (signal.aborted) return false;
      if (response.status === 401) throw new Unauthorized();
      // The selected project does not exist: connect without naming it.
      if (response.status === 404) refused = selected;
      throw new Status(response.status);
    }
    stream = signal;
    let registered = false;
    for await (const raw of readSseFrames(response.body, signal)) {
      if (signal.aborted) break;
      let data: unknown;
      try {
        data = raw.data === undefined ? undefined : JSON.parse(raw.data);
      } catch {
        data = undefined;
      }
      if (!registered && raw.event === "snapshot" && isAttentionSnapshot(data)) return true;
      const frame = cityFrameSchema.safeParse({ event: raw.event, data });
      if (!frame.success || (!registered && frame.data.event !== "registry")) {
        // No telling which project it was about, so no position is trusted.
        for (const project of projects.values()) project.full = true;
        throw new Error("invalid frame");
      }
      registered = true;
      handle(frame.data);
      if (refused !== undefined && projects.has(refused)) {
        // The selected project exists by now: connect again, naming it. At once when it was just
        // created; a registry that lists what the engine refused a moment ago is not trusted so.
        refused = undefined;
        if (frame.data.event === "registry") throw new Error("selected project exists");
        wake.abort();
      }
    }
    return false;
  }

  /** Keeps the last view and says it is no longer current. */
  function stale(): void {
    for (const project of projects.values()) {
      project.buffer = [];
      project.working = false;
      project.retrying = false;
    }
    const state = store.getState();
    if (state.mode === "connecting") return;
    state.setStream({ connection: "stale" });
    for (const found of state.projects.values()) {
      if (found.state && found.connection !== "failed") {
        state.setProjectConnection(found.projectId, "stale");
      }
    }
  }

  // --- An engine without the city view ---

  /** Runs the single-project sync, mirrored into the city store, until `signal` aborts. */
  async function mirror(id: string, signal: AbortSignal): Promise<void> {
    const project = track(id);
    store.getState().addProject(id, id, false);
    const data = createDataStore({ now: store.now });
    let computedAt: string | null = null;
    /** Events above this head are new; those up to it are read to catch up. */
    let head = 0;

    const behind = () => Number.isFinite(head) && data.getState().cursor < head;
    const reflect = ({ connection, error }: DataState) => {
      if (signal.aborted) return;
      if (error === "unauthorized") return revoke();
      store.getState().setStream({ connection, error });
      let shown: ProjectView["connection"] = connection === "connecting" ? "loading" : connection;
      if (connection === "live" && behind()) shown = "stale";
      store.getState().setProjectConnection(id, shown, error ?? undefined);
    };
    const { applySnapshotState } = data.getState();
    data.setState({
      applySnapshotState: (state) => {
        applySnapshotState(state);
        if (signal.aborted) return;
        supersede(project);
        load(project, state, computedAt);
        fetchTail(project, signal);
      },
    });
    data.onEvent((event) => {
      if (signal.aborted) return;
      apply(project, event, event.ingestSequence > head);
      if (event.ingestSequence === head) reflect(data.getState());
    });
    const unsubscribe = data.subscribe((next, prev) => {
      if (next.connection !== prev.connection) reflect(next);
    });

    const watched: typeof fetch = async (input, init) => {
      const url = String(input);
      if (url.includes("/events?after=")) {
        const response = await doFetch(input, init);
        if (!response.ok) return response;
        // The project's name, and where catching up ends: read once the stream is open, so nothing
        // recorded before that counts as new.
        const body = await read("/v1/projects", init?.signal ?? signal).catch(
          async (error: unknown) => {
            await response.body?.cancel().catch(() => {});
            if (error instanceof Unauthorized) revoke();
            throw error;
          },
        );
        const found = listedProject(body, id);
        if (found && !signal.aborted) store.getState().addProject(id, found.name, found.builtin);
        head = found?.head ?? Number.POSITIVE_INFINITY;
        return response;
      }
      const response = await doFetch(input, { ...init, signal: limited(init?.signal ?? signal) });
      if (!response.ok) return response;
      const text = await response.text();
      computedAt = computedAtOf(text);
      return new Response(text, { status: response.status });
    };
    const sync = startSync({ store: data, projectId: id, secret, fetch: watched, sleep });
    await aborted(signal);
    await sync.stop();
    unsubscribe();
    supersede(project);
    await idle();
  }

  async function followOne(): Promise<void> {
    single = true;
    if (options.surface === "watch") {
      // Such an engine takes any stream for a window that can answer, and would hold permission
      // prompts for one that cannot.
      for (const id of [...projects.keys()]) remove(id);
      const refusal = { connection: "failed", error: "bad_response" } as const;
      store.getState().setStream({ mode: "single", ...refusal });
      return;
    }
    while (!root.signal.aborted) {
      // Before a project is dropped or listed, so a live city is never an empty one.
      store.getState().setStream({ mode: "single", connection: "connecting", error: null });
      for (const id of [...projects.keys()]) remove(id);
      wake = new AbortController();
      const id = audience.selected ?? fallbackProjectId;
      await mirror(id, AbortSignal.any([root.signal, wake.signal]));
    }
  }

  async function run(): Promise<void> {
    while (!root.signal.aborted) {
      wake = new AbortController();
      const closed = new AbortController();
      let old = false;
      try {
        old = await follow(AbortSignal.any([root.signal, wake.signal, closed.signal]));
      } catch (error) {
        if (error instanceof Unauthorized && !root.signal.aborted) revoke();
      }
      closed.abort();
      await idle();
      if (root.signal.aborted) return;
      if (old) return followOne();
      stale();
      if (wake.signal.aborted) continue;
      try {
        await sleep(backoffMs(attempt), AbortSignal.any([root.signal, wake.signal]));
      } catch {
        // Stopped, or woken to reconnect at once.
      }
      if (!wake.signal.aborted) attempt += 1;
    }
  }

  const done = run().then(idle);

  return {
    stop: async () => {
      root.abort();
      await done;
    },
    setAudience(wanted) {
      const next = asked(wanted);
      const before = audience;
      if (next.selected === before.selected && next.observer === before.observer) return;
      audience = next;
      if (next.selected !== before.selected) refused = undefined;
      // Without the city view only the project shown can change.
      const shown = (a: CityAudience) => a.selected ?? fallbackProjectId;
      if (!single || shown(next) !== shown(before)) wake.abort();
    },
  };
}

function isAttentionSnapshot(data: unknown): boolean {
  const frame = data as { projects?: unknown; computedAt?: unknown } | null | undefined;
  if (!Array.isArray(frame?.projects)) return false;
  const rows = frame.projects as ({ [field: string]: unknown } | null)[];
  return (
    timestampSchema.safeParse(frame.computedAt).success &&
    rows.every(
      (row) =>
        typeof row?.projectId === "string" &&
        typeof row.name === "string" &&
        Array.isArray(row.attention) &&
        row.attention.every((record) => attentionSchema.safeParse(record).success),
    )
  );
}

/** `signal`, or the end of the time one read may take. */
const limited = (signal: AbortSignal): AbortSignal =>
  AbortSignal.any([signal, AbortSignal.timeout(READ_LIMIT_MS)]);

/** One row of an older engine's `GET /v1/projects`, whatever else it says. */
function listedProject(body: unknown, id: string) {
  const rows = (body as { projects?: unknown } | undefined)?.projects;
  if (!Array.isArray(rows)) return undefined;
  const row = (rows as Record<string, unknown>[]).find((p) => p?.id === id);
  if (typeof row?.name !== "string" || typeof row.head !== "number") return undefined;
  return { name: row.name, builtin: row.builtin === true, head: row.head };
}

/** The engine's clock in a snapshot body; the sync that reads it rejects what is not one. */
function computedAtOf(body: string): string | null {
  try {
    const { computedAt } = JSON.parse(body) as { computedAt?: unknown };
    return typeof computedAt === "string" ? computedAt : null;
  } catch {
    return null;
  }
}

/** Runs at most `max` tasks at once, in the order asked. */
function limiter(max: number) {
  let running = 0;
  const waiting: (() => void)[] = [];
  return async <T>(signal: AbortSignal, task: () => Promise<T>): Promise<T> => {
    signal.throwIfAborted();
    if (running < max) running += 1;
    else {
      await new Promise<void>((resolve, reject) => {
        const go = () => {
          signal.removeEventListener("abort", leave);
          resolve();
        };
        const leave = () => {
          waiting.splice(waiting.indexOf(go), 1);
          reject(signal.reason);
        };
        waiting.push(go);
        signal.addEventListener("abort", leave, { once: true });
      });
    }
    try {
      return await task();
    } finally {
      // The slot passes straight to the next in line.
      const next = waiting.shift();
      if (next) next();
      else running -= 1;
    }
  };
}

function aborted(signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    signal.addEventListener("abort", () => resolve(), { once: true });
  });
}

function abortableSleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason);
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}
