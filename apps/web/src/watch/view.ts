import {
  type WatchAgent,
  type WatchProject,
  watchNameSchema,
  watchRigSchema,
} from "../../../../packages/protocol/src/index.ts";

// M12.06: what the page takes of one view. The outside is checked first, then each rig alone: the
// check of a name depends on the browser's Unicode version, so an older browser may refuse one the
// relay took, and that must not take the other rigs with it.

/** As many rigs as the relay keeps. */
export const MAX_RIGS = 16;

export interface RigView {
  /** Its place in the view, from 1: what stands for a rig with no name to show. */
  readonly place: number;
  readonly name: string | undefined;
  readonly state: "online" | "offline" | "unreadable";
  readonly lastHeard?: string | undefined;
  readonly sessionName?: string | undefined;
  readonly projects: readonly WatchProject[];
  /** A bound cut its projects or agents. */
  readonly more: boolean;
  /** It cut whole projects: one that is not listed may still be there. */
  readonly projectsCut?: boolean;
}

/** The first of two equal IDs wins. */
function firsts<T extends { id: string }>(all: readonly T[], seen: Set<string>): T[] {
  return all.filter((one) => {
    if (seen.has(one.id)) return false;
    seen.add(one.id);
    return true;
  });
}

/** Whether following the parents of `agent` leads back to it. */
function inCircle(agent: WatchAgent, byId: ReadonlyMap<string, WatchAgent>): boolean {
  const passed = new Set<string>();
  for (let at = agent.parent; at !== undefined && !passed.has(at); at = byId.get(at)?.parent) {
    if (at === agent.id) return true;
    passed.add(at);
  }
  return false;
}

/** A project's agents, without the parents that are not there or go round. */
function parented(agents: readonly WatchAgent[]): WatchAgent[] {
  const byId = new Map(agents.map((agent) => [agent.id, agent]));
  return agents.map((agent) => {
    const { parent, ...alone } = agent;
    return parent === undefined || !byId.has(parent) || inCircle(agent, byId) ? alone : agent;
  });
}

function readRig(value: unknown, place: number): RigView {
  const rig = watchRigSchema.safeParse(value);
  if (!rig.success) {
    const name = watchNameSchema.safeParse((value as { name?: unknown } | null)?.name);
    return { place, name: name.data, state: "unreadable", projects: [], more: false };
  }
  if (!rig.data.online) {
    const { name, lastHeard } = rig.data;
    return { place, name, state: "offline", lastHeard, projects: [], more: false };
  }
  const { name, state } = rig.data;
  const projectIds = new Set<string>();
  const agentIds = new Set<string>();
  const projects = firsts(state.projects, projectIds).map((project) => ({
    ...project,
    agents: parented(firsts(project.agents, agentIds)),
  }));
  const more = state.more === true || state.projects.some((project) => project.more === true);
  const { sessionName, more: projectsCut = false } = state;
  return { place, name, state: "online", sessionName, projects, more, projectsCut };
}

/** The rigs of a view as it came, or nothing where it is not a view at all. */
export function readView(data: string): readonly RigView[] | undefined {
  let view: unknown;
  try {
    view = JSON.parse(data);
  } catch {
    return undefined;
  }
  if (typeof view !== "object" || view === null || Array.isArray(view)) return undefined;
  const { rigs, ...unnamed } = view as { rigs?: unknown };
  if (!Array.isArray(rigs) || rigs.length > MAX_RIGS || Object.keys(unnamed).length > 0) {
    return undefined;
  }
  return rigs.map((rig, at) => readRig(rig, at + 1));
}
