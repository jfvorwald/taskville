import { createStore, type StoreApi } from "zustand/vanilla";
import {
  type Agent,
  type Attention,
  type AttentionCounts,
  attention,
  attentionCounts,
  type ProjectState,
  reduce,
  type StoredEnvelope,
} from "./domain.ts";

/**
 * The client data store: the last known ProjectState for one project plus what the UI reads
 * from it. This is the interface other web tickets depend on; keep it small.
 *
 * Reads (stable references: a field changes identity only when its content may have changed):
 * - `agents`: every agent, in registration order (the reducer's map order).
 * - `counts`: header counts (`needsYou`, `trouble`, `waiting`).
 * - `attention`: the attention records behind the counts, most urgent first.
 * - `connection` / `error`: see {@link Connection}. A `stale` or `failed` view still shows the
 *   last known `state`; the UI marks it, never blanks it.
 * - `selectedAgentId`: navigation. Camera focus and the agent panel follow it.
 */
export type Connection =
  /** No data yet, or loading the first snapshot. */
  | "connecting"
  /** Snapshot applied and the event stream is open. */
  | "live"
  /** Disconnected; the last view is kept and being retried. */
  | "stale"
  /** Stopped for a reason retrying cannot fix; see `error`. */
  | "failed";

export type SyncError =
  /** The session secret is no longer valid: pair again. */
  | "unauthorized"
  | "unknown_project"
  /** The engine's reducer version differs from this build's: reload the page. */
  | "reducer_mismatch"
  /** The engine sent something this build cannot parse. */
  | "bad_response";

export interface DataState {
  projectId: string | null;
  /** Client reset identity, independent of whether a snapshot has loaded. */
  resetGeneration: number;
  /** The reduced state; null until the first snapshot. */
  state: ProjectState | null;
  /** Ingest sequence of the last applied event (the snapshot cursor at first); 0 before any. */
  cursor: number;
  connection: Connection;
  error: SyncError | null;
  /** Kept by the city's store of one project: while that is not live, until when it was last known
   * to be up to date (M11.45). */
  knownAt?: number | undefined;
  agents: readonly Agent[];
  attention: readonly Attention[];
  counts: AttentionCounts;
  selectedAgentId: string | null;

  select(agentId: string | null): void;
  /** Recomputes attention against the clock; call on a timer so silence shows up unprompted. */
  refreshAttention(): void;

  // Written by the sync loop (sync.ts); not for UI code.
  reset(projectId: string): void;
  applySnapshotState(state: ProjectState): void;
  applyEvent(event: StoredEnvelope): void;
  setConnection(connection: Connection): void;
  fail(error: SyncError): void;
}

export type DataStore = StoreApi<DataState> & {
  /**
   * Calls `listener` once per event applied from the stream, in order, after the event has been
   * reduced into state. Not called for snapshot loads or when applying fails. A throwing listener
   * affects neither state nor other listeners. Returns an idempotent unsubscribe.
   */
  onEvent(listener: (event: StoredEnvelope) => void): () => void;
  /** The clock the store derives attention from (the injected `now`, `Date.now` by default). */
  readonly now: () => number;
};

export interface DataStoreOptions {
  /** Milliseconds since the epoch; attention depends on it. Default `Date.now`. */
  now?: () => number;
}

const NO_COUNTS: AttentionCounts = { needsYou: 0, trouble: 0, waiting: 0 };
const NO_AGENTS: readonly Agent[] = [];
const NO_ATTENTION: readonly Attention[] = [];

function fresh(projectId: string | null) {
  return {
    projectId,
    state: null,
    cursor: 0,
    connection: "connecting" as Connection,
    error: null,
    knownAt: undefined,
    agents: NO_AGENTS,
    attention: NO_ATTENTION,
    counts: NO_COUNTS,
    selectedAgentId: null,
  };
}

export function createDataStore(options: DataStoreOptions = {}): DataStore {
  const now = options.now ?? Date.now;

  /** Derived fields for `next`, reusing the previous references when their inputs are unchanged. */
  function derive(
    prev: DataState,
    next: ProjectState,
    force = false,
    connection: Connection = prev.connection,
  ) {
    const before = prev.state;
    const agentsSame = before !== null && before.agents === next.agents;
    const agents = agentsSame ? prev.agents : Object.values(next.agents);
    // Attention also reads sessions, activity and tool calls, to say who left or works (M11.06).
    if (
      !force &&
      agentsSame &&
      before.requests === next.requests &&
      before.sessions === next.sessions &&
      before.toolCalls === next.toolCalls &&
      before.activity === next.activity
    ) {
      return { agents, attention: prev.attention, counts: prev.counts };
    }
    // While disconnected, no news says nothing about the agents, so nobody has gone quiet.
    const offline = connection === "stale" || connection === "failed";
    const options = offline ? { silentThresholdMs: Number.POSITIVE_INFINITY } : {};
    return {
      agents,
      attention: attention(next, now(), options),
      counts: attentionCounts(next, now(), options),
    };
  }

  const listeners = new Set<(event: StoredEnvelope) => void>();

  const store = createStore<DataState>()((set) => ({
    ...fresh(null),
    resetGeneration: 0,

    select: (selectedAgentId) => set({ selectedAgentId }),

    refreshAttention: () => set((s) => (s.state === null ? s : derive(s, s.state, true))),

    reset: (projectId) =>
      set((s) => ({ ...fresh(projectId), resetGeneration: s.resetGeneration + 1 })),

    applySnapshotState: (state) =>
      set((s) => ({ state, cursor: state.head, error: null, ...derive(s, state) })),

    applyEvent: (event) => {
      set((s) => {
        if (s.state === null) throw new Error("applyEvent before a snapshot");
        const state = reduce(s.state, event);
        return { state, cursor: state.head, ...derive(s, state) };
      });
      // Snapshot of the set, so a listener that unsubscribes mid-dispatch cannot skip another.
      for (const listener of [...listeners]) {
        try {
          listener(event);
        } catch {
          // A broken listener must not undo the applied event or starve the others.
        }
      }
    },

    // After a reconnect the next event or refresh looks for silence again.
    setConnection: (connection) =>
      set((s) => ({
        connection,
        ...(connection === "stale" && s.state !== null ? derive(s, s.state, true, connection) : {}),
      })),

    fail: (error) =>
      set((s) => ({
        connection: "failed",
        error,
        ...(s.state === null ? {} : derive(s, s.state, true, "failed")),
      })),
  }));

  return Object.assign(store, {
    now,
    onEvent(listener: (event: StoredEnvelope) => void) {
      const entry = (event: StoredEnvelope) => listener(event);
      listeners.add(entry);
      return () => {
        listeners.delete(entry);
      };
    },
  });
}

/** The app-wide store. Tests and tools build their own with `createDataStore`. */
export const dataStore: DataStore = createDataStore();
