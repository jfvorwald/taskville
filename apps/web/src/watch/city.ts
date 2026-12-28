import { initialState, type ProjectState } from "../../../../packages/domain/src/reducer/index.ts";
import type { WatchAgent } from "../../../../packages/protocol/src/index.ts";
import { type Fed, UNTIMED, type Untold } from "../data/citySource.ts";

// M12.06: one project of a rig as the city holds projects, saying no more than was sent. What the
// shape must have and a watch is not told is left so that nothing is read from it: no connection
// and no session at work, so nobody is called quiet; no count of anything; no start where none was
// sent.

/** One agent with what the page adds to what was sent: its own times and IDs. */
export interface Placed {
  readonly agent: WatchAgent;
  /** Scoped by its rig, as is its parent's. */
  readonly id: string;
  readonly parent: string | undefined;
  /** When the word it says last began, by this page's clock. */
  readonly since: string;
  /** The ID of what it asks now. */
  readonly request: string | undefined;
}

export function projectState(
  projectId: string,
  /** What every main session of the rig is called. */
  sessionName: string,
  rig: string,
  agents: readonly Placed[],
  head: number,
): ProjectState {
  const records: {
    agents: Record<string, ProjectState["agents"][string] & Fed>;
    sessions: Record<string, ProjectState["sessions"][string]>;
    activity: Record<string, ProjectState["activity"][string]>;
    requests: Record<string, ProjectState["requests"][string] & Untold>;
    toolCalls: Record<string, ProjectState["toolCalls"][string] & Untold>;
  } = { agents: {}, sessions: {}, activity: {}, requests: {}, toolCalls: {} };
  for (const { agent: a, id, parent, since, request } of agents) {
    // Never a session where nothing said it is one.
    const kind = { session: "session", helper: "subagent", unknown: "unknown" } as const;
    const name = { session: sessionName, helper: "Helper", unknown: undefined }[a.kind];
    records.agents[id] = {
      id,
      sourceId: "watch",
      ...(name === undefined ? {} : { displayName: name }),
      kind: kind[a.kind],
      ...(parent === undefined ? {} : { parentAgentId: parent }),
      rig,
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
    const session = a.start === undefined ? undefined : `session ${id}`;
    const activity = { activity: said, heuristic: false, since };
    records.activity[id] = {
      agentId: id,
      ...activity,
      ...(session === undefined ? {} : { sessionId: session }),
      openSessionCount: session === undefined ? 0 : 1,
    };
    if (session !== undefined && a.start !== undefined) {
      records.sessions[session] = {
        id: session,
        agentId: id,
        sourceId: "watch",
        provenance: "live",
        firstSeenAt: a.start,
        startedAt: a.start,
        startSeq: 0,
        activity,
      };
    }
    if (request !== undefined) {
      records.requests[request] = {
        id: request,
        agentId: id,
        // What is asked is not told: the kind is a stand-in that the mark keeps from being said.
        kind: "input",
        untold: true,
        answerable: false,
        openedAt: a.needsSince ?? UNTIMED,
        ...(a.needsSince === undefined ? {} : { timed: true as const }),
        ...(a.possibly === true ? { heuristic: true as const } : {}),
        state: "open",
        late: false,
        mergedRequestIds: [],
      };
    }
    // A rig says `working` of somebody it sees work, of no recorded kind.
    if (a.activity === "working") {
      records.toolCalls[`tool ${id}`] = {
        id: `tool ${id}`,
        agentId: id,
        phase: "running",
        untold: true,
        filePaths: [],
        evidenceIds: [],
        startSeq: 0,
      };
    }
  }
  return { ...initialState(projectId), head, ...records };
}
