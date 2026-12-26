import type { MovementLabel } from "../../city/movement/labels.ts";
import { type ViewerContext, viewerCapabilities } from "../../data/capabilities.ts";
import { createCityStore, selectScopedAgents } from "../../data/city.ts";
import type { ScopedAgent } from "../../data/cityTypes.ts";
import {
  type Description,
  type DescriptionState,
  describeAgent,
  PAINT_MS,
} from "../../data/describe.ts";
import { compareTimestamps, type PendingRequest, type ProjectState } from "../../data/domain.ts";
import { type Identities, identify } from "../../data/identity.ts";
import type { DescribedProject } from "../../wiring/agentWords.ts";
import { isSessionOnlyTool } from "../action-card/sessionPreview.ts";
import { holding, recordOf } from "../action-card/target.ts";

// M11.18: what each card says. The name, the sentence, the walk and the parent are the label
// rows' own words; the rest comes from the same presenter (`describeAgent`). No words are made
// here but the invitation on a request, which the design spells out.

const requestKey = (projectId: string, requestId: string): string =>
  `request:${JSON.stringify([projectId, requestId])}`;

export interface CardRequest {
  readonly id: string;
  /** Kept for as long as the request is open (design "Size, density and access"). */
  readonly number: number;
  /**
   * Its own mark for as long as it is open, under whatever ID, and never given to another. After it
   * stand those of requests on cards of their own that turned out to be this one.
   */
  readonly marks: string;
  readonly openedAt: string;
  /** Where it can be answered, as an invitation. Never an answer in itself. */
  readonly offer?: string;
}

export interface Card {
  /**
   * Stable for the person, or for the request. A source chooses its own IDs, so each kind has a
   * prefix of its own (`agent:`, `request:`, and `count:` for a waiting line's number).
   */
  readonly key: string;
  /** The label row this card is of, which is also who it points at. */
  readonly agentId: string;
  readonly projectId?: string;
  readonly name: string;
  /** The time that tells namesakes apart, set off from the name. */
  readonly time?: string;
  readonly project?: string;
  readonly action: string;
  /** What `action` answers to, said but not shown: an amber card is itself the need. */
  readonly need?: string;
  readonly second: readonly string[];
  readonly stopped?: string;
  readonly onBreak: boolean;
  readonly onTheWay: boolean;
  readonly urgent: boolean;
  readonly state: MovementLabel["state"];
  readonly request?: CardRequest;
}

export interface ModelInput {
  readonly rows: readonly MovementLabel[];
  readonly projects: readonly DescribedProject[];
  readonly selectedId: string | null;
  readonly privacy: boolean;
  readonly strict: boolean;
  /** A recording invites nothing. */
  readonly history: boolean;
  /** What the review card asks before it offers anything. */
  readonly paired: boolean;
  readonly connectionOf: (projectId: string) => ViewerContext["connection"];
  readonly now: number;
  readonly timeZone: string;
}

const RUNTIMES: ReadonlyMap<string, string> = new Map([
  ["claude-code", "Claude Code"],
  ["codex", "Codex"],
]);

/** Work, then trouble, then the rest. */
const RANK: Record<DescriptionState, number> = {
  needs_you: 0,
  working: 2,
  last: 2,
  failed: 3,
  trouble: 3,
  waiting: 4,
  idle: 4,
  unknown: 4,
  finished: 4,
};

/** A project's agents as the city store scopes them. */
export function scopedAgents(state: ProjectState): readonly ScopedAgent[] {
  const city = createCityStore();
  city.getState().addProject(state.projectId, "", false);
  const recent = { status: "unavailable" as const, events: [] };
  city.getState().loadProject(state.projectId, { state, observedAt: null, recent });
  return selectScopedAgents(city.getState());
}

const TIME = /^(.+?) (\d{2}:\d{2}(?::\d{2})?)$/u;

/** The review card's own rules: an offer is made only for what it would let the viewer do. */
function offerFor(
  request: PendingRequest,
  { agent, project }: Pick<Person, "agent" | "project">,
  { privacy, history, paired, connectionOf }: ModelInput,
): string | undefined {
  const caps = viewerCapabilities({
    surface: "browser",
    mode: history ? "history" : "live",
    paired,
    connection: connectionOf(project.projectId),
    privacy,
  });
  if (!caps.openSessions) return undefined;
  const { kind, answerable, toolName, sessionId } = request;
  const review =
    caps.answerRequests &&
    kind === "permission" &&
    answerable === true &&
    toolName !== undefined &&
    sessionId !== undefined &&
    !isSessionOnlyTool(toolName);
  if (review) return "Review here · Open session";
  if (agent.agent.sourceId === "codex") return "Answer in terminal";
  return sessionId === undefined ? undefined : "Open session only";
}

/** What an open request keeps. */
type Held = Pick<CardRequest, "number" | "marks">;

/** How many marks this page has given. */
let given = 0;

export interface KeptNumbers {
  readonly live: Map<string, Held>;
  readonly history: Map<string, Held>;
}

interface Person {
  readonly agent: ScopedAgent;
  readonly project: DescribedProject;
  readonly description: Description;
  readonly inWords: (agent: ScopedAgent) => Description;
}

/** The lines under a card's sentence, and the row they were put under. */
interface Under {
  readonly status: string;
  readonly lines: readonly string[];
  /** The clock when they last changed. */
  readonly at: number;
}

const quotes = (line: string) => line.includes("“");

/** `lines` without any quoted one beyond the first, counting one already `above` them. */
function oneQuoted(above: readonly string[], lines: readonly string[]): string[] {
  let quoted = above.some(quotes);
  return lines.filter((line) => {
    if (!quotes(line)) return true;
    if (quoted) return false;
    quoted = true;
    return true;
  });
}

/**
 * The sentence of one request. `painted` is what is said of it now, perhaps after the walk that
 * the request stopped; a known input then stands alone, with the walk under it.
 */
function requestSentence(
  painted: string,
  { line, input }: Description,
): Pick<Card, "action" | "need" | "second"> {
  if (input === undefined || !painted.endsWith(line)) return { action: painted, second: [] };
  const walk = painted.slice(0, -line.length).replace(/ · $/u, "");
  return {
    action: input,
    need: line.slice(0, -input.length).replace(/ · $/u, ""),
    second: walk === "" ? [] : [walk],
  };
}

/** Whether two lists hold the very same things. */
const same = (a: readonly unknown[], b: readonly unknown[]): boolean =>
  a.length === b.length && a.every((one, i) => one === b[i]);

/** The marks of the requests among these cards, for the button that stands for them. */
export const marksOf = (cards: readonly Card[]): string =>
  cards.flatMap((card) => card.request?.marks ?? []).join(" ");

/**
 * `numbers` holds each open request's number, so that a caller can keep it for longer than the
 * cards: one map for the live view and one for a recording, which opens requests of its own.
 */
export function createCardModel(kept = { live: new Map(), history: new Map() } as KeptNumbers) {
  const agentsOf = new WeakMap<ProjectState, readonly ScopedAgent[]>();
  let identities: Identities | undefined;
  let identified: readonly unknown[] = [];
  let builtFrom: readonly unknown[] = [];
  let built: Card[] = [];
  let under = new Map<string, Under>();
  /** When a line held under a sentence may change. */
  let dueAt = Number.POSITIVE_INFINITY;

  /** Everyone the projects hold, by label ID. */
  function people(input: ModelInput): Map<string, Person> {
    const parts = input.projects.map((project) => {
      let agents = agentsOf.get(project.state);
      if (agents === undefined) {
        agents = scopedAgents(project.state);
        agentsOf.set(project.state, agents);
      }
      return { project, agents };
    });
    // Telling namesakes apart is slow, and changes only when somebody comes, goes or changes.
    const of = [input.timeZone, ...parts.map((part) => part.agents)];
    if (identities === undefined || !same(of, identified)) {
      identified = of;
      identities = identify(
        parts.flatMap((part) => part.agents),
        input.timeZone,
        identities,
      );
    }
    const knownPaths = parts.flatMap(({ agents }) =>
      agents.flatMap((a) => a.tools.flatMap((call) => call.filePaths)),
    );
    const found = new Map<string, Person>();
    for (const { project, agents } of parts) {
      // A state still loading may hold none yet.
      const sessions = Object.values(project.state.sessions ?? {});
      for (const agent of agents) {
        const requests = agent.requests.filter((r) => !(input.strict && r.heuristic === true));
        const inWords = (one: ScopedAgent) =>
          describeAgent(one, {
            now: input.now,
            timeZone: input.timeZone,
            privacy: input.privacy,
            identities: identities as Identities,
            knownPaths,
            attention: project.attention,
            sessions: sessions.filter((session) => session.agentId === one.agentId),
            ...(project.name === undefined ? {} : { projectName: project.name }),
          });
        const own = { ...agent, requests };
        found.set(project.labelId?.(agent.agentId) ?? agent.agentId, {
          agent: own,
          project,
          description: inWords(own),
          inWords,
        });
      }
    }
    return found;
  }

  /**
   * The key under which a numbered request is open now: its own, or that of the record it was
   * folded into. Null where its project's record says it is open no more, and undefined where
   * that project is not shown, which says nothing.
   */
  function openAs(key: string, projects: ModelInput["projects"]): string | null | undefined {
    const [projectId, asked] = JSON.parse(key.slice("request:".length)) as [string, string];
    const requests = projects.find((project) => project.projectId === projectId)?.state.requests;
    if (requests === undefined) return undefined;
    const id = holding(requests, asked);
    return recordOf(requests, id)?.state === "open" ? requestKey(projectId, id) : null;
  }

  /**
   * The lowest free number for each new request, oldest first; open ones keep theirs. A
   * `recording` is of one project alone, and keeps nothing for another.
   */
  function number(
    numbers: Map<string, Held>,
    keys: readonly string[],
    projects: ModelInput["projects"],
    recording: boolean,
  ): void {
    const open = new Set(keys);
    for (const [key, held] of [...numbers]) {
      if (open.has(key)) continue;
      const as = openAs(key, projects);
      if (as === key || (as === undefined && !recording)) continue;
      numbers.delete(key);
      // A notice that became the bridge's request is the same prompt, under the same number.
      if (typeof as !== "string") continue;
      const into = numbers.get(as);
      numbers.set(as, into ? { ...into, marks: `${into.marks} ${held.marks}` } : held);
    }
    const taken = new Set([...numbers.values()].map((held) => held.number));
    let next = 1;
    for (const key of keys) {
      if (numbers.has(key)) continue;
      while (taken.has(next)) next++;
      given += 1;
      numbers.set(key, { number: next, marks: String(given) });
      taken.add(next);
    }
  }

  function build(input: ModelInput): Card[] {
    const known = people(input);
    dueAt = Number.POSITIVE_INFINITY;
    const painted = new Map<string, Under>();
    const requests: { card: Omit<Card, "request">; request: Omit<CardRequest, keyof Held> }[] = [];
    const others: { card: Card; rank: number }[] = [];

    for (const row of input.rows) {
      const person = known.get(row.id);
      const description = person?.description;
      const split = TIME.exec(row.name);
      const context = description?.context;
      const tail = context === undefined ? undefined : ` · ${context}`;
      const quoted = tail !== undefined && row.status.endsWith(tail);
      const runtime = RUNTIMES.get(person?.agent.agent.sourceId ?? "");
      const command = description?.command;
      const action = quoted ? row.status.slice(0, -(tail as string).length) : row.status;
      // The row is painted at most every 650 ms. What goes under its sentence waits for it, and
      // changes no faster.
      const held = under.get(row.id);
      const sameRow = held?.status === row.status;
      const line = description?.line;
      const inStep = line !== undefined && (action === line || action.endsWith(` · ${line}`));
      const fresh = [
        row.parent,
        quoted ? context : undefined,
        row.parent !== undefined
          ? undefined
          : command !== undefined
            ? [runtime, command].filter((part) => part !== undefined).join(" · ")
            : runtime === "Codex"
              ? runtime
              : undefined,
      ].filter((text) => text !== undefined);
      const next = inStep
        ? fresh
        : sameRow && held !== undefined
          ? held.lines
          : row.parent === undefined
            ? []
            : [row.parent];
      const unchanged =
        held !== undefined &&
        next.length === held.lines.length &&
        next.every((text, i) => text === held.lines[i]);
      const kept =
        held !== undefined && sameRow && (unchanged || input.now - held.at < PAINT_MS)
          ? held
          : { status: row.status, lines: next, at: input.now };
      // A privacy change waits for nothing.
      const lines = input.privacy ? fresh : kept.lines;
      if (!input.privacy && kept === held && inStep && kept.lines.join() !== next.join()) {
        dueAt = Math.min(dueAt, kept.at + PAINT_MS);
      }
      painted.set(row.id, kept);
      const second = oneQuoted([row.name, action], lines);
      const card: Card = {
        key: `agent:${row.id}`,
        agentId: row.id,
        ...(person === undefined ? {} : { projectId: person.project.projectId }),
        name: split?.[1] ?? row.name,
        ...(split?.[2] === undefined ? {} : { time: split[2] }),
        ...(description?.project === undefined ? {} : { project: description.project }),
        action,
        second,
        ...(row.stopped === undefined ? {} : { stopped: row.stopped }),
        onBreak: row.onBreak === true,
        onTheWay: row.onTheWay,
        urgent: row.urgent,
        state: row.state,
      };
      const asking = person?.agent.requests ?? [];
      if (person === undefined || asking.length === 0) {
        const rank = row.id === input.selectedId ? 1 : RANK[description?.state ?? "unknown"];
        others.push({ card, rank });
        continue;
      }
      for (const request of asking) {
        const offer = offerFor(request, person, input);
        // The first is what the row says, with the 650 ms rule and the walk.
        const own =
          asking.length === 1
            ? undefined
            : person.inWords({ ...person.agent, requests: [request] });
        requests.push({
          card: {
            ...card,
            key: requestKey(person.project.projectId, request.id),
            ...requestSentence(own?.line ?? card.action, own ?? person.description),
            urgent: true,
          },
          request: {
            id: request.id,
            openedAt: request.openedAt,
            ...(offer === undefined ? {} : { offer }),
          },
        });
      }
    }

    under = painted;
    requests.sort(
      (a, b) =>
        compareTimestamps(a.request.openedAt, b.request.openedAt) ||
        (a.card.key < b.card.key ? -1 : 1),
    );
    const numbers = input.history ? kept.history : kept.live;
    number(
      numbers,
      requests.map(({ card }) => card.key),
      input.projects,
      input.history,
    );
    others.sort((a, b) => a.rank - b.rank || (a.card.key < b.card.key ? -1 : 1));
    return [
      ...requests.map(({ card, request }) => ({
        ...card,
        request: { ...request, ...(numbers.get(card.key) as Held) },
      })),
      ...others.map(({ card }) => card),
    ];
  }

  /**
   * Every card there should be, best first. The cards are asked for often, so the same list is
   * given back until the news or a choice has changed, or a held line is due.
   */
  function cards(input: ModelInput): Card[] {
    const from = [
      input.rows,
      input.selectedId,
      input.privacy,
      input.strict,
      input.history,
      input.timeZone,
      input.paired,
      // What is said in words moves by the minute at its finest: how long somebody is quiet.
      Math.floor(input.now / 10_000),
      ...input.projects,
      ...input.projects.map((project) => input.connectionOf(project.projectId)),
    ];
    if (!same(from, builtFrom) || input.now >= dueAt) {
      built = build(input);
      // Only now: a build that threw is tried again, not answered with the cards of before.
      builtFrom = from;
    }
    return built;
  }

  return cards;
}
