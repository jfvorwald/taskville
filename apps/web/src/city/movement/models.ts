import {
  type Agent,
  type Attention,
  type AttentionCounts,
  type ProjectState,
  presenceIndex,
} from "../../data/domain.ts";
import type { AgentCounts } from "../../overlays/host/types.ts";
import { identityKey } from "../agents/identity.ts";
import type { AgentView, AttentionView, Placement } from "../agents/types.ts";
import { troubleDetail } from "../attention/detail.ts";
import type { AgentBreak } from "../breaks/types.ts";
import { crewLineage } from "../crew/subagents/generation.ts";
import { type ActivityAreaTable, areaFor } from "./areas.ts";
import type { BreakDestination, NavIntent, RestState } from "./navigator.ts";

// The glue between the M3.02 store and the city: domain agents, activity and attention become
// M3.05 `AgentView`s (what the bots and labels show) and navigation intents (where they go).
// Labels read the recorded state straight from here, so they change the instant an event lands.

/** The domain's per-agent activity record (not re-exported by `data/domain.ts`). */
export type AgentActivity = NonNullable<ProjectState["activity"][string]>;

export interface ModelInput {
  readonly agents: readonly Agent[];
  readonly tasks?: ProjectState["tasks"];
  readonly teams?: ProjectState["teams"];
  /** `ProjectState.activity`, keyed by agent id. */
  readonly activity: Readonly<Record<string, AgentActivity | undefined>>;
  /** `ProjectState.sessions` and `toolCalls`: who has left, and who is running a tool. */
  readonly sessions?: ProjectState["sessions"];
  readonly toolCalls?: ProjectState["toolCalls"];
  /** Most urgent first (the store's order). */
  readonly attention: readonly Attention[];
  /** M9.08: who is on break (`useBreakPlan`), and where each break stands. Absent: no breaks. */
  readonly breaks?: ReadonlyMap<string, AgentBreak>;
  readonly breakSpots?: ReadonlyMap<string, BreakDestination>;
}

/** `activityHeuristic`: the activity the body acts out was inferred, not reported. */
export type CityAgentView = AgentView & { readonly activityHeuristic?: boolean };

export interface Models {
  readonly views: CityAgentView[];
  /** Views of the subagents the crew layer draws: not drawn as block agents, still listed. */
  readonly crew: CityAgentView[];
  readonly intents: NavIntent[];
  /** Agents that left with a decision still open: no body and no intent, still listed. */
  readonly closed: Pick<Models, "views" | "crew">;
}

const MAX_DEPTH = 8;

/** A closed agent has no body, so it has no place in the city. */
const NOWHERE: Placement = Object.freeze({ x: 0, y: 0, z: 0, heading: 0 });

function attentionView(
  record: Attention | undefined,
  breakActivity?: AgentBreak["activity"],
): AttentionView | undefined {
  if (record === undefined) return undefined;
  const detail = troubleDetail(record);
  const sinceMs = Date.parse(record.since);
  return {
    level: record.level,
    kind: record.kind,
    heuristic: record.heuristic,
    ...(Number.isNaN(sinceMs) ? {} : { sinceMs }),
    ...(detail === undefined ? {} : { detail: detail.text }),
    ...(breakActivity === undefined || record.level !== "waiting" ? {} : { breakActivity }),
  };
}

export function identityOf(agent: Agent): string {
  return identityKey({
    id: agent.id,
    kind: agent.kind,
    activity: "unknown",
    placement: { x: 0, y: 0, z: 0, heading: 0 },
    ...(agent.displayName === undefined ? {} : { displayName: agent.displayName }),
    ...(agent.teamId === undefined ? {} : { teamId: agent.teamId }),
    ...(agent.sourceAgentId === undefined
      ? {}
      : { sourceId: agent.sourceId, sourceAgentId: agent.sourceAgentId }),
  });
}

/**
 * Views and intents for every agent that has not closed, in the store's order. Closed agents are
 * left out, so navigation walks them out; one with an open decision is in `closed`. A subagent
 * with a known parent gets an intent but no view: the crew layer (`crew/subagents`) is its only
 * drawing, and its view goes in `crew` so the agent list can still name it. `placementFor` must
 * return the same object for an id every time: navigation mutates it in place and the bots read
 * it each frame.
 */
export function buildModels(
  input: ModelInput,
  table: ActivityAreaTable,
  placementFor: (id: string) => Placement,
): Models {
  const byId = new Map(input.agents.map((a) => [a.id, a]));
  const firstAttention = new Map<string, Attention>();
  for (const record of input.attention) {
    if (!firstAttention.has(record.agentId)) firstAttention.set(record.agentId, record);
  }
  const depthOf = (agent: Agent): number => {
    let depth = 0;
    let parentId = agent.parentAgentId;
    const seen = new Set([agent.id]);
    while (parentId !== undefined && !seen.has(parentId) && depth < MAX_DEPTH) {
      seen.add(parentId);
      depth++;
      parentId = byId.get(parentId)?.parentAgentId;
    }
    return depth;
  };

  // One pass over sessions and tool calls, not one per agent. The city takes open requests from
  // `attention` (strict attribution drops inferred ones), so they are not passed here.
  const index = presenceIndex({
    agents: Object.fromEntries(byId),
    activity: input.activity,
    sessions: input.sessions,
    toolCalls: input.toolCalls,
  });

  const views: CityAgentView[] = [];
  const crew: CityAgentView[] = [];
  const intents: NavIntent[] = [];
  const closed: Models["closed"] = { views: [], crew: [] };
  for (const agent of input.agents) {
    const record = firstAttention.get(agent.id);
    const left = index.isClosed(agent.id);
    if (left && record?.level !== "needs_you") continue;
    const activity = input.activity[agent.id]?.activity ?? "unknown";
    const attention = attentionView(record, input.breaks?.get(agent.id)?.activity);
    const parent = agent.parentAgentId === undefined ? undefined : byId.get(agent.parentAgentId);
    // Only observed work rests as working (M11.06), and an open request stops the work loop.
    const doing = index.presence(agent.id);
    const agentType = agent.kind === "subagent" ? agent.role : undefined;
    // A subagent whose parent is known is drawn by the crew layer (M5.02), so it has an intent
    // but no block-agent view. One without a recorded parent has no door to walk out of and
    // stays a block agent.
    const view: CityAgentView = {
      id: agent.id,
      kind: agent.kind,
      activity,
      atWork: doing === "working" && record?.level !== "needs_you",
      ...(input.activity[agent.id]?.heuristic === true ? { activityHeuristic: true } : {}),
      depth: depthOf(agent),
      placement: left ? NOWHERE : placementFor(agent.id),
      ...(agent.displayName === undefined ? {} : { displayName: agent.displayName }),
      sourceId: agent.sourceId,
      ...(agent.sourceAgentId === undefined ? {} : { sourceAgentId: agent.sourceAgentId }),
      ...(agentType === undefined ? {} : { agentType }),
      ...(parent === undefined ? {} : { parentIdentity: identityOf(parent) }),
      ...(agent.teamId === undefined ? {} : { teamId: agent.teamId }),
      ...(attention === undefined ? {} : { attention }),
    };
    const into = left ? closed : { views, crew };
    if (agent.kind !== "subagent" || parent === undefined || crewLineage(agent, byId) === undefined)
      into.views.push(view);
    else into.crew.push(view);
    if (left) continue;
    const rest: RestState =
      record?.level === "waiting" || doing === "waiting"
        ? "waiting"
        : doing === "working"
          ? "working"
          : "idle";
    const team =
      agent.teamId !== undefined &&
      input.teams !== undefined &&
      Object.hasOwn(input.teams, agent.teamId)
        ? input.teams[agent.teamId]
        : undefined;
    const area = areaFor(table, { activity, agentType, kind: agent.kind });
    // The area came from an inferred activity, not from a team or a role.
    const dispatched = agent.kind === "lead" && team !== undefined && team.endedAt === undefined;
    const byRole = areaFor(table, { activity: "unknown", agentType, kind: agent.kind }) !== null;
    const guessed = !dispatched && !byRole && input.activity[agent.id]?.heuristic === true;
    intents.push({
      id: agent.id,
      area: dispatched ? "dispatch" : area,
      ...(guessed ? { guessed } : {}),
      ...(agent.kind === "teammate" && agent.teamId !== undefined && area === null
        ? { initialArea: "dispatch" as const }
        : {}),
      hold: record?.level === "needs_you",
      rest,
      ...(input.breakSpots?.get(agent.id) === undefined
        ? {}
        : { breakSpot: input.breakSpots.get(agent.id) as BreakDestination }),
      ...(agent.parentAgentId === undefined ? {} : { parentId: agent.parentAgentId }),
    });
  }
  return { views, crew, intents, closed };
}

/**
 * One row per agent in the agent list. A closed agent's open decision replaces the row of its
 * departing body; the crew layer's "Completed; ..." row stands while its bot is still drawn.
 */
export function listEntries<E extends { readonly id: string }>(
  drawn: readonly E[],
  crew: readonly E[],
  decisions: readonly E[],
): E[] {
  const kept = new Set(crew.map((e) => e.id));
  const added = decisions.filter((e) => !kept.has(e.id));
  const replaced = new Set(added.map((e) => e.id));
  return [...drawn.filter((e) => !replaced.has(e.id)), ...crew, ...added];
}

/**
 * Header counts: agents at work (`taskville status` counts `active` alike), and agents waiting on
 * the user.
 */
export function agentCounts(state: ProjectState | null, counts: AttentionCounts): AgentCounts {
  let active = 0;
  if (state !== null) {
    const index = presenceIndex(state);
    for (const id of Object.keys(state.agents)) if (index.presence(id) === "working") active++;
  }
  return { active, needsYou: counts.needsYou };
}
