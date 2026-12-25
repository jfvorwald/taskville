import type { CityFrame, CityProject, StoredEnvelope } from "@taskville/protocol";
import type { SSEStreamingApi } from "hono/streaming";
import { writeWithin } from "../feed/subscriber.ts";
import { eventFor } from "../http/local-context.ts";
import type { ProjectRecord, Storage } from "../storage/index.ts";
import type { CityListener, StreamHub } from "./hub.ts";

/** Most missed events of one project that are read back; past this the project skips ahead. */
export const CITY_GAP_LIMIT = 256;

export interface CitySubscriberOptions {
  storage: Storage;
  /** Whether the reader is a paired session, which alone gets `title` and `promptLine`. */
  localContext: boolean;
  /** Engine clock for the registry's `computedAt`. */
  now: () => Date;
  queueLimit: number;
  heartbeatMs: number;
  /** A write the client has not taken after this long ends the stream. */
  drainTimeoutMs: number;
}

/** A frame to write, or a place in line where one project's missed events are read from storage. */
type Queued = { frame: CityFrame } | { recover: string };

const toCity = ({ id, name, builtin, head }: ProjectRecord): CityProject => ({
  id,
  name,
  builtin,
  head,
});

/**
 * One `view=city` connection (contracts/http-api.md): a registry of every project and its head,
 * then every project's events above that head, each once and in order within its project.
 *
 * - The registry is read in the tick that subscribes to the hub, and ingest publishes only after
 *   COMMIT, so every commit is either inside an announced head or offered here.
 * - `#cursors` holds, per announced project, the highest sequence announced, queued, or read. An
 *   event at or below it is a duplicate; one past the next means a broadcast was missed, and a
 *   recovery takes a place in the queue. Until it runs, that project's events are left in storage.
 * - Every heartbeat first compares the cursors with storage, which finds a project or a commit that
 *   no broadcast reported.
 * - One queue of at most `queueLimit` entries serves all projects. A client that stops reading
 *   fills it and is cut off with `resnapshot` / `slow_consumer`.
 */
export class CitySubscriber implements CityListener {
  readonly #stream: SSEStreamingApi;
  readonly #options: CitySubscriberOptions;
  readonly #registry: CityFrame;
  readonly #cursors = new Map<string, number>();
  readonly #behind = new Set<string>();
  #queue: Queued[] = [];
  #beatDue = false;
  #closed = false;
  #wake: (() => void) | undefined;
  #detach: (() => void) | undefined;
  #timer: NodeJS.Timeout | undefined;
  /** The latest frame's write, which may still be on its way to the stream. */
  #writing: Promise<unknown> = Promise.resolve();
  #finalWrite: Promise<unknown> | undefined;

  constructor(stream: SSEStreamingApi, options: CitySubscriberOptions) {
    this.#stream = stream;
    this.#options = options;
    // Ordered by ID, and every head from the same commit, because it is one statement.
    const projects = options.storage.projects().map(toCity);
    for (const project of projects) this.#cursors.set(project.id, project.head);
    this.#registry = {
      event: "registry",
      data: { projects, computedAt: options.now().toISOString() },
    };
  }

  /** Called once when the subscriber closes for any reason (removes it from the hub). */
  onClose(detach: () => void): void {
    this.#detach = detach;
  }

  offer(event: StoredEnvelope): void {
    if (this.#closed) return;
    const { projectId, ingestSequence } = event;
    const cursor = this.#cursors.get(projectId);
    if (cursor === undefined) {
      this.projectAdded(projectId);
      return;
    }
    if (this.#behind.has(projectId) || ingestSequence <= cursor) return;
    if (ingestSequence > cursor + 1) this.#queueRecovery(projectId);
    else if (this.#push({ frame: { event: "event", data: event } })) {
      this.#cursors.set(projectId, ingestSequence);
    }
  }

  projectAdded(projectId: string): void {
    if (this.#closed || this.#cursors.has(projectId)) return;
    let project: ProjectRecord | undefined;
    try {
      project = this.#options.storage.project(projectId);
    } catch {
      return; // The next heartbeat finds it.
    }
    if (project !== undefined) this.#announce(project);
  }

  end(): void {
    if (this.#closed) return;
    this.#close();
    // Shutdown: drop whatever the client has not read, so its connection ends now.
    this.#stream.abort();
  }

  /** Client disconnected. */
  abort(): void {
    if (!this.#closed) this.#close();
  }

  /** Resolves once a final `resnapshot` frame was taken by the client, or the stream was aborted. */
  drained(): Promise<unknown> {
    return this.#finalWrite ?? Promise.resolve();
  }

  /** Writes frames until the stream closes. */
  async run(): Promise<void> {
    if (this.#closed) return;
    this.#timer = setInterval(() => {
      this.#beatDue = true;
      this.#wake?.();
    }, this.#options.heartbeatMs);
    await this.#write(this.#registry);
    while (!this.#closed) {
      if (this.#beatDue && this.#beat()) this.#beatDue = false;
      const next = this.#queue.shift();
      if (next === undefined) {
        await new Promise<void>((resolve) => {
          this.#wake = resolve;
        });
        this.#wake = undefined;
      } else if ("frame" in next) {
        await this.#write(next.frame);
      } else {
        await this.#recover(next.recover);
      }
    }
  }

  #push(entry: Queued): boolean {
    if (this.#closed) return false;
    if (this.#queue.length >= this.#options.queueLimit) {
      this.#cutOff();
      return false;
    }
    this.#queue.push(entry);
    this.#wake?.();
    return true;
  }

  /** The `project` frame goes ahead of the project's events, which continue above its head. */
  #announce(project: ProjectRecord): void {
    if (this.#push({ frame: { event: "project", data: toCity(project) } })) {
      this.#cursors.set(project.id, project.head);
    }
  }

  #queueRecovery(projectId: string): void {
    if (this.#push({ recover: projectId })) this.#behind.add(projectId);
  }

  /**
   * Queues what storage holds beyond the cursors, then the heartbeat with its heads. It only fills
   * free places, so it never cuts a client off. Returns false when they ran out first: the beat is
   * still due, and goes on once a frame has been written.
   */
  #beat(): boolean {
    const full = () => this.#queue.length >= this.#options.queueLimit;
    if (full()) return false;
    let projects: ProjectRecord[];
    try {
      projects = this.#options.storage.projects();
    } catch {
      return true; // The next interval tries again.
    }
    for (const project of projects) {
      if (full()) return false;
      const cursor = this.#cursors.get(project.id);
      if (cursor === undefined) this.#announce(project);
      else if (project.head > cursor && !this.#behind.has(project.id)) {
        this.#queueRecovery(project.id);
      }
    }
    if (full()) return false;
    const heads = Object.fromEntries(projects.map((project) => [project.id, project.head]));
    this.#push({ frame: { event: "heartbeat", data: { heads } } });
    return true;
  }

  /**
   * Reads one project's missed events, at most one page, or skips to its head when there are more.
   * The reads and the cursor move happen in one tick, so later events queue behind this page.
   */
  async #recover(projectId: string): Promise<void> {
    this.#behind.delete(projectId);
    const cursor = this.#cursors.get(projectId) ?? 0;
    const missed: CityFrame[] = [];
    try {
      const head = this.#options.storage.head(projectId) ?? cursor;
      if (head - cursor > CITY_GAP_LIMIT) {
        this.#cursors.set(projectId, head);
        missed.push({ event: "resnapshot", data: { reason: "gap", projectId, head } });
      } else {
        for (const event of this.#options.storage.events(projectId, cursor)) {
          missed.push({ event: "event", data: event });
          this.#cursors.set(projectId, event.ingestSequence);
          if (missed.length === CITY_GAP_LIMIT) break;
        }
      }
    } catch {
      this.end(); // The client reconnects and reads what it missed.
      return;
    }
    for (const frame of missed) {
      if (this.#closed) return;
      await this.#write(frame);
    }
  }

  async #write(frame: CityFrame): Promise<void> {
    // Every event leaves here, whether it was offered live or read back from storage.
    const data =
      frame.event === "event" ? eventFor(frame.data, this.#options.localContext) : frame.data;
    const write = writeWithin(
      this.#stream,
      { event: frame.event, data: JSON.stringify(data) },
      this.#options.drainTimeoutMs,
    );
    this.#writing = write;
    if (!(await write)) this.abort();
  }

  #close(): void {
    this.#closed = true;
    this.#queue = [];
    clearInterval(this.#timer);
    this.#detach?.();
    this.#detach = undefined;
    this.#wake?.();
  }

  #cutOff(): void {
    this.#close();
    // After the frame in flight, which may be the registry a client needs first. As in
    // `StreamSubscriber` the route lets streamSSE close after `drained()`, so a disconnect while
    // it waits still aborts the writes.
    this.#finalWrite = this.#writing.then(() =>
      this.#stream.write(
        `event: resnapshot\ndata: ${JSON.stringify({ reason: "slow_consumer" })}\n\n`,
      ),
    );
    const timer = setTimeout(() => this.#stream.abort(), this.#options.drainTimeoutMs);
    timer.unref();
    void this.#finalWrite.finally(() => clearTimeout(timer));
  }
}

export interface CityStreamOptions extends CitySubscriberOptions {
  hub: StreamHub;
  /** Whether a paired window that can answer opened the stream. */
  viewer: boolean;
  /** The project the window has selected, which is where it can hold a Codex request. */
  selected: string | undefined;
}

/** Runs one city connection until it closes. */
export async function serveCityStream(
  stream: SSEStreamingApi,
  options: CityStreamOptions,
): Promise<void> {
  const { hub, selected } = options;
  const subscriber = new CitySubscriber(stream, options);
  const leave = options.viewer ? hub.addViewer({ view: "city", selected }) : undefined;
  const unsubscribe = hub.subscribeAll(subscriber);
  subscriber.onClose(() => {
    unsubscribe();
    leave?.();
  });
  stream.onAbort(() => subscriber.abort());
  try {
    await subscriber.run();
    await subscriber.drained();
  } finally {
    subscriber.abort();
  }
}
