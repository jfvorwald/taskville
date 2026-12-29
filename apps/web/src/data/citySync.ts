import { SESSION_HEADER } from "../pairing/pair.ts";
import { isUnread, RECENT_LIMIT } from "./city.ts";
import type { CityAudience, CitySync, CitySyncOptions, RecentEvents } from "./cityTypes.ts";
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
import type { SyncError } from "./store.ts";
import { backoffMs } from "./sync.ts";

// Keeps a CityStore in step with the engine over one stream of every project
// (`/v1/attention/events?view=city`, contracts/http-api.md). Each project has its own position:
// snapshot at cursor N, then the stream's events above N, each once. The events up to N, for the
// recent line, are read from its timeline once the project is live. The registry that opens a
// stream says which projects fell behind while disconnected. An engine without the view is
// refused.

/** Snapshot, timeline and project reads in progress at once, across all projects. */
const READS_AT_ONCE = 3;
/** Of those, recent events: a timeline that does not answer leaves room for the projects. */
const TAILS_AT_ONCE = 2;
/** A read not answered in full by then is given up and asked again. */
const READ_LIMIT_MS = 30_000;
/** A stream that gives no frame for this long is given up: three of the engine's heartbeats. */
const STALL_MS = 45_000;
/** A timer this far past its time: the computer slept, or the tab was held back. */
const LATE_MS = 2_000;
/** What such a timer gives the stream instead: more than one heartbeat. */
const WAKE_MS = 20_000;
/** How long a reconnect the page asked for may take before it counts as contact lost. */
const RECONNECT_GRACE_MS = 1000;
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
  /** The log was found to be another one than what is held was read from. */
  replaced: boolean;
  /** The latest city stream that found it behind; 0 where none did since it was last caught up. */
  foundBy: number;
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
  const { store, secret } = options;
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
  /** The signal of the open city stream; its reads end with it. */
  let stream = AbortSignal.abort();
  /** Reconnects since the stream last held: until a live event or a heartbeat. */
  let attempt = 0;
  /** Whether the latest city stream has listed the projects. */
  let registered = false;
  /** How many city streams have listed the projects. */
  let lists = 0;
  /** When the engine was last heard, on whichever stream. Written to the store only once lost. */
  let heardAt: number | undefined;
  /** Running while a reconnect the page asked for is not yet counted as contact lost. */
  let grace: ReturnType<typeof setTimeout> | undefined;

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
      replaced: false,
      foundBy: 0,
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
    excuse(undefined);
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
    const anotherLog = project.replaced || state.head < cursorOf(project.id);
    project.replaced = false;
    project.since = [];
    project.loads += 1;
    const status = keepsTail ? "loading" : "unavailable";
    const recent = keepsTail && state.head === 0 ? asRecent([]) : ({ status, events: [] } as const);
    store.getState().loadProject(project.id, { state, observedAt, recent, anotherLog });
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
    project.foundBy = 0;
    store.getState().setCatchingUp(project.id, undefined);
    store.getState().setProjectConnection(project.id, "live");
    fetchTail(project, stream);
  }

  /** Says the project is not up to date. */
  function behind(project: Tracked): void {
    const connection = view(project.id)?.state ? "stale" : "loading";
    store.getState().setProjectConnection(project.id, connection);
  }

  /** Reads until the project has everything known to exist. */
  async function catchUp(project: Tracked, signal: AbortSignal): Promise<void> {
    store.getState().setCatchingUp(project.id, project.foundBy);
    // Fetching what came while the page reconnected is not yet being behind. A gap is.
    const excused = grace !== undefined && !project.full && view(project.id)?.connection === "live";
    if (!excused) behind(project);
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
        behind(project);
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

  function list({ id, name, builtin, head }: CityProject, born: boolean): Tracked {
    store.getState().addProject(id, name, builtin, born);
    const project = projects.get(id);
    if (project) return project;
    const added = track(id);
    added.target = head;
    return added;
  }

  function registry(listed: readonly CityProject[]): void {
    const heads = new Map(listed.map((p) => [p.id, p.head]));
    // Whether this list follows from the last one: every project is there still, none shorter.
    // Only then is one it did not have known to be new, not one of other logs than were read.
    const follows =
      lists > 0 && [...projects.values()].every((p) => (heads.get(p.id) ?? -1) >= p.target);
    lists += 1;
    for (const id of [...projects.keys()]) if (!heads.has(id)) remove(id);
    const found = listed.map((entry) => {
      const project = list(entry, follows);
      // A head below what was known is another log: nothing held carries over.
      if (entry.head < project.target) {
        project.full = true;
        project.replaced = true;
      }
      const behind = project.full || entry.head > cursorOf(entry.id);
      if (behind || view(entry.id)?.catchingUp !== undefined) {
        project.foundBy = lists;
        store.getState().setCatchingUp(entry.id, lists);
      }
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
        // Sent only for a project made since the registry.
        const project = list(frame.data, true);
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
  async function follow(signal: AbortSignal, heard: () => void): Promise<boolean> {
    registered = false;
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
    for await (const raw of readSseFrames(response.body, signal)) {
      if (signal.aborted) break;
      heard();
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
      heardAt = store.now();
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

  /** Lets go of what was under way on a stream that has ended. */
  function reset(): void {
    for (const project of projects.values()) {
      project.buffer = [];
      project.working = false;
      project.retrying = false;
    }
  }

  /** Keeps the last view and says it is no longer current. */
  function stale(): void {
    const state = store.getState();
    if (state.mode === "connecting") return;
    state.setStream({ connection: "stale", contactAt: heardAt });
    for (const found of state.projects.values()) {
      if (found.state && found.connection !== "failed") {
        state.setProjectConnection(found.projectId, "stale", undefined, heardAt);
      }
    }
  }

  /** The time a reconnect the page asked for was given is up. */
  function expire(): void {
    grace = undefined;
    if (!registered) {
      stale();
      return;
    }
    // In touch again, but what is still being fetched has had its time.
    for (const project of projects.values()) if (project.working) behind(project);
  }

  function excuse(ms: number | undefined): void {
    // Counted from the last contact: asking again before any stream has listed adds no time.
    if (ms === undefined || registered) {
      clearTimeout(grace);
      grace = undefined;
    }
    if (ms !== undefined) grace ??= setTimeout(expire, ms);
  }

  /**
   * An engine without the city view is not followed one project at a time: it takes any stream
   * for a window that can answer, and would hold permission prompts for one that does not say so.
   */
  function refuse(): void {
    for (const id of [...projects.keys()]) remove(id);
    store.getState().setStream({ mode: "single", connection: "failed", error: "bad_response" });
  }

  async function run(): Promise<void> {
    while (!root.signal.aborted) {
      wake = new AbortController();
      const closed = new AbortController();
      let old = false;
      // From before the request: an engine may take a connection and send nothing.
      const silence = watchdog(() => closed.abort());
      try {
        const signal = AbortSignal.any([root.signal, wake.signal, closed.signal]);
        old = await follow(signal, silence.heard);
      } catch (error) {
        if (error instanceof Unauthorized && !root.signal.aborted) revoke();
      }
      silence.stop();
      closed.abort();
      // A stream the page closed itself, to ask again, is not contact lost, or not yet.
      const asked = wake.signal.aborted && !old && !root.signal.aborted;
      excuse(asked ? RECONNECT_GRACE_MS : undefined);
      await idle();
      if (root.signal.aborted) return;
      if (old) return refuse();
      reset();
      if (asked) continue;
      stale();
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
      excuse(undefined);
      await done;
    },
    setAudience(wanted) {
      const next = asked(wanted);
      const before = audience;
      if (next.selected === before.selected && next.observer === before.observer) return;
      audience = next;
      if (next.selected !== before.selected) refused = undefined;
      wake.abort();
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

/** Calls `stalled` once `heard` has not been called for `STALL_MS`. */
function watchdog(stalled: () => void) {
  let timer: ReturnType<typeof setTimeout>;
  // A late timer can run before the frames that wait are read, and an engine that slept too may
  // not have sent its next one. So it does not judge, once: a hidden tab may run every timer late.
  function arm(ms: number, mayBeLate: boolean): void {
    const due = Date.now() + ms;
    timer = setTimeout(() => {
      if (mayBeLate && Date.now() - due > LATE_MS) arm(WAKE_MS, false);
      else stalled();
    }, ms);
  }
  arm(STALL_MS, true);
  return {
    heard() {
      clearTimeout(timer);
      arm(STALL_MS, true);
    },
    stop: () => clearTimeout(timer),
  };
}

/** `signal`, or the end of the time one read may take. */
const limited = (signal: AbortSignal): AbortSignal =>
  AbortSignal.any([signal, AbortSignal.timeout(READ_LIMIT_MS)]);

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
