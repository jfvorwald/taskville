import { useEffect, useLayoutEffect, useState } from "react";
import {
  type FeedFocus,
  type FeedFocusRequest,
  feedFocus,
} from "../city/crew/envelopes/feedFocus.ts";
import { type HighlightInputs, highlightStore } from "../city/crew/highlight/highlightStore.ts";
import { matchByName, tasksByName } from "../city/crew/teams/queue.ts";
import { parseSelectionId, selectionStore } from "../city/interaction/selection.ts";
import type { Surface } from "../data/capabilities.ts";
import { type CityState, createCityStore } from "../data/city.ts";
import { type CitySource, engineSource } from "../data/citySource.ts";
import type { ProjectView } from "../data/cityTypes.ts";
import {
  type Attention,
  compareTimestamps,
  initialState,
  type ProjectState,
  type StoredEnvelope,
} from "../data/domain.ts";
import {
  DEFAULT_PROJECT_ID,
  filterProject,
  listedLastEventAt,
  moreRecent,
  type ProjectSummary,
  projectFilter,
  projectSelection,
  recordingOf,
  restoreFilter,
  selectProject,
} from "../data/project.ts";
import { createDataStore, type DataStore, dataStore, type SyncError } from "../data/store.ts";
import type { CardTarget } from "../overlays/action-card/index.ts";
import {
  type AttentionFeed,
  asksYou,
  createProjectMarks,
  EMPTY_ATTENTION_FEED,
  type ProjectMark,
} from "../overlays/header/attention.ts";
import { attentionStore } from "../overlays/header/attentionSync.ts";
import { getSettingsStore } from "../overlays/settings/store.ts";
import { useOptionalSession, useOptionalSessionEnd } from "../pairing/session.tsx";
import type { DescribedProject } from "./agentWords.ts";

// M11.19: the live view, a city of every project. One source feeds it (M12.02), the engine's one
// city stream unless another is given (never a stream per project), and what it says is handed to
// the stores the components read. The header's filter
// limits what the city draws and names the engine's `selected` project; the project that
// project-scoped reads are of follows whoever is open.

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
    // A team's tasks are matched among its own project's, in that project's IDs.
    matchByName(merged.tasks, (teamId) => {
      const team = ids.ref(teamId);
      const own = states.find((state) => state.projectId === team?.projectId);
      return team === undefined || own === undefined
        ? []
        : tasksByName(own, team.id).map((id) => ids.of(team.projectId, id));
    });
    return merged;
  };
}

/**
 * When the project last did anything and how far its log goes, by the engine's own times only: a
 * source's clock may be far ahead. The latest of the recent events, the last one the city applied
 * (`applied`, kept whether or not those events were read) and what the list said.
 */
function activityOf({ projectId, recent, cursor }: ProjectView, applied: string | undefined) {
  const times = [recent.events.at(-1)?.receivedAt, applied, listedLastEventAt(projectId)];
  const lastEventAt = times.reduce<string | null>(
    (latest, at) =>
      at != null && (latest === null || Date.parse(at) > Date.parse(latest)) ? at : latest,
    null,
  );
  return { id: projectId, lastEventAt, head: cursor };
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

/** A store the city's readers follow: it holds what is put in it and tells of live events. */
function createHeard(seedOf: (agentId: string, eventId: string) => object) {
  const listeners = new Set<(event: StoredEnvelope) => void>();
  /** Told of live events that are not to be shown, by whoever must remember them. */
  const unshown = new Set<(event: StoredEnvelope) => void>();
  /** While a message is heard: only its own project's agents, so a name means one of them. */
  let hearing: ProjectState | null = null;
  const base = createDataStore();
  const read = base.getState;
  const store: DataStore = Object.assign(base, {
    getState: () => (hearing === null ? read() : { ...read(), state: hearing }),
    // What a break is seeded from: the IDs as their project records them (M11.18).
    seedOf,
    onEvent(listener: (event: StoredEnvelope) => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    onUnshown(listener: (event: StoredEnvelope) => void) {
      unshown.add(listener);
      return () => {
        unshown.delete(listener);
      };
    },
  });
  function tell(event: StoredEnvelope, own?: (agentId: string) => boolean): void {
    const { state } = read();
    if (own !== undefined && state !== null) {
      const agents = Object.entries(state.agents).filter(([id]) => own(id));
      hearing = { ...state, agents: Object.fromEntries(agents) };
    }
    try {
      for (const listener of [...listeners]) {
        try {
          listener(event);
        } catch {
          // A broken listener must not starve the others.
        }
      }
    } finally {
      hearing = null;
    }
  }
  const tellUnshown = (event: StoredEnvelope) => {
    for (const listener of [...unshown]) listener(event);
  };
  return { store, tell, tellUnshown };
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
    if (store.getState().knownAt !== view.knownAt) store.setState({ knownAt: view.knownAt });
  };
}

/** What the engine's attention feed would say, from the projects the city holds. */
function feedOf(
  projects: CityState["projects"],
  marks: ReadonlyMap<string, ProjectMark>,
): AttentionFeed {
  return Object.fromEntries(
    [...projects.values()].flatMap((view) => {
      const { projectId, name } = view;
      const requests = view.state?.requests;
      // A request that went by another ID before is told with it, so it is not taken for a new one.
      const known = (record: Attention) => {
        const id = record.requestId;
        const ids = id === undefined ? undefined : requests?.[id]?.mergedRequestIds;
        return ids?.length ? { ...record, mergedRequestIds: ids } : record;
      };
      const urgent = attentionOf(view)
        .filter((record) => record.level !== "waiting")
        .map(known);
      return urgent.length === 0
        ? []
        : [[projectId, { projectId, name, attention: urgent, ...marks.get(projectId) }] as const];
    }),
  );
}

/**
 * Tells the attention store what the city holds. The feed is trusted as soon as the projects are
 * listed, before any is read, so what is news never goes by whose snapshot comes first: that is
 * said project by project (`createProjectMarks`).
 */
function publishAttention(
  city: CityState,
  marked: ReturnType<typeof createProjectMarks>,
  live: string | undefined,
): void {
  const before = attentionStore.getState();
  const ready = before.ready || city.mode === "city";
  const readings = [...city.projects.values()].map((view) => ({
    ...view,
    read: view.state !== null,
  }));
  const feed = feedOf(city.projects, marked(readings, live));
  // What is held stays, but no count of it is shown as current.
  const lost = city.connection === "stale" || city.connection === "failed";
  const same = ready === before.ready && lost === before.lost;
  if (same && JSON.stringify(feed) === JSON.stringify(before.feed)) return;
  attentionStore.setState({ feed, ready, lost });
}

export type LiveCity = ReturnType<typeof createLiveCity>;

export function createLiveCity(surface: Surface, source?: CitySource) {
  const seedOf = (agentId: string, eventId: string) => ({
    agentId: ids.ref(agentId)?.id ?? agentId,
    eventId: ids.ref(eventId)?.id ?? eventId,
  });
  /** Every project as one, with the city's IDs: what the list, the counts and the card read. */
  const heard = createHeard(seedOf);
  const scene = heard.store;
  /** What the city draws and its cards say: `scene`, limited as the header's filter says. */
  const shown = createHeard(seedOf);
  const drawn = Object.assign(shown.store, {
    pagesOf: scene,
    /** Under a filter only its project's queues stand at Dispatch. */
    queued: (teamId: string) => {
      const filter = projectFilter.getState().projectId;
      return filter === null || ids.ref(teamId)?.projectId === filter;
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
    const scoped = scopeEvent(event, (id) => ids.of(projectId, id));
    // The envelope layer finds a message's recipient by name among the agents it reads here.
    const own =
      scoped.type === "team.message"
        ? (id: string) => ids.ref(id)?.projectId === projectId
        : undefined;
    heard.tell(scoped, own);
    // What the filter leaves out is ordinary work: nothing of it is acted out.
    const filter = projectFilter.getState().projectId;
    if (filter === null || filter === projectId) shown.tell(scoped, own);
    else shown.tellUnshown(scoped);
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
        const { builtin, knownAt } = view;
        const { events } = recent;
        held = {
          projectId,
          name,
          builtin,
          state,
          attention,
          events,
          labelId,
          recent: read,
          knownAt,
        };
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
  const nameOf = (projectId: string) => running?.city().projects.get(projectId)?.name;
  const reading = (projectId: string) => {
    const view = running?.city().projects.get(projectId);
    return view === undefined || view.connection === "loading";
  };
  const projects = Object.assign(eachProject, { subscribe: watch, nameOf, reading });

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
    for (const store of [scene, drawn]) {
      store.getState().reset("");
      store.setState({ projectId: null });
    }
    limited = undefined;
  };

  /** A link is in the IDs of the moment it was made: another view's are not its. */
  const dropLink = () => {
    const link = feedFocus.getSnapshot();
    if (link !== null) feedFocus.clear(link);
  };

  const selectedAgent = (): string | null => {
    const parsed = parseSelectionId(selectionStore.getSnapshot());
    return parsed?.kind === "agent" ? parsed.id : null;
  };

  /** Who asks for the viewer, by the city's agent ID. */
  const asking = (records: readonly Attention[]): ReadonlySet<string> => {
    const { strictAttribution } = getSettingsStore().getSnapshot();
    return new Set(records.filter((r) => asksYou(r, strictAttribution)).map((r) => r.agentId));
  };

  /** The last limited state, kept while what it holds does not change. */
  let limited: { from: ProjectState; who: string; state: ProjectState } | undefined;

  /**
   * Puts the scene in the drawn store. Under a filter only its project's people are drawn, with
   * whoever asks for the viewer in any other and whoever is open, and each with their team.
   */
  function showDrawn(): void {
    const all = scene.getState();
    const filter = projectFilter.getState().projectId;
    let { state, attention } = all;
    if (filter !== null && state !== null) {
      const waiting = asking(attention);
      const open = history ? null : selectedAgent();
      const kept = Object.entries(state.agents).filter(
        ([id]) => ids.ref(id)?.projectId === filter || waiting.has(id) || id === open,
      );
      const who = JSON.stringify([filter, kept.map(([id]) => id)]);
      if (limited?.from !== state || limited.who !== who) {
        // A drawn person keeps their team, which says whose dot they wear and where they walk.
        const agents = Object.fromEntries(kept);
        const theirs = new Set(kept.map(([, agent]) => agent.teamId));
        const teams = Object.entries(state.teams).filter(
          ([id, team]) =>
            ids.ref(id)?.projectId === filter ||
            theirs.has(id) ||
            Object.hasOwn(agents, team.leadAgentId),
        );
        limited = {
          from: state,
          who,
          state: { ...state, agents, teams: Object.fromEntries(teams) },
        };
      }
      state = limited.state;
      const held = state.agents;
      attention = attention.filter((record) => Object.hasOwn(held, record.agentId));
    }
    // Before the records: a lost connection makes the store work them out again.
    connect(drawn, all.connection, all.error);
    const now = drawn.getState();
    const counts = all.counts;
    if (now.state !== state) {
      const agents = state === null ? [] : Object.values(state.agents);
      drawn.setState({ state, cursor: all.cursor, agents, attention, counts });
    } else if (JSON.stringify(now.attention) !== JSON.stringify(attention)) {
      drawn.setState({ attention, counts });
    }
  }

  /** The project project-scoped reads are of: the open agent's, else the filtered one. */
  function refocus(): void {
    if (history) return;
    const selected = selectedAgent();
    const owner = selected === null ? undefined : ids.ref(selected)?.projectId;
    const wanted = owner ?? projectFilter.getState().projectId;
    if (wanted !== null) selectProject(wanted);
  }

  /** `secret` is the pairing the engine's source is under; a source given from outside needs none. */
  function start(secret = "", onOld = () => {}, onUnknown = () => {}): () => void {
    running?.stop();
    ids = createIds();
    const merge = createMerge(ids);
    let restated: HighlightInputs = { openAgentId: null, hoveredId: null };
    const city = createCityStore();
    const marks = createProjectMarks();
    let pending: { projectId: string; event: StoredEnvelope } | undefined;
    let focus = mirrorInto(dataStore);
    emptyScene();
    stores.clear();
    attentionStore.setState({ feed: EMPTY_ATTENTION_FEED, ready: false, lost: false });
    restoreFilter();
    refocus();
    /** The projects the city listed when last shown. */
    let listed: ReadonlySet<string> = new Set();
    /** Whether all of the city is set up: an ending told while the source starts waits for it. */
    let started = false;

    // Told apart here, where `live` is known, before the store's subscribers hear of the change.
    const { applyEvent } = city.getState();
    /** When the engine received the last event of each project that it has said of. */
    const applied = new Map<string, string>();
    const heard = (projectId: string, at: string) => {
      const before = applied.get(projectId);
      if (before === undefined || Date.parse(at) > Date.parse(before)) applied.set(projectId, at);
    };
    city.setState({
      applyEvent(projectId, event, info) {
        heard(projectId, event.receivedAt);
        if (info.live) pending = { projectId, event };
        try {
          applyEvent(projectId, event, info);
        } finally {
          pending = undefined;
        }
      },
    });

    /** The project being read, which History and the completion sounds follow. */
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

    /** Lets go of a filter or a focus whose project is not there (any more). */
    const dropMissing = (projects: CityState["projects"]) => {
      const filter = projectFilter.getState().projectId;
      const focus = projectSelection.getState().projectId;
      const gone = !projects.has(focus) && (listed.has(focus) || focus === filter);
      listed = new Set(projects.keys());
      if (filter !== null && !projects.has(filter)) filterProject(null);
      if (!gone || history) return;
      const latest = [...projects.values()]
        .filter((view) => !view.builtin)
        .sort((a, b) => b.cursor - a.cursor)[0];
      selectProject(latest?.projectId ?? DEFAULT_PROJECT_ID);
    };

    const show = () => {
      const state = city.getState();
      // An engine without the city view is not followed any other way.
      if (state.mode === "single") {
        if (!started) return;
        stop();
        onOld();
        return;
      }
      // The page's pairing is over, not the city's alone.
      if (started && state.error === "unauthorized") onUnknown();
      if (state.mode === "city" && state.connection === "live") dropMissing(state.projects);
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
      showDrawn();
      publishAttention(state, marks, pending?.projectId);
      const selected = selectedAgent();
      const project = selected === null || history ? undefined : ids.ref(selected)?.projectId;
      if (project !== undefined && !state.projects.has(project)) selectionStore.select(null);
      if (pending !== undefined) tell(pending.projectId, pending.event);
      changed();
    };

    // The engine is told of a project only while the header's filter names one (#589 D1).
    const audience = () => {
      const { projectId } = projectFilter.getState();
      return { ...(projectId === null ? {} : { selected: projectId }), observer: history };
    };
    // History's project: the filtered one, else that of whoever or whatever is open, else the one
    // that changed last.
    const namedProject = () => {
      const filter = projectFilter.getState().projectId;
      if (filter !== null) return filter;
      const selected = selectedAgent();
      return selected === null ? undefined : ids.ref(selected)?.projectId;
    };
    type Active = Pick<ProjectSummary, "id" | "lastEventAt" | "head">;
    const latestOf = (projects: readonly Active[]) =>
      [...projects].sort((a, b) => Number(moreRecent(b, a)) - Number(moreRecent(a, b)))[0]?.id;
    const latestKnown = () =>
      latestOf(
        [...city.getState().projects.values()].map((view) =>
          activityOf(view, applied.get(view.projectId)),
        ),
      );
    // A source that lists every project is asked then, since it knows of more than the city has
    // heard: what the page knows where it gives nothing, or has no list.
    const latestListed = async (signal: AbortSignal) => {
      // A list that fails is one that gives nothing: History must not wait for it.
      try {
        const projects = await feed.listed?.(signal);
        return (projects && latestOf(projects)) ?? latestKnown();
      } catch {
        return latestKnown();
      }
    };
    const recordingProject = (signal: AbortSignal) => namedProject() ?? latestListed(signal);
    recordingOf.choose = recordingProject;
    const offCity = city.subscribe(show);
    const told = audience();
    const feed = (source ?? engineSource({ secret, surface })).start(city, told);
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
    // Whoever is open is read from their own project, and drawn whatever the filter says.
    const offSelection = selectionStore.subscribe(() => {
      refocus();
      showDrawn();
    });
    const offProject = projectSelection.subscribe(({ projectId }, before) => {
      if (projectId === before.projectId) return;
      showFocus();
      // Chosen from outside, as by a notification: another's agent does not stay open.
      const selected = selectedAgent();
      if (selected !== null && (history || ids.ref(selected)?.projectId !== projectId)) {
        selectionStore.select(null);
      }
    });
    const offFilter = projectFilter.subscribe(({ projectId }, before) => {
      if (projectId === before.projectId) return;
      // Ordinary work outside the filter closes; a request stays open and reachable.
      const selected = history || projectId === null ? null : selectedAgent();
      if (
        selected !== null &&
        ids.ref(selected)?.projectId !== projectId &&
        !asking(scene.getState().attention).has(selected)
      ) {
        selectionStore.select(null);
      }
      refocus();
      showDrawn();
      feed.setAudience(audience());
    });
    const offSettings = getSettingsStore().subscribe(showDrawn);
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
      if (recordingOf.choose === recordingProject) recordingOf.choose = undefined;
      clearInterval(timer);
      offCity();
      offHighlight();
      offSelection();
      offProject();
      offFilter();
      offSettings();
      feed.stop();
      if (selectedAgent() !== null) selectionStore.select(null);
      dropLink();
      emptyScene();
      stores.clear();
      dataStore.getState().reset(projectSelection.getState().projectId);
      attentionStore.setState({ feed: EMPTY_ATTENTION_FEED, ready: false, lost: false });
      changed();
    }
    running = { city: city.getState, audience: () => feed.setAudience(audience()), stop };
    started = true;
    // A source that says all at once can let a saved filter go before it is listened to.
    const next = audience();
    if (next.selected !== told.selected) feed.setAudience(next);
    // What was told while the city started was told before it could be asked about, and an
    // ending was not yet acted on.
    const { mode, error } = city.getState();
    if (mode === "single" || error === "unauthorized") show();
    else changed();
    return stop;
  }

  return {
    scene,
    drawn,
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

    /**
     * Whether a count over every project may be short or out of date: the city's stream or one
     * of its projects is not up to date, or not read yet, or the city has not started.
     */
    behind(): boolean {
      const state = running?.city();
      return (
        state === undefined ||
        state.connection !== "live" ||
        [...state.projects.values()].some((view) => view.connection !== "live")
      );
    },

    /** When the engine was last heard before contact was lost; undefined where that is unknown. */
    lastContact: (): number | undefined => running?.city().contactAt,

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
        if (next) selectionStore.restate(ref?.projectId === projectId ? ref.id : null, asked);
        // Chosen from the recording for the city, it is in the city's IDs already.
        else if (ref?.projectId !== projectId) {
          selectionStore.restate(ids.known(projectId, selected), asked);
        }
      }
      dropLink();
      history = next;
      refocus();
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
 * The live city while the app is paired, or of another source, which needs no pairing. `old` is an
 * engine without the city view: nothing is shown of it, and nothing else is opened. The source is
 * the one given first.
 */
export function useLiveCity(
  history: boolean,
  surface: Surface,
  source?: CitySource,
): { city: LiveCity; old: boolean } {
  const secret = useOptionalSession();
  const end = useOptionalSessionEnd();
  // Pinned: a source made anew on each render must not restart the city.
  const [{ city, fed }] = useState(() => ({
    city: createLiveCity(surface, source),
    fed: source !== undefined,
  }));
  if (!fed && (secret === null || end === null)) {
    throw new Error("The engine's city outside a paired app");
  }
  const [old, setOld] = useState(false);
  // Before paint, so a restated selection is never shown against the other IDs.
  useLayoutEffect(() => city.setHistory(history), [city, history]);
  useEffect(() => {
    if (old) return;
    return city.start(
      secret ?? "",
      () => setOld(true),
      // Another source's sign-in is not this pairing, so it does not end it.
      () => {
        if (!fed && secret !== null) end?.(secret);
      },
    );
  }, [city, fed, secret, old, end]);
  return { city, old };
}
