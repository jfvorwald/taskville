import { normalizePayload } from "../../apps/engine/src/ingest/normalize.ts";
import { attributeHook, mapClaudeCodeHook } from "../../packages/adapters/src/claude-code/index.ts";
import { mapCodexHook } from "../../packages/adapters/src/codex/index.ts";
import { redactJson } from "../../packages/adapters/src/redact/index.ts";
import { BRIDGE_SOURCE_ID } from "../../packages/domain/src/reducer/attention/index.ts";
import {
  initialState,
  type ProjectState,
  reduce,
} from "../../packages/domain/src/reducer/index.ts";
import { needsAttention } from "../../packages/domain/src/selectors/index.ts";
import {
  INPUT_PREVIEW_MAX_CHARS,
  type InputEventWire,
  parseInputEvent,
  type StoredEnvelope,
  storedEnvelopeSchema,
} from "../../packages/protocol/src/index.ts";
import {
  fixtureUuid,
  type MomentName,
  type MomentSource,
  momentSources,
  OWNER_NAME,
  PROJECTS,
  STARTS_AT,
  timestamp,
  WATCH_PROJECT,
  watchSources,
} from "./sources.ts";

export type { MomentName, MomentSource } from "./sources.ts";
export const EVERYDAY_SCORE_MS = 30_000;
export const EVERYDAY_WALK_FRAMES_MS = [2_000, 19_000, 29_500] as const;
const DURATION_MS = 60_000;

export interface TimedEvent {
  readonly atMs: number;
  readonly input: InputEventWire;
  readonly stored: StoredEnvelope;
}

export interface Moment {
  readonly startsAt: string;
  readonly durationMs: number;
  readonly projects: readonly (typeof PROJECTS)[number][];
  readonly sources: readonly MomentSource[];
  readonly events: readonly TimedEvent[];
  stateAt(atMs: number): Readonly<Record<string, ProjectState>>;
}

function sourceEvents(source: MomentSource, ownerName: string): InputEventWire[] {
  if (source.kind === "git") return [source.event];
  const receivedAt = timestamp(source.atMs);
  if (source.kind === "bridge") {
    const raw = source.payload;
    const attribution = attributeHook(raw);
    if (!attribution.ok) throw new Error("Invalid fixture PermissionRequest attribution");
    const requestId = `bridge:request:${fixtureUuid(2, 1)}`;
    const { value } = redactJson(raw.tool_input);
    const inputPreview = [...JSON.stringify(value)].slice(0, INPUT_PREVIEW_MAX_CHARS).join("");
    // Mirrors the held branch of PermissionBridge.#open. Live replay sends the raw hook instead.
    return [
      {
        schemaVersion: 1,
        sourceId: BRIDGE_SOURCE_ID,
        sourceEventId: `request.opened:${requestId}`,
        projectId: source.projectId,
        occurredAt: receivedAt,
        agentId: attribution.subject.agentId,
        sessionId: attribution.subject.sessionId,
        correlationId: raw.prompt_id,
        type: "request.opened",
        payload: { requestId, kind: "permission", toolName: raw.tool_name, inputPreview },
        evidenceIds: [],
        provenance: "live",
        late: false,
      },
    ];
  }

  const mapper = source.kind === "codex" ? mapCodexHook : mapClaudeCodeHook;
  const mapped = mapper(source.payload, {
    projectId: source.projectId,
    ownerName,
    sourceEventId: source.sourceEventId,
    receivedAt,
    late: false,
  });
  if (mapped.events.length === 0) {
    throw new Error(`Ignored fixture hook ${source.sourceEventId}: ${mapped.ignored}`);
  }
  return mapped.events;
}

function timedEvents(sources: readonly MomentSource[], ownerName = OWNER_NAME): TimedEvent[] {
  const sequences = new Map<string, number>();
  const events: TimedEvent[] = [];
  for (const source of sources) {
    for (const input of sourceEvents(source, ownerName)) {
      const parsed = parseInputEvent(input);
      if (!parsed.ok)
        throw new Error(`Invalid fixture event ${input.sourceEventId}: ${parsed.error.message}`);
      const { event } = parsed;
      const ingestSequence = (sequences.get(event.projectId) ?? 0) + 1;
      sequences.set(event.projectId, ingestSequence);
      const stored = storedEnvelopeSchema.parse({
        ...event,
        payload: normalizePayload(event).stored,
        eventId: fixtureUuid(3, events.length + 1),
        receivedAt: timestamp(source.atMs),
        ingestSequence,
      });
      events.push({ atMs: source.atMs, input, stored });
    }
  }
  return events;
}

export function loadMoment(name: MomentName): Moment {
  const projects = name === "quiet" ? PROJECTS.slice(0, 1) : [...PROJECTS];
  const sources = momentSources(name);
  const events = timedEvents(sources);
  return {
    startsAt: STARTS_AT,
    durationMs: DURATION_MS,
    projects,
    sources,
    events,
    stateAt(atMs) {
      const states = new Map<string, ProjectState>(
        projects.map(({ id }) => [id, initialState(id)]),
      );
      for (const { atMs: eventMs, stored } of events) {
        if (eventMs > atMs) break;
        const id = stored.projectId;
        const state = states.get(id);
        if (state === undefined) throw new Error(`Unknown fixture project ${id}`);
        states.set(id, reduce(state, stored));
      }
      return Object.fromEntries(states);
    },
  };
}

interface WatchIdentity {
  name: string;
  since: string;
}

interface WatchAgent extends WatchIdentity {
  kind: "session" | "helper";
  activity: ProjectState["activity"][string]["activity"];
  parent?: WatchIdentity;
  needsSince?: string;
}

interface WatchProject {
  name: string;
  agents: WatchAgent[];
}

interface WatchRig {
  name: string;
  status: "online" | "offline";
  lastSeenAt: string;
  projects: WatchProject[];
}

function watchProject(name: string, state: ProjectState): WatchProject {
  const requests = needsAttention(state);
  const agents = Object.values(state.agents)
    .filter((agent) => agent.finishedAt === undefined)
    .map((agent): WatchAgent => {
      const parent =
        agent.parentAgentId === undefined ? undefined : state.agents[agent.parentAgentId];
      const request = requests.find((item) => item.agentId === agent.id);
      const activity = state.activity[agent.id];
      return {
        name: agent.displayName ?? "Unknown",
        since: agent.firstSeenAt,
        kind: agent.kind === "subagent" ? "helper" : "session",
        activity: activity?.heuristic ? "unknown" : (activity?.activity ?? "unknown"),
        ...(parent === undefined
          ? {}
          : { parent: { name: parent.displayName ?? "Unknown", since: parent.firstSeenAt } }),
        ...(request === undefined ? {} : { needsSince: request.since }),
      };
    });
  return { name, agents };
}

/** A watch-only example of the Stage 4 safe fields. Extra rigs never enter the replay. */
export function watchEverydayAt(atMs: number): readonly WatchRig[] {
  const moment = loadMoment("everyday");
  const states = moment.stateAt(atMs);
  const remote = timedEvents(watchSources(), "Velvetrush")
    .filter((event) => event.atMs <= atMs)
    .reduce((state, event) => reduce(state, event.stored), initialState(WATCH_PROJECT.id));
  return [
    {
      name: "Paper Tern",
      status: "online",
      lastSeenAt: timestamp(atMs),
      projects: moment.projects.map(({ id, name }) => {
        const state = states[id];
        if (state === undefined) throw new Error(`Unknown fixture project ${id}`);
        return watchProject(name, state);
      }),
    },
    {
      name: "Spool Heron",
      status: "online",
      lastSeenAt: timestamp(atMs),
      projects: [watchProject(WATCH_PROJECT.name, remote)],
    },
    {
      name: "Copper Snipe",
      status: "offline",
      lastSeenAt: timestamp(-180_000),
      projects: [],
    },
  ];
}
