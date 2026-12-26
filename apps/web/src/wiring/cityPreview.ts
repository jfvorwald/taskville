import { useEffect, useLayoutEffect, useState } from "react";
import {
  type FeedFocus,
  type FeedFocusRequest,
  feedFocus,
} from "../city/crew/envelopes/feedFocus.ts";
import { type HighlightInputs, highlightStore } from "../city/crew/highlight/highlightStore.ts";
import { parseSelectionId, selectionStore } from "../city/interaction/selection.ts";
import { type CityState, createCityStore } from "../data/city.ts";
import { startCitySync } from "../data/citySync.ts";
import type { ProjectView } from "../data/cityTypes.ts";
import {
  type Attention,
  compareTimestamps,
  initialState,
  type ProjectState,
  type StoredEnvelope,
} from "../data/domain.ts";
import { DEFAULT_PROJECT_ID, projectSelection, selectProject } from "../data/project.ts";
import { createDataStore, type DataStore, dataStore, type SyncError } from "../data/store.ts";
import type { CardTarget } from "../overlays/action-card/index.ts";
import { type AttentionFeed, EMPTY_ATTENTION_FEED } from "../overlays/header/attention.ts";
import { attentionStore } from "../overlays/header/attentionSync.ts";
import { useSession } from "../pairing/session.tsx";
import type { DescribedProject } from "./agentWords.ts";

// M11.22: the all-project city, for paired comparisons, in the test-hook build only. One city
// stream replaces the project stream and the attention feed, and what it reads is handed to the
// stores today's components already read. M11.19 promotes this and removes the switch.

/** How often attention is recomputed so "silent" trouble appears without an event. */
const ATTENTION_REFRESH_MS = 15_000;

/** Where something of the city came from. */
export interface Ref {
  readonly projectId: string;
  readonly id: string;
}

/**
 * The IDs of the city. Projects repeat each other's, so the first project seen with an ID keeps it
 * and another project's gets its project in front. An ID that starts as such a pair does is never
 * kept as it is, so neither can be taken for the other. Looked up, never taken apart.
 */
function createIds() {
  const owners = new Map<string, string>();
  const refs = new Map<string, Ref>();
  const known = (projectId: string, id: string): string =>
    !id.startsWith("[") && (owners.get(id) ?? projectId) === projectId
      ? id
      : JSON.stringify([projectId, id]);
  return {
    known,
    of(projectId: string, id: string): string {
      if (!owners.has(id)) owners.set(id, projectId);
      const sceneId = known(projectId, id);
      if (!refs.has(sceneId)) refs.set(sceneId, { projectId, id });
      return sceneId;
    },
    ref: (sceneId: string): Ref | undefined => refs.get(sceneId),
  };
}

type Of = (id: string) => string;

/** `record` with these fields; the record itself when none of them differs. */
function patch<T extends object>(record: T, changes: { [K in keyof T]?: T[K] | undefined }): T {
  const moved = Object.entries(changes).filter(([key, value]) => value !== record[key as keyof T]);
  return moved.length === 0 ? record : { ...record, ...Object.fromEntries(moved) };
}

const SLICES = [
  "agents",
  "teams",
  "sessions",
  "toolCalls",
  "tasks",
  "activity",
  "requests",
] as const;
type Slice = (typeof SLICES)[number];
type Entry<K extends Slice> = ProjectState[K][string];

/** Every ID a record of each slice holds, in the city's IDs. */
function rewriters(of: Of): { [K in Slice]: (entry: Entry<K>, id: string) => Entry<K> } {
  const at = (id: string | undefined) => (id === undefined ? undefined : of(id));
  const all = <T extends readonly string[] | undefined>(ids: T): T => {
    const next = ids?.map(of);
    return next?.every((id, i) => id === ids?.[i]) === false ? (next as unknown as T) : ids;
  };
  // Where a plain ID is shown for want of a name, the project in front of it is not.
  const named = (name: string | undefined, id: string) => name ?? (of(id) === id ? undefined : id);
  return {
    agents: (agent) =>
      patch(agent, {
        id: of(agent.id),
        parentAgentId: at(agent.parentAgentId),
        teamId: at(agent.teamId),
        lastTurnSessionId: at(agent.lastTurnSessionId),
        ...(agent.heuristic === undefined
          ? { displayName: named(agent.displayName, agent.id) }
          : {}),
      }),
    teams: (team) =>
      patch(team, {
        id: of(team.id),
        leadAgentId: of(team.leadAgentId),
        memberAgentIds: all(team.memberAgentIds),
        name: named(team.name, team.id),
      }),
    sessions: (session) => patch(session, { id: of(session.id), agentId: of(session.agentId) }),
    toolCalls: (call) =>
      patch(call, { id: of(call.id), agentId: of(call.agentId), sessionId: at(call.sessionId) }),
    tasks: (task) =>
      patch(task, {
        id: of(task.id),
        title: named(task.title, task.id),
        completedByAgentId: at(task.completedByAgentId),
        assignedAgentIds: all(task.assignedAgentIds),
        relatedTaskIds: all(task.relatedTaskIds),
      }),
    activity: (activity) =>
      patch(activity, {
        agentId: of(activity.agentId),
        sessionId: at(activity.sessionId),
        taskId: at(activity.taskId),
      }),
    requests: (request) =>
      patch(request, {
        id: of(request.id),
        agentId: of(request.agentId),
        sessionId: at(request.sessionId),
        mergedRequestIds: all(request.mergedRequestIds),
        mergedBridgeRequestIds: all(request.mergedBridgeRequestIds),
      }),
  };
}

/** Every project's state as one, for the components that read one project's. */
function createMerge(ids: ReturnType<typeof createIds>) {
  const scoped = new WeakMap<object, Record<string, unknown>>();
  let parts: readonly unknown[] = [];
  let merged: ProjectState | null = null;
  return (views: readonly ProjectView[]): ProjectState | null => {
    const states = views.flatMap((view) => (view.state === null ? [] : [view.state]));
    if (states.length === 0) return null;
    const slices = SLICES.map((key) =>
      states.map((state) => {
        const raw = state[key] as Readonly<Record<string, never>>;
        const held = scoped.get(raw);
        if (held !== undefined) return held;
        const of: Of = (id) => ids.of(state.projectId, id);
        const rewrite = rewriters(of)[key] as (entry: unknown, id: string) => unknown;
        const next = Object.fromEntries(
          Object.entries(raw).map(([id, entry]) => [of(id), rewrite(entry, id)]),
        );
        scoped.set(raw, next);
        return next;
      }),
    );
    const flat = slices.flat();
    if (flat.length === parts.length && flat.every((part, i) => part === parts[i])) return merged;
    parts = flat;
    merged = {
      ...initialState(""),
      head: states.reduce((sum, state) => sum + state.head, 0),
      // Entries, not assignment: a source may name anything `__proto__`.
      ...Object.fromEntries(
        SLICES.map((key, i) => [
          key,
          Object.fromEntries((slices[i] ?? []).flatMap((part) => Object.entries(part))),
        ]),
      ),
    };
    return merged;
  };
}

const URGENCY = { needs_you: 0, trouble: 1, waiting: 2 } as const;

/** A project's own attention. One that is behind, or not caught up yet, calls nobody quiet. */
const attentionOf = ({ connection, attention }: ProjectView): readonly Attention[] =>
  connection === "live" ? attention : attention.filter((record) => record.kind !== "silent");

/** Each project's own attention, in the city's IDs and most urgent first. */
function attentionIn(views: readonly ProjectView[], ids: ReturnType<typeof createIds>) {
  const records: Attention[] = views.flatMap((view) => {
    const of: Of = (id) => ids.of(view.projectId, id);
    return attentionOf(view).map((record) =>
      patch(record, {
        agentId: of(record.agentId),
        requestId: record.requestId === undefined ? undefined : of(record.requestId),
      }),
    );
  });
  records.sort(
    (a, b) =>
      URGENCY[a.level] - URGENCY[b.level] ||
      compareTimestamps(a.since, b.since) ||
      (a.agentId < b.agentId ? -1 : 1),
  );
  const agentsAt = (level: Attention["level"]) =>
    new Set(records.filter((r) => r.level === level).map((r) => r.agentId)).size;
  return {
    attention: records,
    counts: {
      needsYou: agentsAt("needs_you"),
      trouble: agentsAt("trouble"),
      waiting: agentsAt("waiting"),
    },
  };
}

/** A recorded event in the city's IDs. */
function scopeEvent(event: StoredEnvelope, of: Of): StoredEnvelope {
  const at = (id: string | undefined) => (id === undefined ? undefined : of(id));
  // A run with no agent is its project's alone, so one project's green never answers another's red.
  const nobody = event.type === "test.result" ? JSON.stringify([event.projectId]) : undefined;
  const next = patch(event, {
    agentId: at(event.agentId) ?? nobody,
    sessionId: at(event.sessionId),
    taskId: at(event.taskId),
  });
  if (next.type !== "task.handoff") return next;
  const { fromAgentId, toAgentId } = next.payload;
  return {
    ...next,
    payload: patch(next.payload, { fromAgentId: of(fromAgentId), toAgentId: of(toAgentId) }),
  };
}

type Shown = DataStore["getState"] extends () => infer S
  ? S extends { connection: infer C }
    ? C
    : never
  : never;

function connect(
  store: DataStore,
  connection: Shown | ProjectView["connection"],
  error: SyncError | null,
): void {
  const data = store.getState();
  if (connection === "failed") {
    if (data.connection !== "failed") data.fail(error ?? "bad_response");
    return;
  }
  const next = connection === "loading" ? "connecting" : connection;
  if (data.connection !== next) data.setConnection(next);
}

/** Keeps `store` showing one project of the city; a live event reaches its listeners. */
function mirrorInto(store: DataStore) {
  let shown: ProjectState | null = null;
  return (view: ProjectView | undefined, event?: StoredEnvelope) => {
    if (view === undefined) return;
    if (view.state !== null && view.state !== shown) {
      shown = view.state;
      if (event !== undefined && store.getState().cursor === event.ingestSequence - 1) {
        store.getState().applyEvent(event);
      } else store.getState().applySnapshotState(view.state);
    }
    connect(store, view.connection, view.error);
  };
}

/** What the engine's attention feed would say, from the projects the city holds. */
function feedOf(projects: CityState["projects"]): AttentionFeed {
  return Object.fromEntries(
    [...projects.values()].flatMap((view) => {
      const { projectId, name } = view;
      const urgent = attentionOf(view).filter((record) => record.level !== "waiting");
      return urgent.length === 0
        ? []
        : [[projectId, { projectId, name, attention: urgent }] as const];
    }),
  );
}

/**
 * `news` is a change made by a live event; anything else was there to be read. The feed is trusted
 * once any project is read: a project's first snapshot is not news, so one still loading does not
 * hold back another's live request.
 */
function publishAttention(city: CityState, news: boolean): void {
  const before = attentionStore.getState();
  const views = [...city.projects.values()];
  const ready =
    before.ready ||
    (city.mode === "city" &&
      (views.length === 0 || views.some((v) => v.state !== null || v.connection === "failed")));
  const feed = feedOf(city.projects);
  if (ready === before.ready && JSON.stringify(feed) === JSON.stringify(before.feed)) return;
  // The chime and notifications compare with the last trusted feed. A feed that stops being
  // trusted for a moment makes what follows that, unannounced.
  if (!news && before.ready) attentionStore.setState({ ready: false });
  attentionStore.setState({ feed, ready });
}

export type CityPreview = ReturnType<typeof createCityPreview>;

export function createCityPreview() {
  const listeners = new Set<(event: StoredEnvelope) => void>();
  /** While a message is heard: only its own project's agents, so a name means one of them. */
  let hearing: ProjectState | null = null;
  const base = createDataStore();
  const read = base.getState;
  /** Every project as one, with the city's IDs. */
  const scene: DataStore = Object.assign(base, {
    getState: () => (hearing === null ? read() : { ...read(), state: hearing }),
    // What a break is seeded from: the IDs as their project records them (M11.18).
    seedOf: (agentId: string, eventId: string) => ({
      agentId: ids.ref(agentId)?.id ?? agentId,
      eventId: ids.ref(eventId)?.id ?? eventId,
    }),
    onEvent(listener: (event: StoredEnvelope) => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  });
  /** Told after every change of the city, also one that shows nothing new. */
  const watchers = new Set<() => void>();
  const changed = () => {
    for (const watcher of [...watchers]) watcher();
  };
  /** The pending feed link as each project's panel may see it. */
  const links = new Map<string, FeedFocus>();
  /** One store per project, with its own IDs: what the card and panel act on. */
  const stores = new Map<string, { store: DataStore; show: ReturnType<typeof mirrorInto> }>();
  let ids = createIds();
  let history = false;
  let running: { city: () => CityState; audience: () => void; stop: () => void } | null = null;

  /** Tells the city's listeners of a live event of one project. */
  function tell(projectId: string, event: StoredEnvelope): void {
    const { state } = read();
    const scoped = scopeEvent(event, (id) => ids.of(projectId, id));
    // The envelope layer finds a message's recipient by name among the agents it reads here.
    if (scoped.type === "team.message" && state !== null) {
      const own = Object.entries(state.agents).filter(
        ([id]) => ids.ref(id)?.projectId === projectId,
      );
      hearing = { ...state, agents: Object.fromEntries(own) };
    }
    try {
      for (const listener of [...listeners]) {
        try {
          listener(scoped);
        } catch {
          // A broken listener must not starve the others.
        }
      }
    } finally {
      hearing = null;
    }
  }

  /** Each project as the words read it, kept while the city's view of it is. */
  const described = new WeakMap<ProjectView, DescribedProject>();
  const eachProject = (): readonly DescribedProject[] =>
    [...(running?.city().projects.values() ?? [])].flatMap((view) => {
      const { projectId, name, state, recent } = view;
      if (state === null) return [];
      let held = described.get(view);
      if (held === undefined) {
        const labelId = (agentId: string) => ids.known(projectId, agentId);
        const attention = attentionOf(view);
        const { status } = recent;
        const read = status === "loading" || status === "unavailable" ? status : "read";
        held = { projectId, name, state, attention, events: recent.events, labelId, recent: read };
        described.set(view, held);
      }
      return [held];
    });
  const watch = (watcher: () => void): (() => void) => {
    watchers.add(watcher);
    return () => {
      watchers.delete(watcher);
    };
  };
  const projects = Object.assign(eachProject, { subscribe: watch });

  /** One project's store, made when first asked for. */
  function project(projectId: string): DataStore {
    let held = stores.get(projectId);
    if (held === undefined) {
      const store = createDataStore();
      store.getState().reset(projectId);
      held = { store, show: mirrorInto(store) };
      stores.set(projectId, held);
      held.show(running?.city().projects.get(projectId));
    }
    return held.store;
  }

  const emptyScene = () => {
    scene.getState().reset("");
    scene.setState({ projectId: null });
  };

  /** A link is in the IDs of the moment it was made: another view's or preview's are not its. */
  const dropLink = () => {
    const link = feedFocus.getSnapshot();
    if (link !== null) feedFocus.clear(link);
  };

  const selectedAgent = (): string | null => {
    const parsed = parseSelectionId(selectionStore.getSnapshot());
    return parsed?.kind === "agent" ? parsed.id : null;
  };

  function start(secret: string, onSingle: () => void): () => void {
    running?.stop();
    ids = createIds();
    const merge = createMerge(ids);
    let restated: HighlightInputs = { openAgentId: null, hoveredId: null };
    const city = createCityStore();
    let pending: { projectId: string; event: StoredEnvelope } | undefined;
    let focus = mirrorInto(dataStore);
    emptyScene();
    stores.clear();
    attentionStore.setState({ feed: EMPTY_ATTENTION_FEED, ready: false });

    // Told apart here, where `live` is known, before the store's subscribers hear of the change.
    const { applyEvent } = city.getState();
    city.setState({
      applyEvent(projectId, event, info) {
        if (info.live) pending = { projectId, event };
        try {
          applyEvent(projectId, event, info);
        } finally {
          pending = undefined;
        }
      },
    });

    /** The project selected in the header, which History and the sounds follow, as today. */
    const showFocus = () => {
      const { projectId } = projectSelection.getState();
      const state = city.getState();
      const view = state.projects.get(projectId);
      const data = dataStore.getState();
      if (data.projectId !== projectId || (view === undefined && data.state !== null)) {
        data.reset(projectId);
        focus = mirrorInto(dataStore);
      }
      focus(view, pending?.projectId === projectId ? pending.event : undefined);
      if (view === undefined) connect(dataStore, state.connection, state.error);
    };

    const show = () => {
      const state = city.getState();
      // An engine without the city view: today's subscriptions take over.
      if (state.mode === "single") {
        stop();
        onSingle();
        return;
      }
      showFocus();
      for (const [projectId, held] of stores) {
        const view = state.projects.get(projectId);
        if (view === undefined) stores.delete(projectId);
        else held.show(view);
      }
      const views = [...state.projects.values()];
      const merged = merge(views);
      if (merged === null && scene.getState().state !== null) emptyScene();
      connect(scene, state.connection, state.error);
      if (merged !== null) {
        const held = scene.getState();
        const next = attentionIn(views, ids);
        // Set as one, not as a snapshot: the store would read silence from the city's connection.
        if (held.state !== merged) {
          const agents = Object.values(merged.agents);
          scene.setState({ state: merged, cursor: merged.head, agents, ...next });
        } else if (JSON.stringify(held.attention) !== JSON.stringify(next.attention)) {
          scene.setState(next);
        }
      }
      publishAttention(state, pending !== undefined);
      const selected = selectedAgent();
      const project = selected === null || history ? undefined : ids.ref(selected)?.projectId;
      if (project !== undefined && !state.projects.has(project)) selectionStore.select(null);
      if (pending !== undefined) tell(pending.projectId, pending.event);
      changed();
    };

    const audience = () => ({
      selected: projectSelection.getState().projectId,
      observer: history,
    });
    const offCity = city.subscribe(show);
    const sync = startCitySync({
      store: city,
      secret,
      surface: "browser",
      audience: audience(),
      fallbackProjectId: DEFAULT_PROJECT_ID,
    });
    // The panel writes these in its project's own IDs; the city reads them in the city's. What
    // was last restated is kept, so it is not taken for a panel's ID and restated again.
    const offHighlight = highlightStore.subscribe(() => {
      const selected = selectedAgent();
      const projectId = selected === null || history ? undefined : ids.ref(selected)?.projectId;
      const now = highlightStore.getSnapshot();
      if (projectId === undefined) {
        // A panel that closed after its agent was let go still ends what it showed.
        restated = {
          openAgentId: now.openAgentId === null ? null : restated.openAgentId,
          hoveredId: now.hoveredId === null ? null : restated.hoveredId,
        };
        return;
      }
      const scoped = (id: string | null, done: string | null) =>
        id === null || id === done ? id : ids.known(projectId, id);
      restated = {
        openAgentId: scoped(now.openAgentId, restated.openAgentId),
        hoveredId: scoped(now.hoveredId, restated.hoveredId),
      };
      highlightStore.open(restated.openAgentId);
      highlightStore.hover(restated.hoveredId);
    });
    // Choosing an agent chooses its project, so History and a held Codex request follow it.
    const offSelection = selectionStore.subscribe(() => {
      const selected = selectedAgent();
      const ref = selected === null || history ? undefined : ids.ref(selected);
      if (ref !== undefined) selectProject(ref.projectId);
    });
    const offProject = projectSelection.subscribe(({ projectId }, before) => {
      if (projectId === before.projectId) return;
      showFocus();
      sync.setAudience(audience());
      // As today, another project's agent does not stay selected.
      const selected = selectedAgent();
      if (selected !== null && (history || ids.ref(selected)?.projectId !== projectId)) {
        selectionStore.select(null);
      }
    });
    const timer = setInterval(() => {
      city.getState().refreshAttention();
      for (const store of [dataStore, ...[...stores.values()].map((held) => held.store)]) {
        store.getState().refreshAttention();
      }
    }, ATTENTION_REFRESH_MS);

    let stopped = false;
    function stop(): void {
      if (stopped) return;
      stopped = true;
      running = null;
      clearInterval(timer);
      offCity();
      offHighlight();
      offSelection();
      offProject();
      void sync.stop();
      if (selectedAgent() !== null) selectionStore.select(null);
      dropLink();
      emptyScene();
      stores.clear();
      dataStore.getState().reset(projectSelection.getState().projectId);
      attentionStore.setState({ feed: EMPTY_ATTENTION_FEED, ready: false });
      changed();
    }
    running = { city: city.getState, audience: () => sync.setAudience(audience()), stop };
    return stop;
  }

  return {
    scene,
    start,
    project,
    projects,

    /**
     * The clicked envelope waiting for a panel, as this project's panel sees it: only its own
     * agent's, under that agent's own ID. The link itself keeps the city's ID until it is taken.
     */
    feedFocus(projectId: string): FeedFocus {
      let link = links.get(projectId);
      if (link === undefined) {
        const shown = new WeakMap<FeedFocusRequest, FeedFocusRequest>();
        const sent = new WeakMap<FeedFocusRequest, FeedFocusRequest>();
        const original = (request: FeedFocusRequest) => sent.get(request) ?? request;
        link = {
          request: feedFocus.request,
          subscribe: feedFocus.subscribe,
          ageOf: (request) => feedFocus.ageOf(original(request)),
          clear: (request) => feedFocus.clear(original(request)),
          getSnapshot() {
            const pending = feedFocus.getSnapshot();
            const ref = pending === null ? undefined : ids.ref(pending.agentId);
            if (pending === null || ref?.projectId !== projectId) return null;
            let own = shown.get(pending);
            if (own === undefined) {
              own = { ...pending, agentId: ref.id };
              shown.set(pending, own);
              sent.set(own, pending);
            }
            return own;
          },
        };
        links.set(projectId, link);
      }
      return link;
    },

    subscribe: watch,

    /** Whether what the engine says of this agent ID alone can only be about this project. */
    sole(projectId: string, agentId: string): boolean {
      const views = [...(running?.city().projects.values() ?? [])];
      // A project not read yet, or not caught up, may hold the ID too.
      if (views.some((view) => view.connection !== "live")) return false;
      const holders = views.filter((v) => v.state && Object.hasOwn(v.state.agents, agentId));
      return holders.length === 1 && holders[0]?.projectId === projectId;
    },

    /** A recording keeps its own IDs, so the selection is restated going in and coming out. */
    setHistory(next: boolean): void {
      if (next === history) return;
      const selected = selectedAgent();
      // Set while restating, so the restated ID is not taken for a new choice.
      history = true;
      if (running !== null && selected !== null) {
        const { projectId } = projectSelection.getState();
        const ref = ids.ref(selected);
        // The request asked for goes along. Request IDs are already the project's own.
        const asked = selectionStore.getRequest();
        if (next) selectionStore.select(ref?.projectId === projectId ? ref.id : null, asked);
        // Chosen from the recording for the city, it is in the city's IDs already.
        else if (ref?.projectId !== projectId) {
          selectionStore.select(ids.known(projectId, selected), asked);
        }
      }
      dropLink();
      history = next;
      running?.audience();
    },

    ref: (sceneId: string): Ref | undefined => ids.ref(sceneId),
    sceneId: (projectId: string, id: string): string => ids.known(projectId, id),

    /** The card's target in its project's own IDs, which are what the engine is sent. */
    plain(target: CardTarget | null): CardTarget | null {
      if (target === null) return null;
      const plain = (id: string) => ids.ref(id)?.id ?? id;
      const owner = ids.ref(target.agentId);
      // The name comes from the store that holds the request, never from the city's records.
      const named = owner && project(owner.projectId).getState().state?.agents[owner.id];
      return {
        ...target,
        agentName: named?.displayName ?? plain(target.agentId),
        agentId: plain(target.agentId),
        requestId: plain(target.requestId),
        sessionId: target.sessionId === undefined ? undefined : plain(target.sessionId),
      };
    },
  };
}

/**
 * The preview while it is mounted, or null: in an ordinary build, and once an engine without the
 * city view has been found. While it is null the ordinary subscriptions run.
 */
export function useCityPreview(history: boolean): CityPreview | null {
  const secret = useSession();
  // testHooksEnabled()'s flag, read here so an ordinary bundle carries none of the preview.
  const [preview] = useState(() =>
    import.meta.env.VITE_TV_TEST_HOOKS === "1" ? createCityPreview() : null,
  );
  const [single, setSingle] = useState(false);
  // Before paint, so a restated selection is never shown against the other IDs.
  useLayoutEffect(() => preview?.setHistory(history), [preview, history]);
  useEffect(() => {
    if (single) return;
    return preview?.start(secret, () => setSingle(true));
  }, [preview, secret, single]);
  return single ? null : preview;
}
