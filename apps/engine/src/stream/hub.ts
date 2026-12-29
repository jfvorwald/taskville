import type { StoredEnvelope } from "@taskville/protocol";
import type { CommittedBatch } from "../ingest/index.ts";

/** One open stream, as the hub sees it. */
export interface HubSubscriber {
  /** A committed event of the subscriber's project, in ingest order. Must not throw or block. */
  offer(event: StoredEnvelope): void;
  /** The engine is shutting down: end the stream now. */
  end(): void;
}

/** One open all-project stream, as the hub sees it. */
export interface CityListener extends HubSubscriber {
  /** A project's creation has committed. Must not throw or block. */
  projectAdded(projectId: string): void;
}

export type AgentRuntime = "claude-code" | "codex";

/**
 * A stream that a paired browser window holds open: the only kind of reader that can answer a
 * request. CLI readers, agent feeds and the plain attention feed register none.
 */
export type Viewer =
  | { view: "project"; projectId: string }
  | { view: "city"; selected: string | undefined };

/**
 * Decision #589 D1: a project stream views its project. A city stream views every project for
 * Claude Code, which keeps its terminal prompt, and for Codex, which hides it while a hook runs,
 * only the selected project, or with none selected the only one there is.
 */
function canHold(
  viewer: Viewer,
  projectId: string,
  runtime: AgentRuntime,
  soleProject: string | undefined,
): boolean {
  if (viewer.view === "project") return viewer.projectId === projectId;
  return runtime === "claude-code" || (viewer.selected ?? soleProject) === projectId;
}

/**
 * Fans committed batches out to open SSE streams. `publish` is the ingest
 * pipeline's `onCommit`, so it only ever sees committed events. The hub keeps
 * no history: a subscriber that misses something reads it back from storage.
 */
export class StreamHub {
  readonly #subscribers = new Map<string, Set<HubSubscriber>>();
  readonly #city = new Set<CityListener>();
  /** One entry per registration, so two windows with the same view count apart. */
  readonly #viewers = new Set<{ viewer: Viewer }>();
  /** Every open stream until its transport finishes, including ones already cut off and draining. */
  readonly #open = new Set<() => void>();

  /** Bound, so it can be passed as `onCommit` directly. */
  readonly publish = (batch: CommittedBatch): void => {
    for (const event of batch.events) {
      for (const subscriber of [...(this.#subscribers.get(event.projectId) ?? [])]) {
        subscriber.offer(event);
      }
      for (const listener of [...this.#city]) listener.offer(event);
    }
  };

  /** Tells the all-project streams of a committed project. Bound, to be passed as a callback. */
  readonly announceProject = (projectId: string): void => {
    for (const listener of [...this.#city]) listener.projectAdded(projectId);
  };

  subscribe(projectId: string, subscriber: HubSubscriber): () => void {
    let set = this.#subscribers.get(projectId);
    if (!set) {
      set = new Set();
      this.#subscribers.set(projectId, set);
    }
    set.add(subscriber);
    return () => {
      const current = this.#subscribers.get(projectId);
      current?.delete(subscriber);
      if (current?.size === 0) this.#subscribers.delete(projectId);
    };
  }

  subscribeAll(listener: CityListener): () => void {
    this.#city.add(listener);
    return () => {
      this.#city.delete(listener);
    };
  }

  /** Registers a paired window until the returned function is called. */
  addViewer(viewer: Viewer): () => void {
    const entry = { viewer };
    this.#viewers.add(entry);
    return () => {
      this.#viewers.delete(entry);
    };
  }

  /**
   * The windows connected now, to be asked about a project once it is known: whether a request can
   * be held is settled when its hook arrives, and a window that has left since does not count.
   * `soleProject` is the only one that city windows show, if there is only one.
   */
  captureViewers(
    runtime: AgentRuntime,
    soleProject: string | undefined,
  ): (projectId: string) => boolean {
    const present = [...this.#viewers];
    return (projectId) =>
      present.some(
        (entry) =>
          this.#viewers.has(entry) && canHold(entry.viewer, projectId, runtime, soleProject),
      );
  }

  /** Open subscriptions to one project's events, or every subscription. */
  subscriberCount(projectId?: string): number {
    if (projectId !== undefined) return this.#subscribers.get(projectId)?.size ?? 0;
    let total = this.#city.size;
    for (const set of this.#subscribers.values()) total += set.size;
    return total;
  }

  /**
   * Tracks an open stream so shutdown can abort it, even after it left the
   * fan-out (a cut-off stream still draining its last frame). Returns untrack.
   */
  track(abort: () => void): () => void {
    this.#open.add(abort);
    return () => {
      this.#open.delete(abort);
    };
  }

  openStreams(): number {
    return this.#open.size;
  }

  /** Ends every open stream (engine shutdown), so the HTTP server can close. */
  close(): void {
    for (const set of [...this.#subscribers.values()]) {
      for (const subscriber of [...set]) subscriber.end();
    }
    this.#subscribers.clear();
    for (const listener of [...this.#city]) listener.end();
    this.#city.clear();
    this.#viewers.clear();
    for (const abort of [...this.#open]) abort();
    this.#open.clear();
  }
}
