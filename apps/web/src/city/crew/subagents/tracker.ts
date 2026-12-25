import type { Agent } from "../../../data/domain.ts";
import type { AgentView } from "../../agents/types.ts";
import { identityOf } from "../../movement/models.ts";
import { crewLineage, MAX_BOT_GENERATION, splitByGeneration } from "./generation.ts";
import { GAP_MS } from "./helperWalk.ts";
import {
  initialLifecycle,
  type LifecycleState,
  observeSubagent,
  RETURN_MS,
  type SubagentFrame,
  subagentFrame,
  WALK_OUT_MS,
} from "./lifecycle.ts";

// Turns the store's agents into the families the crew layer draws, and remembers when each
// subagent was first seen running and first seen finished (the lifecycle clock). A subagent that
// is already finished the first time it is seen never walks: history is not replayed as a parade.
// While a subagent has an open request its visit stands still. One that finishes while it asks
// leaves all the same, as a closed agent has no body; a request on the walk back stops it.

export interface CrewMember {
  readonly id: string;
  /** 1 for a subagent of the family's parent, 2 for its subagent, and so on. */
  readonly generation: number;
  /** What `agentColors` reads: body color by type, trim color by the parent. */
  readonly view: AgentView;
}

export interface CrewFamily {
  /** The agent the bots walk out of: their immediate parent. */
  readonly parentId: string;
  /** 0 when the parent is not a subagent, otherwise the parent's own generation. */
  readonly parentGeneration: number;
  /** Bots in registration order, including those still leaving after they finished. */
  readonly members: readonly CrewMember[];
  /** Running subagents below this parent's bots that are too deep for a bot of their own. */
  readonly deepCount: number;
  readonly deepIds: readonly string[];
}

export interface CrewTracker {
  /**
   * Observes starts, finishes and open requests (`asking`) at `nowMs` and returns the families to
   * draw.
   */
  sync(agents: readonly Agent[], nowMs: number, asking?: ReadonlySet<string>): CrewFamily[];
  /** The tracked subagent's frame, or undefined when it is not tracked. */
  frame(id: string, nowMs: number): SubagentFrame | undefined;
  /** Its visit stands still for an open request. */
  holds(id: string): boolean;
  /**
   * Says whether the helper drawn at `nowMs` was still behind its place. A finished one that is
   * does not hand over yet: that starts once it has reached the door.
   */
  lag(id: string, behind: boolean, nowMs: number): void;
}

const NO_POSITION = { x: 0, y: 0, z: 0, heading: 0 };
const NOBODY: ReadonlySet<string> = new Set();

function viewOf(agent: Agent, parent: Agent | undefined): AgentView {
  return {
    id: agent.id,
    kind: "subagent",
    activity: "unknown",
    placement: NO_POSITION,
    sourceId: agent.sourceId,
    ...(agent.sourceAgentId === undefined ? {} : { sourceAgentId: agent.sourceAgentId }),
    ...(agent.displayName === undefined ? {} : { displayName: agent.displayName }),
    ...(agent.role === undefined ? {} : { agentType: agent.role }),
    ...(parent === undefined ? {} : { parentIdentity: identityOf(parent) }),
  };
}

interface Tracked {
  readonly member: CrewMember;
  readonly generation: number;
  /** Ancestors from the parent up to the first one that is not a subagent. */
  readonly lineage: readonly string[];
  readonly finished: boolean;
}

export function createCrewTracker(): CrewTracker {
  const states = new Map<string, LifecycleState>();
  // When each open request was first seen: the visit's clock stands there.
  const held = new Map<string, number>();
  // Finished while asking: that request no longer stops them.
  const leaving = new Set<string>();
  // When each helper drawn behind its place was last reported there.
  const late = new Map<string, number>();

  /** The visit of `id`, whose walk home lasts as long as the helper has not arrived. */
  function visit(id: string, nowMs: number): LifecycleState | undefined {
    const state = states.get(id);
    const seen = late.get(id);
    if (state?.finishedAtMs === undefined || seen === undefined) return state;
    // A report older than a gap in the frames is from a tab nobody watched.
    if (nowMs - seen > GAP_MS || nowMs - state.finishedAtMs < RETURN_MS) return state;
    const waiting = { ...state, finishedAtMs: nowMs - RETURN_MS + 1 };
    states.set(id, waiting);
    return waiting;
  }

  /** The visit goes on: what had happened before the request moves along by its length. */
  function resume(state: LifecycleState, since: number, nowMs: number): LifecycleState {
    const { startedAtMs, finishedAtMs } = state;
    const later = nowMs - since;
    return {
      ...(startedAtMs === undefined ? {} : { startedAtMs: startedAtMs + later }),
      ...(finishedAtMs === undefined ? {} : { finishedAtMs: finishedAtMs + later }),
    };
  }

  return {
    sync(agents, nowMs, asking = NOBODY) {
      const byId = new Map(agents.map((a) => [a.id, a]));
      const present = new Set<string>();
      const tracked: Tracked[] = [];

      for (const agent of agents) {
        if (agent.kind !== "subagent" || agent.parentAgentId === undefined) continue;
        // A parent that is not in the store leaves nothing to walk out of: the subagent stays a
        // block agent (`buildModels`), so it is not drawn a second time here.
        if (!byId.has(agent.parentAgentId)) continue;
        const lineage = crewLineage(agent, byId);
        if (lineage === undefined) continue;
        const finished = agent.finishedAt !== undefined;
        const generation = lineage.length;
        // Counted-only descendants have no bot or return animation to retain after finishing.
        if (finished && generation > MAX_BOT_GENERATION) continue;
        let state = visit(agent.id, nowMs);
        const since = held.get(agent.id);
        if (state === undefined) {
          // Never seen running: nothing to walk out or back.
          if (finished) continue;
          // First seen already asking (a reload): it is at its spot, not on the way there.
          const atMs = asking.has(agent.id) ? nowMs - WALK_OUT_MS : nowMs;
          state = observeSubagent(initialLifecycle(), { kind: "started", atMs });
        }
        const finishing = finished && state.finishedAtMs === undefined;
        if (!asking.has(agent.id)) leaving.delete(agent.id);
        else if (finishing) leaving.add(agent.id);
        const stops = asking.has(agent.id) && !leaving.has(agent.id);
        if (!stops && since !== undefined) {
          state = resume(state, since, nowMs);
          held.delete(agent.id);
        }
        if (finished) state = observeSubagent(state, { kind: "finished", atMs: nowMs });
        if (stops && since === undefined) held.set(agent.id, nowMs);
        // Done and faded: dropped, so history never costs a frame. Once dropped, a finished agent
        // is skipped above as one that was never seen running.
        if (subagentFrame(state, held.get(agent.id) ?? nowMs).phase === "gone") continue;
        states.set(agent.id, state);
        present.add(agent.id);

        tracked.push({
          member: {
            id: agent.id,
            generation,
            view: viewOf(agent, byId.get(agent.parentAgentId)),
          },
          generation,
          lineage,
          finished,
        });
      }

      for (const id of [...states.keys()]) {
        if (present.has(id)) continue;
        states.delete(id);
        held.delete(id);
        leaving.delete(id);
        late.delete(id);
      }

      // A family is the bots of one immediate parent. Running subagents below the last bot level
      // are counted on their generation-2 ancestor, the deepest parent that is drawn.
      const families = new Map<
        string,
        { members: CrewMember[]; deepCount: number; deepIds: string[]; parentGeneration: number }
      >();
      const familyOf = (parentId: string, parentGeneration: number) => {
        let family = families.get(parentId);
        if (family === undefined) {
          family = { members: [], deepCount: 0, deepIds: [], parentGeneration };
          families.set(parentId, family);
        }
        return family;
      };
      const { bots, deepCount } = splitByGeneration(tracked);
      for (const t of bots) {
        familyOf(t.lineage[0] as string, t.generation - 1).members.push(t.member);
      }
      if (deepCount > 0) {
        for (const t of tracked) {
          if (t.generation <= MAX_BOT_GENERATION || t.finished) continue;
          const owner = t.lineage[t.generation - MAX_BOT_GENERATION - 1] as string;
          familyOf(owner, MAX_BOT_GENERATION).deepCount++;
          familyOf(owner, MAX_BOT_GENERATION).deepIds.push(t.member.id);
        }
      }
      // Parents first: a family anchored on a bot reads that bot's place from the family above.
      return [...families]
        .map(([parentId, f]) => ({ parentId, ...f }))
        .sort((x, y) => x.parentGeneration - y.parentGeneration);
    },

    frame(id, nowMs) {
      const at = held.get(id) ?? nowMs;
      const state = visit(id, at);
      return state === undefined ? undefined : subagentFrame(state, at);
    },

    holds: (id) => held.has(id),

    lag(id, behind, nowMs) {
      if (behind) late.set(id, nowMs);
      else late.delete(id);
    },
  };
}
