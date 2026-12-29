import { createCityStore, selectScopedAgents } from "./city.ts";
import type { ScopedAgent } from "./cityTypes.ts";
import type { Agent, ProjectState } from "./domain.ts";
import { type Identities, type Identity, identify } from "./identity.ts";
import { shownName } from "./privacy.ts";

// M11.19: one numbering for the whole page. Cards, rows, headings, lists and notices read it here,
// so that nobody is a second number anywhere, also across a filter, History and back.

const TIME_ZONE = Intl.DateTimeFormat().resolvedOptions().timeZone;

/** What the tool behind an agent's source is called. */
export const RUNTIMES: ReadonlyMap<string, string> = new Map([
  ["claude-code", "Claude Code"],
  // Read afterwards from the session's own transcript.
  ["claude-code:transcript", "Claude Code"],
  ["codex", "Codex"],
]);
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

/** A project's agents without a city store: all that a name and one agent's words ask of a state. */
export function plainAgents(state: ProjectState): readonly ScopedAgent[] {
  const { projectId } = state;
  const calls = Object.values(state.toolCalls ?? {});
  const requests = Object.values(state.requests ?? {});
  return Object.values(state.agents).map((agent) => {
    const activity = state.activity?.[agent.id];
    const sessionId = activity?.sessionId;
    const session = sessionId === undefined ? undefined : state.sessions?.[sessionId];
    const tools = calls.filter((call) => call.agentId === agent.id);
    const theirs = requests.filter((one) => one.agentId === agent.id);
    const key = keyOf(projectId, agent.id);
    const scoped = { key, projectId, agentId: agent.id, agent, activity, session, tools };
    return { ...scoped, requests: theirs } as unknown as ScopedAgent;
  });
}

/** Adds `agents` to the page's identities and returns them all. */
export function identifyOnPage(agents: readonly ScopedAgent[], timeZone: string): Identities {
  page = identify(agents, timeZone, page);
  return page;
}

/**
 * Forgets who is not to stay, for a page whose sources give new IDs for as long as it is open
 * (M12.06). Telling namesakes apart is slow among many, and the engine's page does not do this.
 */
export function forgetOnPage(stays: (projectId: string, agentId: string) => boolean): void {
  const left = [...page].filter(([key]) => stays(...(JSON.parse(key) as [string, string])));
  if (left.length !== page.size) page = new Map(left);
}

export const identityOnPage = (projectId: string, agentId: string): Identity | undefined =>
  page.get(keyOf(projectId, agentId));

/** Everyone else on the page who goes by the same name. */
export function namesakesOnPage(projectId: string, agentId: string) {
  const own = keyOf(projectId, agentId);
  const name = page.get(own)?.name;
  return [...page]
    .filter(([key, identity]) => key !== own && identity.name === name)
    .map(([key]) => {
      const [theirProject, theirAgent] = JSON.parse(key) as [string, string];
      return { key, projectId: theirProject, agentId: theirAgent };
    });
}

/** Who that is in `state`, numbered now if no card or row has asked yet. */
export function identityIn(state: ProjectState, agentId: string): Identity | undefined {
  const held = identityOnPage(state.projectId, agentId);
  const agent = Object.hasOwn(state.agents, agentId) ? state.agents[agentId] : undefined;
  if (agent === undefined) return held;
  if (held?.name === (shownName(agent.displayName) ?? "Unknown")) return held;
  return identifyOnPage(plainAgents(state), TIME_ZONE).get(keyOf(state.projectId, agentId));
}

/** Someone a recording's log names, by the name it records; blank where it records none. */
export type Recorded = Pick<Agent, "id" | "kind" | "firstSeenAt"> & { readonly name: string };

const KINDS = { Helper: "subagent", Agent: "unknown", Session: "session" } as const;

/**
 * Who a recording's log names, who may be in no state on the page: numbered and told apart
 * together. Whoever the page knows already stays as it knows them.
 */
export function identitiesOf(projectId: string, recorded: readonly Recorded[]): Identity[] {
  const scoped = recorded.map((one) => {
    const key = keyOf(projectId, one.id);
    const held = page.get(key);
    const agent =
      held === undefined
        ? { ...one, displayName: one.name }
        : { ...one, kind: KINDS[held.role], displayName: held.name };
    return { projectId, agentId: one.id, key, agent, tools: [], requests: [] };
  });
  identifyOnPage(scoped as unknown as ScopedAgent[], TIME_ZONE);
  return scoped.map((one) => page.get(one.key) as Identity);
}

/**
 * The same people told apart by the names the recording gives them, whatever the page calls them.
 * The page's identities and numbers are left as they are.
 */
export function apartByRecordedName(projectId: string, recorded: readonly Recorded[]): Identity[] {
  const scoped = recorded.map((one) => {
    const agent = { ...one, displayName: one.name };
    const key = keyOf(projectId, one.id);
    return { projectId, agentId: one.id, key, agent, tools: [], requests: [] };
  });
  // Whatever sign one of them carries on the page is theirs, and is given to nobody here.
  const carried = scoped.flatMap(({ key }) => {
    const held = page.get(key);
    return [held?.suffix, held?.plain, held?.bare].flatMap((sign) => sign ?? []);
  });
  const apart = identify(scoped as unknown as ScopedAgent[], TIME_ZONE, undefined, carried);
  return scoped.map((one) => apart.get(one.key) as Identity);
}

/** What each person's card calls them, as the city last described everyone. Headings read it. */
let cards: ReadonlyMap<string, string> = new Map();
let said = 0;
const readers = new Set<() => void>();

/** Told by the one that describes everyone, keyed by `ScopedAgent.key`. */
export function tellCardNames(names: ReadonlyMap<string, string>): void {
  if (names.size === cards.size && [...names].every(([key, name]) => cards.get(key) === name))
    return;
  cards = names;
  said += 1;
  for (const reader of [...readers]) reader();
}

export const cardNameOf = (projectId: string, agentId: string): string | undefined =>
  cards.get(keyOf(projectId, agentId));

/** For a heading to render again when a card's name changes. */
export const cardNames = {
  subscribe(reader: () => void): () => void {
    readers.add(reader);
    return () => {
      readers.delete(reader);
    };
  },
  version: (): number => said,
};

/** Under privacy, where the project is said beside it or is the same all round. */
export const privateName = ({ role, number }: Identity): string => `${role} ${number}`;
