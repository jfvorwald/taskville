import type { Words } from "../city/agents/label.ts";
import type { Surface } from "../data/capabilities.ts";
import type { ScopedAgent } from "../data/cityTypes.ts";
import {
  type Description,
  describeAgent,
  type Painted,
  paceDescription,
} from "../data/describe.ts";
import {
  type Attention,
  compareTimestamps,
  isOpenRequest,
  type PendingRequest,
  type ProjectState,
  type StoredEnvelope,
} from "../data/domain.ts";
import {
  identifyOnPage,
  identityIn,
  identityOnPage,
  plainAgents,
  privateName,
  scopedAgents,
} from "../data/naming.ts";
import type { DataStore } from "../data/store.ts";
import { getSettingsStore, type SettingsStore } from "../overlays/settings/store.ts";

// M11.13: the one place the city's words are built. The labels, the agent list and what a screen
// reader hears all read the label rows, and those say these.

/** One project as a store holds it. */
export interface DescribedProject {
  readonly projectId: string;
  readonly name?: string;
  /** Whether it is the engine's own project for what belongs nowhere else. */
  readonly builtin?: boolean;
  readonly state: ProjectState;
  readonly attention: readonly Attention[];
  /** The recent events, where the store keeps them: they hold why a turn failed. */
  readonly events?: readonly StoredEnvelope[];
  /** Whether those could be read; absent where nothing is asked of them. */
  readonly recent?: "loading" | "read" | "unavailable";
  /** The ID an agent is labelled under, where that is not its own. */
  readonly labelId?: (agentId: string) => string;
}

/** The projects in view. The same objects while nothing in them changed. */
export type ProjectsSource = (() => readonly DescribedProject[]) & {
  /** Tells of a change that no store the city draws from shows, such as recent events read late. */
  readonly subscribe?: (changed: () => void) => () => void;
};

/** What one project's store holds: the ordinary view, and a recording. */
export function storeProjects(store: DataStore): ProjectsSource {
  let held: readonly DescribedProject[] = [];
  return () => {
    const { state, attention } = store.getState();
    if (state === null) return [];
    if (held[0]?.state !== state || held[0].attention !== attention) {
      held = [{ projectId: state.projectId, state, attention }];
    }
    return held;
  };
}

/** When the agent's latest request opened, answered or not. */
const lastAskedAt = (agentId: string, requests: readonly PendingRequest[]): string | undefined =>
  requests
    .filter((request) => request.agentId === agentId)
    .map((request) => request.openedAt)
    .sort(compareTimestamps)
    .at(-1);

/** What one agent is described from, on their card and in a heading alike: the requests still
 * open that count. One that is resolved says only when they last asked. */
function describedFrom(agent: ScopedAgent, counted: readonly PendingRequest[]) {
  const requests = agent.requests.filter((one) => isOpenRequest(one) && counted.includes(one));
  const askedAt = lastAskedAt(agent.agentId, counted);
  return {
    agent: { ...agent, requests },
    ...(askedAt === undefined ? {} : { asked: { askedAt } }),
  };
}

/** Why the agent's failed turn failed, if its event is at hand. */
function failureOf(project: DescribedProject, { agentId, agent }: ScopedAgent): string | undefined {
  const failed = project.events?.findLast(
    (event) =>
      event.type === "session.turn_failed" &&
      event.agentId === agentId &&
      event.occurredAt === agent.lastTurnAt,
  );
  return failed?.type === "session.turn_failed" ? failed.payload.reason?.text : undefined;
}

/** What the card of one agent calls them: the same name and, by what its line quotes, the same
 * sign for which namesake. */
function cardName(state: ProjectState, agentId: string, surface: Surface): string | undefined {
  const scoped = plainAgents(state).find((one) => one.agentId === agentId);
  if (scoped === undefined) return undefined;
  const strict = getSettingsStore().getSnapshot().strictAttribution;
  const requests = Object.values(state.requests ?? {}).filter(
    (request) => !(strict && request.heuristic === true),
  );
  const from = describedFrom(scoped, requests);
  const identity = identityOnPage(state.projectId, agentId);
  return describeAgent(from.agent, {
    now: Date.now(),
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    privacy: false,
    surface,
    identities: new Map(identity === undefined ? [] : [[scoped.key, identity]]),
    sessions: Object.values(state.sessions ?? {}).filter((one) => one.agentId === agentId),
    ...from.asked,
  }).name;
}

/** What a heading calls someone: under privacy their numbers, else what their card says, with a
 * name the card cuts short kept whole. */
export function headingName(
  state: ProjectState | null,
  agentId: string,
  privacy: boolean,
  plain: string,
  surface: Surface,
): string {
  const identity = state === null ? undefined : identityIn(state, agentId);
  if (privacy) {
    return identity === undefined
      ? "An agent"
      : `Project ${identity.projectNumber} · ${privateName(identity)}`;
  }
  // Someone the state does not hold is called by their ID by some callers: that is no name.
  if (state === null || identity === undefined) return plain === agentId ? "Unknown" : plain;
  const unnamed = identity.name === "Unknown";
  if (!unnamed && identity.suffix === undefined) return plain;
  const card = cardName(state, agentId, surface);
  if (card === undefined) return plain;
  return unnamed ? card : `${plain}${card.slice(identity.name.length)}`;
}

/** The same without the project, for a list within one. */
export function familyName(
  state: ProjectState | null,
  agentId: string,
  privacy: boolean,
  plain: string,
  surface: Surface,
): string {
  const identity = state === null ? undefined : identityIn(state, agentId);
  if (privacy) return identity === undefined ? "An agent" : privateName(identity);
  // One with no name is called what their card says, not the start of their ID.
  if (state === null || identity?.name !== "Unknown") return plain;
  return cardName(state, agentId, surface) ?? plain;
}

export interface AgentWordsOptions {
  readonly read: ProjectsSource;
  /** The store's clock, for what a description says about time. */
  readonly now: () => number;
  /** Called when a sentence held back by the 650 ms rule is due. */
  readonly repaint: () => void;
  /** What the page is: a watch is given no recorded text. */
  readonly surface: Surface;
  readonly settings?: SettingsStore;
  readonly timeZone?: string;
}

export function createAgentWords({
  read,
  now,
  repaint,
  surface,
  settings = getSettingsStore(),
  timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone,
}: AgentWordsOptions) {
  const agentsOf = new WeakMap<ProjectState, readonly ScopedAgent[]>();
  let inputs: readonly unknown[] = [];
  let described = new Map<string, Description>();
  let painted = new Map<string, Painted>();
  let timer: ReturnType<typeof setTimeout> | undefined;

  function describeAll(
    projects: readonly DescribedProject[],
    privacy: boolean,
    strict: boolean,
  ): Map<string, Description> {
    const parts = projects.map((project) => {
      let agents = agentsOf.get(project.state);
      if (agents === undefined) {
        agents = scopedAgents(project.state);
        agentsOf.set(project.state, agents);
      }
      return { project, agents };
    });
    // Every local agent, before anything is filtered; earlier suffixes stay.
    const identities = identifyOnPage(
      parts.flatMap((part) => part.agents),
      timeZone,
    );
    const next = new Map<string, Description>();
    // A file is told apart from every other in view, whichever project it is in.
    const knownPaths = parts.flatMap(({ agents }) =>
      agents.flatMap((a) => a.tools.flatMap((call) => call.filePaths)),
    );
    const at = now();
    // Strict attribution takes a guessed request away before it gets words (M5.13).
    const counts = (request: { readonly heuristic?: boolean }) =>
      !(strict && request.heuristic === true);
    for (const { project, agents } of parts) {
      const requests = Object.values(project.state.requests).filter(counts);
      const sessions = Object.values(project.state.sessions);
      for (const agent of agents) {
        const failureReason = failureOf(project, agent);
        const from = describedFrom(agent, requests);
        const description = describeAgent(from.agent, {
          now: at,
          timeZone,
          privacy,
          surface,
          identities,
          knownPaths,
          attention: project.attention,
          sessions: sessions.filter((session) => session.agentId === agent.agentId),
          ...(project.name === undefined ? {} : { projectName: project.name }),
          ...from.asked,
          ...(failureReason === undefined ? {} : { failureReason }),
        });
        next.set(project.labelId?.(agent.agentId) ?? agent.agentId, description);
      }
    }
    return next;
  }

  function dispose(): void {
    clearTimeout(timer);
    timer = undefined;
  }

  return {
    dispose,

    /** The words for the labels about to be published. */
    words(): Words {
      const { privacyMode, strictAttribution } = settings.getSnapshot();
      const projects = read();
      const now = [privacyMode, strictAttribution, ...projects];
      if (now.length !== inputs.length || now.some((input, i) => input !== inputs[i])) {
        inputs = now;
        described = describeAll(projects, privacyMode, strictAttribution);
      }
      const clock = Date.now();
      const shown = new Map<string, Painted>();
      let due: number | undefined;
      for (const [id, next] of described) {
        const sentence = paceDescription(painted.get(id), next, clock);
        shown.set(id, sentence);
        if (sentence.dueAt !== undefined) due = Math.min(due ?? sentence.dueAt, sentence.dueAt);
      }
      painted = shown;
      dispose();
      if (due !== undefined) timer = setTimeout(repaint, due - clock);
      return { privacy: privacyMode, of: (id) => shown.get(id)?.description };
    },
  };
}
