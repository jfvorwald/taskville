import type { MovementLabel } from "../../city/movement/labels.ts";
import { type ViewerContext, viewerCapabilities } from "../../data/capabilities.ts";
import type { Fed, Untold } from "../../data/citySource.ts";
import type { ScopedAgent } from "../../data/cityTypes.ts";
import {
  type Description,
  type DescriptionState,
  describeAgent,
  PAINT_MS,
  setAside,
} from "../../data/describe.ts";
import { compareTimestamps, type PendingRequest, type ProjectState } from "../../data/domain.ts";
import { type Identities, localTime } from "../../data/identity.ts";
import { identifyOnPage, RUNTIMES, scopedAgents } from "../../data/naming.ts";
import type { DescribedProject } from "../../wiring/agentWords.ts";
import { isSessionOnlyTool } from "../action-card/sessionPreview.ts";
import { holding, recordOf } from "../action-card/target.ts";

// M11.18: what each card says. The name, the sentence, the walk and the parent are the label
// rows' own words; the rest comes from the same presenter (`describeAgent`). No words are made
// here but the invitation on a request, which the design spells out.

const requestKey = (projectId: string, requestId: string): string =>
  `request:${JSON.stringify([projectId, requestId])}`;

/** What the page finds an open request by: its project and its ID, as one word. */
export const requestRef = (projectId: string, id: string): string =>
  encodeURIComponent(JSON.stringify([projectId, id]));

export interface CardRequest {
  readonly id: string;
  /** Kept for as long as the request is open (design "Size, density and access"). */
  readonly number: number;
  /** Its own `requestRef`, then those of the requests that the shown state merged into it. */
  readonly refs: string;
  readonly openedAt: string;
  /** `openedAt` was sent, also where it reads as the stand-in for no time. */
  readonly timed?: true;
  /** Its project's `knownAt`, where that is not live: the wait stops there. */
  readonly knownAt?: number;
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
  /** The folder at the end of `name` that tells it apart: a card cuts it last (M11.50). */
  readonly sign?: string;
  /** The time that tells namesakes apart, set off from the name. */
  readonly time?: string;
  /** A fed page's other such sign, which stands apart from a name that was sent (M12.06). */
  readonly mark?: string;
  readonly project?: string;
  /** The computer the agent runs on, where the page is fed by several (M12.06). */
  readonly rig?: string;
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
  readonly surface: ViewerContext["surface"];
  /** What the review card asks before it offers anything. */
  readonly paired: boolean;
  readonly connectionOf: (projectId: string) => ViewerContext["connection"];
  readonly now: number;
  readonly timeZone: string;
}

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

const TIME = /^(.+?) (\d{2}:\d{2}(?::\d{2})?)$/u;

/** The review card's own rules: an offer is made only for what it would let the viewer do. */
function offerFor(
  request: PendingRequest,
  { agent, project }: Pick<Person, "agent" | "project">,
  { privacy, history, surface, paired, connectionOf }: ModelInput,
): string | undefined {
  const caps = viewerCapabilities({
    surface,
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

export interface KeptNumbers {
  readonly live: Map<string, number>;
  readonly history: Map<string, number>;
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

/** What the requests among these cards are found by, for the button that stands for them. */
export const refsOf = (cards: readonly Card[]): string =>
  cards.flatMap((card) => card.request?.refs ?? []).join(" ");

/** Whether two lists hold the very same things. */
const same = (a: readonly unknown[], b: readonly unknown[]): boolean =>
  a.length === b.length && a.every((one, i) => one === b[i]);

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
  /** Each card as last given, and as words, so that one that says the same is the same card. */
  let given = new Map<string, readonly [string, Card]>();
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
      identities = identifyOnPage(
        parts.flatMap((part) => part.agents),
        input.timeZone,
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
        const requests = agent.requests.filter((r) => !setAside(r, input.strict));
        const inWords = (one: ScopedAgent) =>
          describeAgent(one, {
            now: input.now,
            timeZone: input.timeZone,
            privacy: input.privacy,
            surface: input.surface,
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
    numbers: Map<string, number>,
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
      if (typeof as === "string" && !numbers.has(as)) numbers.set(as, held);
    }
    const taken = new Set(numbers.values());
    let next = 1;
    for (const key of keys) {
      if (numbers.has(key)) continue;
      while (taken.has(next)) next++;
      numbers.set(key, next);
      taken.add(next);
    }
  }

  /**
   * A fed page's name is the one that was sent, whole, however it reads, and its time is the start
   * that was sent and no other (M12.06).
   */
  function sent(
    { agent }: Person,
    painted: string,
    timeZone: string,
  ): Pick<Card, "name" | "time" | "mark"> {
    const identity = identities?.get(agent.key);
    const startedAt = agent.session?.startedAt;
    // Where the start tells namesakes apart it may need its seconds for that.
    const time =
      identity?.from === "time"
        ? identity.suffix
        : startedAt === undefined
          ? undefined
          : localTime(startedAt, timeZone);
    return {
      name: identity?.name ?? painted,
      ...(time === undefined ? {} : { time }),
      ...(identity?.from === "sign" ? { mark: identity.suffix as string } : {}),
    };
  }

  /** The folder that `name` ends with, if that is how the city tells this person apart. */
  function signOf(person: Person | undefined, name: string): Pick<Card, "sign"> {
    const identity = person && identities?.get(person.agent.key);
    const told = identity?.from === "folder" && name.startsWith(`${identity.name} `);
    return told ? { sign: name.slice(identity.name.length + 1) } : {};
  }

  function build(input: ModelInput): Card[] {
    const known = people(input);
    dueAt = Number.POSITIVE_INFINITY;
    const painted = new Map<string, Under>();
    const requests: { card: Omit<Card, "request">; request: Omit<CardRequest, "number"> }[] = [];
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
      // Several computers feed the page: the card says which.
      const rig = (person?.agent.agent as Fed | undefined)?.rig;
      const said =
        rig === undefined || input.privacy
          ? {
              name: split?.[1] ?? row.name,
              ...signOf(person, split?.[1] ?? row.name),
              ...(split?.[2] === undefined ? {} : { time: split[2] }),
            }
          : sent(person as Person, row.name, input.timeZone);
      const card: Card = {
        key: `agent:${row.id}`,
        agentId: row.id,
        ...(person === undefined ? {} : { projectId: person.project.projectId }),
        ...said,
        ...(rig === undefined ? {} : { rig }),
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
        const sentence = requestSentence(own?.line ?? card.action, own ?? person.description);
        requests.push({
          card: {
            ...card,
            key: requestKey(person.project.projectId, request.id),
            ...sentence,
            // A fed page's card and panel are all there is of somebody: a helper's still say whose.
            ...(card.rig === undefined || row.parent === undefined
              ? {}
              : { second: [...sentence.second, row.parent] }),
            urgent: true,
          },
          request: {
            id: request.id,
            refs: [request.id, ...request.mergedRequestIds]
              .map((id) => requestRef(person.project.projectId, id))
              .join(" "),
            openedAt: request.openedAt,
            ...((request as Untold).timed === true ? { timed: true as const } : {}),
            ...(person.project.knownAt === undefined ? {} : { knownAt: person.project.knownAt }),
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
        request: { ...request, number: numbers.get(card.key) as number },
      })),
      ...others.map(({ card }) => card),
    ];
  }

  /**
   * `next`, with every card that says what it said before as the very card it was, so that what
   * draws it need not draw it again.
   */
  function kindred(next: Card[]): Card[] {
    const held = new Map<string, readonly [string, Card]>();
    const cards = next.map((card) => {
      const words = JSON.stringify(card);
      const before = given.get(card.key);
      const one = before?.[0] === words ? before[1] : card;
      held.set(card.key, [words, one]);
      return one;
    });
    given = held;
    return cards;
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
      built = kindred(build(input));
      // Only now: a build that threw is tried again, not answered with the cards of before.
      builtFrom = from;
    }
    return built;
  }

  return cards;
}
