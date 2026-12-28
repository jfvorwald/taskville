// M12.02: a second source of the city, in memory, fed what a watch is sent and nothing else.
// All data is invented.
import { watchEverydayAt } from "../../../../fixtures/moments/index.ts";
import { initialState, type ProjectState } from "../../../../packages/domain/src/reducer/index.ts";
import {
  type WatchActivity,
  type WatchAgent,
  type WatchView,
  watchViewSchema,
} from "../../../../packages/protocol/src/index.ts";
import type { CityStore } from "../../src/data/city.ts";
import { type CitySource, UNTIMED } from "../../src/data/citySource.ts";
import type { CityAudience } from "../../src/data/cityTypes.ts";

const id = (n: number): string => n.toString(16).padStart(16, "0");

/** To the second or the minute, as a rig writes them. */
const toSecond = (at: string): string => `${new Date(at).toISOString().slice(0, 19)}Z`;
const toMinute = (at: string): string => `${new Date(at).toISOString().slice(0, 16)}Z`;

/**
 * The three invented rigs of the approved study, cut down to the safe list. Its moment is moved
 * so that the score is read `now`, which keeps its waits and its starts as long as they were.
 */
export function everydayView(now = Date.now()): WatchView {
  const rigs = watchEverydayAt(30_000);
  const shift = now - Date.parse(rigs[0]?.lastSeenAt ?? "");
  const moved = (at: string) => new Date(Date.parse(at) + shift).toISOString();
  let next = 0;
  return watchViewSchema.parse({
    rigs: rigs.map((rig) => {
      if (rig.status === "offline") {
        return { name: rig.name, online: false, lastHeard: toSecond(moved(rig.lastSeenAt)) };
      }
      const projects = rig.projects.map((project) => {
        const ids = new Map(project.agents.map((a) => [`${a.name} ${a.since}`, id(++next)]));
        const agents = project.agents.map((a): WatchAgent => {
          const parent = a.parent && ids.get(`${a.parent.name} ${a.parent.since}`);
          return {
            id: ids.get(`${a.name} ${a.since}`) as string,
            kind: a.kind,
            activity: a.needsSince === undefined ? a.activity : "needs_you",
            ...(parent === undefined ? {} : { parent }),
            ...(a.kind === "helper" ? {} : { start: toMinute(moved(a.since)) }),
            ...(a.needsSince === undefined ? {} : { needsSince: toSecond(moved(a.needsSince)) }),
          };
        });
        return { id: id(++next), name: project.name, agents };
      });
      const sessionName = rig.name === "Paper Tern" ? "Tern" : "Heron";
      return { name: rig.name, online: true, state: { sessionName, projects } };
    }),
  });
}

/** `view` with the agents `change` answers for told otherwise. */
export function changed(
  view: WatchView,
  change: (agent: WatchAgent) => Partial<WatchAgent> | undefined,
): WatchView {
  return watchViewSchema.parse({
    rigs: view.rigs.map((rig) =>
      rig.online
        ? {
            ...rig,
            state: {
              ...rig.state,
              projects: rig.state.projects.map((project) => ({
                ...project,
                agents: project.agents.map((a) => ({ ...a, ...change(a) })),
              })),
            },
          }
        : rig,
    ),
  });
}

/**
 * One project's agents as the reducer would hold them, saying no more than was sent. What the
 * reducer must have and a watch is not told is left so that nothing is read from it: no
 * connection and no session at work, so nobody is called quiet; no count of anything; no start
 * where none was sent.
 */
function stateOf(
  projectId: string,
  sessionName: string,
  agents: readonly WatchAgent[],
  head: number,
  /** When this page first heard the agent say this word: its own clock, never shown. */
  heard: (agentId: string, word: WatchActivity) => string,
  /** The ID of what this agent asks now. */
  requestId: (agent: WatchAgent) => string,
): ProjectState {
  const state: ProjectState = { ...initialState(projectId), head };
  const records: {
    agents: Record<string, ProjectState["agents"][string]>;
    sessions: Record<string, ProjectState["sessions"][string]>;
    activity: Record<string, ProjectState["activity"][string]>;
    requests: Record<string, ProjectState["requests"][string]>;
    toolCalls: Record<string, ProjectState["toolCalls"][string]>;
  } = { agents: {}, sessions: {}, activity: {}, requests: {}, toolCalls: {} };
  for (const a of agents) {
    const since = heard(a.id, a.activity);
    // Never a session where nothing said it is one.
    const kind = { session: "session", helper: "subagent", unknown: "unknown" } as const;
    const name = { session: sessionName, helper: "Helper", unknown: undefined }[a.kind];
    records.agents[a.id] = {
      id: a.id,
      sourceId: "watch",
      ...(name === undefined ? {} : { displayName: name }),
      kind: kind[a.kind],
      ...(a.parent === undefined ? {} : { parentAgentId: a.parent }),
      registered: true,
      connection: "unknown",
      // Empty is no time: nothing says how long they have been here.
      firstSeenAt: a.start ?? "",
      lastSeenAt: since,
      toolCallCount: 0,
      consecutiveToolFailures: 0,
      ...(a.activity === "failed" ? { lastTurn: "failed" as const } : {}),
    };
    // Presence says these three; the activity of an asker is not known.
    const said =
      a.activity === "working" || a.activity === "needs_you" || a.activity === "failed"
        ? "unknown"
        : a.activity;
    const session = a.start === undefined ? undefined : `session ${a.id}`;
    const activity = { activity: said, heuristic: false, since };
    records.activity[a.id] = {
      agentId: a.id,
      ...activity,
      ...(session === undefined ? {} : { sessionId: session }),
      openSessionCount: session === undefined ? 0 : 1,
    };
    if (session !== undefined && a.start !== undefined) {
      records.sessions[session] = {
        id: session,
        agentId: a.id,
        sourceId: "watch",
        provenance: "live",
        firstSeenAt: a.start,
        startedAt: a.start,
        startSeq: 0,
        activity,
      };
    }
    if (a.activity === "needs_you") {
      const asked = requestId(a);
      records.requests[asked] = {
        id: asked,
        agentId: a.id,
        // What is asked is not told: the plainest of the three, "Answer needed".
        kind: "input",
        answerable: false,
        openedAt: a.needsSince ?? UNTIMED,
        ...(a.possibly === true ? { heuristic: true as const } : {}),
        state: "open",
        late: false,
        mergedRequestIds: [],
      };
    }
    // A rig says `working` of somebody a tool is running for, of no recorded kind.
    if (a.activity === "working") {
      records.toolCalls[`tool ${a.id}`] = {
        id: `tool ${a.id}`,
        agentId: a.id,
        phase: "running",
        filePaths: [],
        evidenceIds: [],
        startSeq: 0,
      };
    }
  }
  return { ...state, ...records };
}

/** A source that holds a view and puts it in the city that starts it. */
export function watchSource(first: WatchView, now: () => number = Date.now) {
  let view = first;
  let store: CityStore | undefined;
  let head = 0;
  const heard = new Map<string, string>();
  /** Who asked in the last view, since when, and under which ID. */
  let asking = new Map<string, { since: string | undefined; id: string }>();
  let requests = 0;
  const audiences: CityAudience[] = [];

  function put(): void {
    if (store === undefined) return;
    head += 1;
    const city = store.getState();
    const kept = new Set<string>();
    const still: typeof asking = new Map();
    for (const rig of view.rigs) {
      // A silent rig has no state: its projects leave, and count for nothing.
      if (!rig.online) continue;
      for (const project of rig.state.projects) {
        // Scoped by the rig: two rigs can hold projects of one ID.
        const projectId = `${rig.name} ${project.id}`;
        kept.add(projectId);
        city.addProject(projectId, project.name, false);
        const at = (agentId: string, word: WatchActivity) => {
          const key = `${projectId} ${agentId} ${word}`;
          const since = heard.get(key) ?? new Date(now()).toISOString();
          heard.set(key, since);
          return since;
        };
        // One ID while one request goes on; another after a gap, or when it was asked later. An
        // earlier time only puts the first one right.
        const requestId = ({ id: agentId, needsSince }: WatchAgent) => {
          const key = `${projectId} ${agentId}`;
          const before = asking.get(key);
          const later =
            before?.since !== undefined && needsSince !== undefined && needsSince > before.since;
          const held = before !== undefined && !later ? before.id : `ask ${agentId} ${++requests}`;
          still.set(key, { since: needsSince ?? before?.since, id: held });
          return held;
        };
        const { sessionName } = rig.state;
        city.loadProject(projectId, {
          state: stateOf(projectId, sessionName, project.agents, head, at, requestId),
          observedAt: null,
          recent: { status: "unavailable", events: [] },
        });
        city.setProjectConnection(projectId, "live");
      }
    }
    for (const projectId of [...store.getState().projects.keys()]) {
      if (!kept.has(projectId)) city.removeProject(projectId);
    }
    asking = still;
    // Only now: a saved filter is let go of where a live stream has no such project.
    city.setStream({ mode: "city", connection: "live", error: null });
  }

  const source: CitySource = {
    start(into, audience) {
      store = into;
      audiences.push(audience);
      into.getState().clear();
      put();
      return {
        stop: () => {
          store = undefined;
        },
        setAudience: (next) => {
          audiences.push(next);
        },
      };
    },
  };

  return {
    source,
    audiences,
    running: () => store !== undefined,
    show(next: WatchView): void {
      view = next;
      put();
    },
  };
}
