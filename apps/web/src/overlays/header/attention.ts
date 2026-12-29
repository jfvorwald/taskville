import { setAside } from "../../data/describe.ts";
import type { Attention } from "../../data/domain.ts";
import type { OverlaySettings } from "../host/types.ts";

// The global attention feed on the client (ARCHITECTURE.md 2.8 and 10): which projects have an
// agent that needs you or is in trouble, whichever project the city is showing. Everything here
// is pure; `attentionSync.ts` reads the engine's `GET /v1/attention/events` and these functions
// turn its frames into what the header, the tab title and desktop notifications show.

/** A record, with every other ID its request has been known under (one prompt, two paths). */
export type FeedRecord = Attention & { mergedRequestIds?: readonly string[] };

/** How what a project holds is to be taken for news. None of these: as it comes. */
export interface ProjectMark {
  /** It was there to be read: the project's first read, or another log's. Never news. */
  unannounced?: true;
  /** Events known to exist are still to be read, so a request here may be closed already. */
  catching?: true;
  /** The reconnect this was caught up after: one chime for all it brings. */
  reconnect?: number;
}

/** One project's `needs_you` and `trouble` records. */
export interface ProjectAttention extends ProjectMark {
  projectId: string;
  name: string;
  attention: readonly FeedRecord[];
}

/** The latest records per project that has any, keyed by project ID. */
export type AttentionFeed = Readonly<Record<string, ProjectAttention>>;

export const EMPTY_ATTENTION_FEED: AttentionFeed = Object.freeze({});

export interface AttentionFrame {
  event: string;
  data: unknown;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** A frame's project entry, or undefined when it is not the shape the engine sends. */
function readProject(value: unknown): ProjectAttention | undefined {
  if (!isRecord(value)) return undefined;
  const { projectId, name, attention } = value;
  if (typeof projectId !== "string" || typeof name !== "string" || !Array.isArray(attention)) {
    return undefined;
  }
  return { projectId, name, attention: attention as Attention[] };
}

/**
 * The feed after one frame. A snapshot replaces everything, an `attention` frame sets one project
 * (an empty set removes it). A heartbeat, an unknown frame or one that is not the expected shape
 * returns `feed` itself, so a subscriber sees no change. Never mutates `feed`.
 */
export function applyAttentionFrame(feed: AttentionFeed, frame: AttentionFrame): AttentionFeed {
  if (!isRecord(frame.data)) return feed;
  if (frame.event === "snapshot") {
    const { projects } = frame.data;
    if (!Array.isArray(projects)) return feed;
    const next: Record<string, ProjectAttention> = {};
    for (const entry of projects) {
      const project = readProject(entry);
      if (project && project.attention.length > 0) next[project.projectId] = project;
    }
    return next;
  }
  if (frame.event === "attention") {
    const project = readProject(frame.data);
    if (!project) return feed;
    const next = { ...feed };
    if (project.attention.length > 0) next[project.projectId] = project;
    else delete next[project.projectId];
    return next;
  }
  return feed;
}

export interface OtherProjectNeedsYou {
  projectId: string;
  name: string;
  needsYou: number;
}

export interface AttentionHeader {
  /** Open decisions, summed over every project, the current one included. */
  needsYouTotal: number;
  /** Other projects with a decision open, most first, then by name. */
  otherProjects: OtherProjectNeedsYou[];
}

/**
 * Whether a record asks for the viewer. Under strict attribution a request whose agent or whose
 * request is a guess asks for nobody: the count, what it opens, the page title and N all follow.
 */
export const asksYou = (
  { level, heuristic }: Pick<Attention, "level" | "heuristic">,
  strict: boolean,
): boolean => level === "needs_you" && !setAside({ heuristic }, strict);

/**
 * How many open decisions the records ask of the viewer: one for each request, so for each card,
 * though one agent has several (ARCHITECTURE.md 2.2, M11.59).
 */
export function needingYou(
  records: readonly Pick<Attention, "level" | "heuristic">[],
  strict: boolean,
): number {
  return records.filter((r) => asksYou(r, strict)).length;
}

export function selectAttentionHeader(
  feed: AttentionFeed,
  currentProjectId: string | null,
  strict: boolean,
): AttentionHeader {
  let needsYouTotal = 0;
  const otherProjects: OtherProjectNeedsYou[] = [];
  for (const project of Object.values(feed)) {
    const needsYou = needingYou(project.attention, strict);
    needsYouTotal += needsYou;
    if (needsYou > 0 && project.projectId !== currentProjectId) {
      otherProjects.push({ projectId: project.projectId, name: project.name, needsYou });
    }
  }
  otherProjects.sort((a, b) => b.needsYou - a.needsYou || a.name.localeCompare(b.name));
  return { needsYouTotal, otherProjects };
}

const APP_NAME = "Taskville";

/** What the title ends in while the engine is not heard from. */
export const NOT_CONNECTED = " - not connected";

/**
 * `(2) Taskville`, or plain `Taskville` when nothing needs you. A count that may be old is not
 * shown: the title then says that the engine is not connected.
 */
export function formatTabTitle(needsYouTotal: number, name = APP_NAME, lost = false): string {
  if (lost) return `${name}${NOT_CONNECTED}`;
  const n = Number.isFinite(needsYouTotal) ? Math.max(0, Math.trunc(needsYouTotal)) : 0;
  return n > 0 ? `(${n}) ${name}` : name;
}

/** Desktop notifications are opt-in: only an explicit `true` turns them on. */
export function isDesktopNotificationsEnabled(settings: OverlaySettings): boolean {
  return settings.get<boolean>("desktopNotifications", false) === true;
}

export type NotificationPermissionState = "default" | "granted" | "denied";

/** A request that is news: the one identity its chime and its notification go by. */
export interface NewRequest {
  /** The project and the request, JSON-encoded: no separator can make two requests one. */
  key: string;
  projectId: string;
  projectName: string;
  agentId: string;
  requestId: string;
  /** Present when it is told as possible: who asks was guessed, or whether it still waits. */
  heuristic?: true;
  /** Present when it was found by catching up after this reconnect. */
  reconnect?: number;
}

/** What the marks go by of one project. */
export interface ProjectReading {
  projectId: string;
  /** A state of it is held. */
  read: boolean;
  catchingUp?: number;
  log?: number;
  born?: true;
}

/**
 * Marks each project's part of the feed, one change of the city after another (decision #622).
 * A project whose whole state was held, and whose log is the same, has only been told of later
 * requests since: what it has and was not heard is news, once it has caught up. One read for the
 * first time, or from another log, is only read, unless it is new: the last whole list did not have
 * it. `live` is the project a live event made this change to: during a first read that is news.
 */
export function createProjectMarks() {
  /** The log each project was caught up in last. */
  const heldLog = new Map<string, number>();
  /** The reconnect each project is being caught up after. */
  const broughtBy = new Map<string, number>();
  return (projects: Iterable<ProjectReading>, live?: string): Map<string, ProjectMark> => {
    const marks = new Map<string, ProjectMark>();
    const listed = new Set<string>();
    for (const { projectId, read, catchingUp, log = 0, born } of projects) {
      listed.add(projectId);
      if (!read) continue;
      const held = heldLog.get(projectId);
      const known = held === undefined ? born === true : held === log;
      if (catchingUp === undefined) heldLog.set(projectId, log);
      else if (catchingUp > 0) broughtBy.set(projectId, catchingUp);
      const reconnect = catchingUp === undefined ? broughtBy.get(projectId) : undefined;
      if (catchingUp === undefined) broughtBy.delete(projectId);
      if (!known) {
        if (live !== projectId) marks.set(projectId, { unannounced: true });
      } else if (catchingUp !== undefined) marks.set(projectId, { catching: true });
      else if (reconnect !== undefined) marks.set(projectId, { reconnect });
    }
    // Nothing is kept of a project that is gone: one listed later under its ID is another.
    for (const kept of [heldLog, broughtBy]) {
      for (const projectId of kept.keys()) if (!listed.has(projectId)) kept.delete(projectId);
    }
    return marks;
  };
}

/**
 * Follows the feed and says which requests each trusted update brought. A request is (project,
 * request) under any ID it has gone by. What is there in the first trusted feed, in the one after
 * a gap, and in a project's part marked as there to be read is never news; a part still being
 * caught up says nothing yet. Under strict attribution a guess asks nobody: it is news when it is
 * confirmed, never because the setting changed.
 */
export function createRequestNews() {
  /** Every ID met; true once its request can never be news again. */
  const heard = new Map<string, boolean>();
  let trusted = false;
  return (
    { feed, ready }: { feed: AttentionFeed; ready: boolean },
    strict: boolean,
  ): NewRequest[] => {
    if (!ready) {
      trusted = false;
      return [];
    }
    const news: NewRequest[] = [];
    for (const project of Object.values(feed)) {
      // At the first look, all there is was there to be read.
      if (trusted && project.catching) continue;
      const read = !trusted || project.unannounced === true;
      for (const record of project.attention) {
        const { agentId, requestId, level, heuristic, waitUncertain, since } = record;
        if (level !== "needs_you") continue;
        const ids =
          requestId === undefined
            ? [JSON.stringify([project.projectId, null, agentId, since])]
            : [requestId, ...(record.mergedRequestIds ?? [])].map((id) =>
                JSON.stringify([project.projectId, id]),
              );
        const known = ids.flatMap((id) => heard.get(id) ?? []);
        const settled = known.includes(true);
        const asks = asksYou(record, strict);
        const first = known.length === 0 || !heuristic;
        if (!read && !settled && asks && first && requestId !== undefined) {
          news.push({
            key: ids[0] as string,
            projectId: project.projectId,
            projectName: project.name,
            agentId,
            requestId,
            ...(heuristic || waitUncertain ? { heuristic: true as const } : {}),
            ...(project.reconnect === undefined ? {} : { reconnect: project.reconnect }),
          });
        }
        for (const id of ids) heard.set(id, read || asks || settled);
      }
    }
    trusted = true;
    return news;
  };
}

export interface NotificationView {
  visible: boolean;
  focused: boolean;
}

export interface NotificationDecision {
  news: readonly NewRequest[];
  enabled: boolean;
  permission: NotificationPermissionState;
  view: NotificationView;
}

/**
 * The new requests to notify of, one each. Silent for every project while the tab is visible and
 * focused: a notification is for a tab nobody is using (ARCHITECTURE 2.8).
 */
export function decideDesktopNotifications(input: NotificationDecision): NewRequest[] {
  const { news, enabled, permission, view } = input;
  if (!enabled || permission !== "granted") return [];
  return view.visible && view.focused ? [] : [...news];
}
