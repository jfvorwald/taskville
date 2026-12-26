import { createCityStore, selectScopedAgents } from "./city.ts";
import type { ScopedAgent } from "./cityTypes.ts";
import type { Agent, ProjectState } from "./domain.ts";
import { type Identities, type Identity, identify, namedAs } from "./identity.ts";
import { shownName } from "./privacy.ts";

// M11.19: one numbering for the whole page. Cards, rows, headings, lists and notices read it here,
// so that nobody is a second number anywhere, also across a filter, History and back.

const TIME_ZONE = Intl.DateTimeFormat().resolvedOptions().timeZone;
let page: Identities = new Map();

const keyOf = (projectId: string, agentId: string) => JSON.stringify([projectId, agentId]);

/** A project's agents as the city store scopes them. */
export function scopedAgents(state: ProjectState): readonly ScopedAgent[] {
  const city = createCityStore();
  city.getState().addProject(state.projectId, "", false);
  const recent = { status: "unavailable" as const, events: [] };
  city.getState().loadProject(state.projectId, { state, observedAt: null, recent });
  return selectScopedAgents(city.getState());
}

/** Only what a name is made of, so that a heading asks nothing else of a state. */
function namesIn(state: ProjectState): readonly ScopedAgent[] {
  const { projectId } = state;
  return Object.values(state.agents).map((agent) => {
    const sessionId = state.activity?.[agent.id]?.sessionId;
    const session = sessionId === undefined ? undefined : state.sessions?.[sessionId];
    const key = keyOf(projectId, agent.id);
    return { key, projectId, agentId: agent.id, agent, session, tools: [], requests: [] };
  }) as ScopedAgent[];
}

/** Adds `agents` to the page's identities and returns them all. */
export function identifyOnPage(agents: readonly ScopedAgent[], timeZone: string): Identities {
  page = identify(agents, timeZone, page);
  return page;
}

export const identityOnPage = (projectId: string, agentId: string): Identity | undefined =>
  page.get(keyOf(projectId, agentId));

/** Who that is in `state`, numbered now if no card or row has asked yet. */
export function identityIn(state: ProjectState, agentId: string): Identity | undefined {
  const held = identityOnPage(state.projectId, agentId);
  const agent = Object.hasOwn(state.agents, agentId) ? state.agents[agentId] : undefined;
  if (agent === undefined) return held;
  if (held?.name === (shownName(agent.displayName) ?? "Unknown")) return held;
  return identifyOnPage(namesIn(state), TIME_ZONE).get(keyOf(state.projectId, agentId));
}

/** Someone a recording's log names, who may be in no state on the page. */
export function identityOf(
  projectId: string,
  agent: Pick<Agent, "id" | "kind" | "firstSeenAt">,
): Identity {
  const key = keyOf(projectId, agent.id);
  const held = page.get(key);
  if (held !== undefined) return held;
  const scoped = { projectId, agentId: agent.id, key, agent, tools: [], requests: [] };
  return identifyOnPage([scoped as unknown as ScopedAgent], TIME_ZONE).get(key) as Identity;
}

/** Under privacy, where the project is said beside it or is the same all round. */
export const privateName = ({ role, number }: Identity): string => `${role} ${number}`;

/** What a heading calls someone: under privacy their numbers, else their name, and which namesake
 * as their card says it. */
export function headingName(
  state: ProjectState | null,
  agentId: string,
  privacy: boolean,
  plain: string,
): string {
  const identity = state === null ? undefined : identityIn(state, agentId);
  if (privacy) {
    return identity === undefined
      ? "An agent"
      : `Project ${identity.projectNumber} · ${privateName(identity)}`;
  }
  // Those with no recorded name are no namesakes: the heading goes on calling each by its ID.
  if (identity?.suffix === undefined || identity.name === "Unknown") return plain;
  return namedAs(identity);
}

/** The same without the project, for a list within one. */
export function familyName(
  state: ProjectState | null,
  agentId: string,
  privacy: boolean,
  plain: string,
): string {
  if (!privacy) return plain;
  const identity = state === null ? undefined : identityIn(state, agentId);
  return identity === undefined ? "An agent" : privateName(identity);
}
