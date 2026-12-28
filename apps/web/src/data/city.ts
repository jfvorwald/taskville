import { createStore, type StoreApi } from "zustand/vanilla";
import type {
  CitySnapshot,
  ProjectView,
  RecentEvents,
  ScopedAgent,
  ScopedRequest,
} from "./cityTypes.ts";
import {
  type Attention,
  attention,
  compareTimestamps,
  isOpenRequest,
  type ProjectState,
  presenceIndex,
  reduce,
  type StoredEnvelope,
} from "./domain.ts";
import type { Connection, SyncError } from "./store.ts";

// The client store for every project at once: each project's reduced state, position and recent
// events, plus the agents and open requests across them. A field or entry changes identity only
// when its content may have changed, and one project's event leaves the others' alone.

/** How many events of a project are kept for the recent line. */
export const RECENT_LIMIT = 200;

export interface CityState extends CitySnapshot {
  /** Every agent of every project; read with `selectScopedAgents`. */
  readonly agents: readonly ScopedAgent[];
  /** Every open request, oldest first; read with `selectScopedRequests`. */
  readonly requests: readonly ScopedRequest[];

  /** Recomputes attention against the clock; call on a timer so silence shows up unprompted. */
  refreshAttention(): void;
  clear(): void;

  // Written by the sync (citySync.ts); not for UI code.
  setStream(
    change: Partial<Pick<CitySnapshot, "mode" | "connection" | "error" | "contactAt">>,
  ): void;
  /** Lists a project, or renames one already listed. `born` counts only for one not yet listed. */
  addProject(projectId: string, name: string, builtin: boolean, born?: boolean): void;
  removeProject(projectId: string): void;
  loadProject(
    projectId: string,
    loaded: {
      state: ProjectState;
      observedAt: string | null;
      recent: RecentEvents;
      /** The state is of another log than the one held before. */
      anotherLog?: boolean;
    },
  ): void;
  setCatchingUp(projectId: string, stream: number | undefined): void;
  setRecent(projectId: string, recent: RecentEvents): void;
  setProjectConnection(
    projectId: string,
    connection: ProjectView["connection"],
    error?: SyncError,
    /** When the engine was last heard, where it has gone silent. */
    heardAt?: number,
  ): void;
  /** Reduces the project's next event. Throws if the project has no state. */
  applyEvent(projectId: string, event: StoredEnvelope, info: { live: boolean }): void;
}

export type CityEventListener = (
  projectId: string,
  event: StoredEnvelope,
  info: { live: boolean },
) => void;

export type CityStore = StoreApi<CityState> & {
  /**
   * Calls `listener` once per applied event, after it is in the store. `live` is false for events
   * read to catch up, so alerts and motion never replay old ones. Returns an unsubscribe.
   */
  onEvent(listener: CityEventListener): () => void;
  readonly now: () => number;
};

export const selectScopedAgents = (state: CityState): readonly ScopedAgent[] => state.agents;
export const selectScopedRequests = (state: CityState): readonly ScopedRequest[] => state.requests;

const scopedKey = (projectId: string, id: string): string => JSON.stringify([projectId, id]);

/** Whether a project's events up to now are still to be read. */
export const isUnread = ({ status }: RecentEvents): boolean =>
  status === "loading" || status === "unavailable";

/** The recent events after `event` was added at the end. */
function withEvent(recent: RecentEvents, event: StoredEnvelope): RecentEvents {
  if (isUnread(recent)) return recent;
  const events = [...recent.events, event];
  return events.length <= RECENT_LIMIT
    ? { status: recent.status, events }
    : { status: "clipped", events: events.slice(-RECENT_LIMIT) };
}

/** A source may name anything `constructor`. */
const own = <T>(record: Readonly<Record<string, T>>, id: string | undefined): T | undefined =>
  id !== undefined && Object.hasOwn(record, id) ? record[id] : undefined;

const NONE: readonly never[] = [];

const EMPTY = {
  mode: "connecting" as CitySnapshot["mode"],
  connection: "connecting" as Connection,
  error: null,
  contactAt: undefined as number | undefined,
  projects: new Map<string, ProjectView>() as ReadonlyMap<string, ProjectView>,
  partial: false,
  agents: NONE as readonly ScopedAgent[],
  requests: NONE as readonly ScopedRequest[],
};

const same = <T>(a: readonly T[], b: readonly T[]): boolean =>
  a.length === b.length && a.every((item, i) => item === b[i]);

export function createCityStore(options: { now?: () => number } = {}): CityStore {
  const now = options.now ?? Date.now;
  const listeners = new Set<CityEventListener>();
  // Keyed by the objects themselves, so what is replaced is forgotten with them.
  const byState = new WeakMap<ProjectState, { agents: ScopedAgent[]; requests: ScopedRequest[] }>();
  const byAgent = new WeakMap<object, ScopedAgent>();
  const byRequest = new WeakMap<object, ScopedRequest>();

  function scoped(state: ProjectState) {
    const held = byState.get(state);
    if (held !== undefined) return held;
    const { projectId } = state;
    const open = Object.values(state.requests).filter(isOpenRequest);
    const calls = Object.values(state.toolCalls).sort((a, b) => a.startSeq - b.startSeq);
    const { isClosed } = presenceIndex(state);
    const agents = Object.values(state.agents).map((agent): ScopedAgent => {
      const activity = own(state.activity, agent.id);
      const session = own(state.sessions, activity?.sessionId);
      const tools = calls.filter((call) => call.agentId === agent.id);
      const requests = open.filter((request) => request.agentId === agent.id);
      const closed = isClosed(agent.id);
      const before = byAgent.get(agent);
      if (
        before !== undefined &&
        before.projectId === projectId &&
        before.activity === activity &&
        before.session === session &&
        (before.closed ?? false) === closed &&
        same(before.tools, tools) &&
        same(before.requests, requests)
      ) {
        return before;
      }
      const next: ScopedAgent = {
        key: scopedKey(projectId, agent.id),
        projectId,
        agentId: agent.id,
        agent,
        ...(session === undefined ? {} : { session }),
        ...(activity === undefined ? {} : { activity }),
        tools,
        requests,
        ...(closed ? { closed } : {}),
      };
      byAgent.set(agent, next);
      return next;
    });
    const requests = open.map((request) => {
      const before = byRequest.get(request);
      if (before !== undefined && before.projectId === projectId) return before;
      const next: ScopedRequest = {
        key: scopedKey(projectId, request.id),
        projectId,
        requestId: request.id,
        request,
      };
      byRequest.set(request, next);
      return next;
    });
    const result = { agents, requests };
    byState.set(state, result);
    return result;
  }

  /** The fields that follow from the projects. */
  function derived(prev: CityState, projects: ReadonlyMap<string, ProjectView>) {
    const views = [...projects.values()];
    const parts = views.flatMap((v) => (v.state === null ? [] : [scoped(v.state)]));
    const agents = parts.flatMap((p) => p.agents);
    const requests = parts
      .flatMap((p) => p.requests)
      .sort(
        (a, b) =>
          compareTimestamps(a.request.openedAt, b.request.openedAt) || (a.key < b.key ? -1 : 1),
      );
    return {
      projects,
      partial: views.some((v) => v.connection !== "live"),
      agents: same(prev.agents, agents) ? prev.agents : agents,
      requests: same(prev.requests, requests) ? prev.requests : requests,
    };
  }

  /** The attention of a view; the held array when it says the same. */
  function attentionOf(view: ProjectView): readonly Attention[] {
    if (view.state === null) return view.attention;
    // While disconnected, no news says nothing about the agents, so nobody has gone quiet.
    const offline = view.connection === "stale" || view.connection === "failed";
    const next = attention(
      view.state,
      now(),
      offline ? { silentThresholdMs: Number.POSITIVE_INFINITY } : {},
    );
    return JSON.stringify(next) === JSON.stringify(view.attention) ? view.attention : next;
  }

  const store = createStore<CityState>()((set, get) => {
    /** Replaces one project's view; `change` returning the view itself changes nothing. */
    const change = (projectId: string, to: (view: ProjectView) => ProjectView) =>
      set((s) => {
        const view = s.projects.get(projectId);
        if (view === undefined) return s;
        const next = to(view);
        if (next === view) return s;
        return derived(s, new Map(s.projects).set(projectId, next));
      });

    return {
      ...EMPTY,

      refreshAttention: () =>
        set((s) => {
          const projects = new Map(s.projects);
          let changed = false;
          for (const view of projects.values()) {
            const records = attentionOf(view);
            if (records === view.attention) continue;
            projects.set(view.projectId, { ...view, attention: records });
            changed = true;
          }
          return changed ? { projects } : s;
        }),

      clear: () => set(EMPTY),

      setStream: (next) => set(next),

      addProject: (projectId, name, builtin, born) =>
        set((s) => {
          const view = s.projects.get(projectId);
          if (view?.name === name && view.builtin === builtin) return s;
          const next: ProjectView = view
            ? { ...view, name, builtin }
            : {
                projectId,
                name,
                builtin,
                connection: "loading",
                error: null,
                cursor: 0,
                observedAt: null,
                state: null,
                attention: NONE,
                recent: { status: "unavailable", events: NONE },
                ...(born ? { born } : {}),
              };
          return derived(s, new Map(s.projects).set(projectId, next));
        }),

      removeProject: (projectId) =>
        set((s) => {
          if (!s.projects.has(projectId)) return s;
          const projects = new Map(s.projects);
          projects.delete(projectId);
          return derived(s, projects);
        }),

      loadProject: (projectId, { state, observedAt, recent, anotherLog }) =>
        change(projectId, (view) => {
          const held = { ...view, state, cursor: state.head, observedAt, recent, error: null };
          // Another log is not the one that was new: nothing of it is known to be.
          const { born: _, ...rest } = held;
          const next: ProjectView = anotherLog ? { ...rest, log: (view.log ?? 0) + 1 } : held;
          // Not live, it is known until this snapshot: what it holds has waited that long.
          const known = next.connection === "live" ? {} : { knownAt: now() };
          return { ...next, ...known, attention: attentionOf(next) };
        }),

      setCatchingUp: (projectId, stream) =>
        change(projectId, (view) => {
          if (view.catchingUp === stream) return view;
          const { catchingUp: _, ...rest } = view;
          return stream === undefined ? rest : { ...rest, catchingUp: stream };
        }),

      setRecent: (projectId, recent) => change(projectId, (view) => ({ ...view, recent })),

      setProjectConnection: (projectId, connection, error, heardAt) =>
        change(projectId, (view) => {
          const { knownAt: held, ...rest } = view;
          // Leaving live it is known as of now, and already behind as of when it was, but never
          // later than a silent engine was last heard.
          const left = view.connection === "live" ? now() : held;
          const knownAt =
            connection === "live"
              ? undefined
              : heardAt === undefined
                ? left
                : Math.min(left ?? heardAt, heardAt);
          const unchanged = view.connection === connection && view.error === (error ?? null);
          if (unchanged && held === knownAt) return view;
          const next = {
            ...rest,
            connection,
            error: error ?? null,
            ...(knownAt === undefined ? {} : { knownAt }),
          };
          // Going offline hides silence at once; the next event or refresh looks for it again.
          return connection === "live" || connection === "loading"
            ? next
            : { ...next, attention: attentionOf(next) };
        }),

      applyEvent: (projectId, event, info) => {
        if (!get().projects.has(projectId)) return;
        change(projectId, (view) => {
          if (view.state === null) throw new Error("applyEvent before a snapshot");
          const state = reduce(view.state, event);
          const next = {
            ...view,
            state,
            cursor: state.head,
            observedAt: event.receivedAt,
            recent: withEvent(view.recent, event),
          };
          const before = view.state;
          // Attention also reads sessions, activity and tool calls, to say who left or works.
          const unmoved =
            before.agents === state.agents &&
            before.requests === state.requests &&
            before.sessions === state.sessions &&
            before.toolCalls === state.toolCalls &&
            before.activity === state.activity;
          return unmoved ? next : { ...next, attention: attentionOf(next) };
        });
        // A copy, so a listener that unsubscribes mid-dispatch cannot skip another.
        for (const listener of [...listeners]) {
          try {
            listener(projectId, event, info);
          } catch {
            // A broken listener must not undo the event or starve the others.
          }
        }
      },
    };
  });

  return Object.assign(store, {
    now,
    onEvent(listener: CityEventListener) {
      const entry: CityEventListener = (...args) => listener(...args);
      listeners.add(entry);
      return () => {
        listeners.delete(entry);
      };
    },
  });
}
