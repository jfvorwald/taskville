import {
  type AgentKind,
  WATCH_MAX_AGENTS,
  WATCH_MAX_PROJECTS,
  WATCH_WORK,
  type WatchActivity,
  type WatchAgent,
  type WatchState,
  watchStateSchema,
} from "@taskville/protocol";
import { compareTimestamps } from "../reducer/entities/time.ts";
import type { ProjectState } from "../reducer/index.ts";
import { needsAttention } from "../selectors/attention.ts";
import { presenceIndex } from "../selectors/presence.ts";
import { toMinute, toSecond } from "./time.ts";

// What of the project states may leave the machine (M12.01). Every field sent is read by its name
// and written out by hand. Nothing is spread or copied whole, so a field added to the state stays
// at home until somebody adds it here, and the schema in `protocol/src/watch.ts` too.

export interface WatchInput {
  /** In any order: the order says nothing that is sent. */
  projects: readonly ProjectState[];
  /** The names the owner chose. No other name is read. */
  names: { projects: Readonly<Record<string, string>>; session?: string };
  /** HMAC-SHA256 of `message` under the rig's ID secret, which never comes in here. */
  hash: (message: string) => Uint8Array;
}

type Attention = ReturnType<typeof needsAttention>[number];

/** The recorded kinds that are a session of their own. A kind not named here is not one. */
const SESSIONS: ReadonlySet<AgentKind> = new Set(["session", "lead", "teammate"]);

/** One project's agents who are here or asking, and of each who asks the request that is sent. */
function present(state: ProjectState) {
  const asks = new Map<string, Attention>();
  // The oldest that is certain, or the oldest guess where nothing is certain: a guess, however
  // old, must not put its "possibly" or its time on a request that is known. Oldest come first.
  for (const found of needsAttention(state)) {
    // That one kept over a restart of the engine still waits is a guess too (M11.58).
    const kept = state.requests[found.requestId ?? ""]?.restartedAt !== undefined;
    const record = kept ? { ...found, heuristic: true } : found;
    const held = asks.get(record.agentId);
    if (held === undefined || (held.heuristic && !record.heuristic)) {
      asks.set(record.agentId, record);
    }
  }
  const index = presenceIndex(state);
  const unguessed = presenceIndex({
    ...state,
    activity: Object.fromEntries(
      Object.entries(state.activity).map(([id, entry]) => [
        id,
        entry.heuristic ? { ...entry, activity: "unknown" as const } : entry,
      ]),
    ),
  });
  /**
   * The word of the local page, where it stands without any guess. Of one who works, the kind of
   * work instead, where that is recorded: the page puts them at its building.
   */
  const activity = (id: string): WatchActivity => {
    const word = index.presence(id);
    if (word !== unguessed.presence(id) || word === "closed") return "unknown";
    if (word !== "working") return word;
    const entry = state.activity[id];
    const kind = WATCH_WORK.find((work) => work === entry?.activity);
    return kind !== undefined && entry?.heuristic === false ? kind : word;
  };
  const agentIds = [...new Set([...Object.keys(state.agents), ...asks.keys()])].filter(
    (id) => asks.has(id) || !index.isClosed(id),
  );
  return { state, asks, activity, agentIds };
}
type Present = ReturnType<typeof present>;

/** Those who ask before those who do not, the longest wait first. */
const askedFirst = (a: string | undefined, b: string | undefined): number => {
  if (a === undefined || b === undefined) return Number(a === undefined) - Number(b === undefined);
  return compareTimestamps(a, b);
};

const longestWait = ({ asks }: Present): string | undefined =>
  [...asks.values()].map((r) => r.since).sort(compareTimestamps)[0];

const byId = (a: { id: string }, b: { id: string }): number => (a.id < b.id ? -1 : 1);

export function projectWatch({ projects, names, hash }: WatchInput): WatchState {
  const idOf = (...parts: string[]): string =>
    Array.from(hash(JSON.stringify(parts)).subarray(0, 8), (byte) =>
      byte.toString(16).padStart(2, "0"),
    ).join("");

  // Projects go out in the order of their hashed IDs, and one without a chosen name is numbered
  // by its place there. The rig's own order is that of IDs made from the real names.
  const all = projects
    .map((state) => ({ state, id: idOf("project", state.projectId) }))
    .sort(byId)
    .map(({ state, id }, place) => ({ ...present(state), id, place }));
  // A cut takes projects where somebody asks last, and then puts the rest back in that order.
  const kept = [...all]
    .sort((a, b) => askedFirst(longestWait(a), longestWait(b)))
    .slice(0, WATCH_MAX_PROJECTS)
    .sort((a, b) => a.place - b.place);

  // The same for agents, counted over all projects. Otherwise by ID, which says nothing.
  const taken = new Set(
    kept
      .flatMap((project) =>
        project.agentIds.map((agentId) => ({
          project,
          agentId,
          id: idOf("agent", project.state.projectId, agentId),
        })),
      )
      .sort(
        (a, b) =>
          askedFirst(a.project.asks.get(a.agentId)?.since, b.project.asks.get(b.agentId)?.since) ||
          a.project.place - b.project.place ||
          byId(a, b),
      )
      .slice(0, WATCH_MAX_AGENTS)
      .map((agent) => agent.id),
  );

  const sentProjects = kept.map(({ state, asks, activity, agentIds, id: projectKey, place }) => {
    const { projectId } = state;
    const sent = new Map(
      agentIds.flatMap((agentId) => {
        const id = idOf("agent", projectId, agentId);
        return taken.has(id) ? [[agentId, id] as const] : [];
      }),
    );
    const agents = [...sent].map(([agentId, id]): WatchAgent => {
      const record = Object.hasOwn(state.agents, agentId) ? state.agents[agentId] : undefined;
      const parentId = record?.parentAgentId;
      const helper = record?.kind === "subagent" || parentId !== undefined;
      // Where nothing says which it is, "session" would be a guess said as a fact.
      const own = record !== undefined && SESSIONS.has(record.kind);
      const kind = helper ? "helper" : own ? "session" : "unknown";
      const parent = parentId === undefined ? undefined : sent.get(parentId);
      // Only a recorded start of their own session. When they were first seen is not one.
      const sessionId = helper ? undefined : state.activity[agentId]?.sessionId;
      const session = sessionId === undefined ? undefined : state.sessions[sessionId];
      const startedAt = session?.agentId === agentId ? session.startedAt : undefined;
      const ask = asks.get(agentId);
      // A time that cannot be written is left out. It must not take the rest of the state along.
      const start = startedAt === undefined ? undefined : toMinute(startedAt);
      const needsSince = ask === undefined ? undefined : toSecond(ask.since);
      return {
        id,
        kind,
        activity: activity(agentId),
        ...(parent === undefined ? {} : { parent }),
        ...(start === undefined ? {} : { start }),
        ...(needsSince === undefined ? {} : { needsSince }),
        ...(ask?.heuristic === true ? { possibly: true as const } : {}),
      };
    });
    return {
      id: projectKey,
      name: Object.hasOwn(names.projects, projectId)
        ? names.projects[projectId]
        : `Project ${place + 1}`,
      agents: agents.sort(byId),
      ...(sent.size < agentIds.length ? { more: true as const } : {}),
    };
  });

  // Parsed here too, so that a name that is not allowed stops the whole state.
  return watchStateSchema.parse({
    sessionName: names.session ?? "Session",
    projects: sentProjects,
    ...(kept.length < all.length ? { more: true } : {}),
  });
}
