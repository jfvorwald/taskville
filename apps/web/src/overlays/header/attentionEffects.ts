import { useEffect, useLayoutEffect, useRef } from "react";
import type { Fed } from "../../data/citySource.ts";
import { GUESSED_NEED } from "../../data/describe.ts";
import type { ProjectState } from "../../data/domain.ts";
import { localTime } from "../../data/identity.ts";
import {
  identityIn,
  identityOnPage,
  namesakesOnPage,
  privateName,
  RUNTIMES,
} from "../../data/naming.ts";
import { shortHash } from "../../data/privacy.ts";
import { selectProject } from "../../data/project.ts";
import { projectLabel } from "../project-picker/registry.ts";
import { getSettingsStore } from "../settings/store.ts";
import {
  asksYou,
  createRequestNews,
  decideDesktopNotifications,
  type FeedRecord,
  formatTabTitle,
  isDesktopNotificationsEnabled,
  type NewRequest,
} from "./attention.ts";
import {
  type AttentionStore,
  attentionStore,
  useAttentionLost,
  useNeedsYouTotal,
} from "./attentionSync.ts";
import { createFlood, HANDFUL } from "./flood.ts";

/**
 * Puts the number of agents that need you, in every project, in the tab title: `(2) Taskville`.
 * While the engine is not heard from, no number: the title says so.
 */
export function useAttentionTabTitle(
  store: AttentionStore = attentionStore,
  /** What the page is called, where that is not the usual. */
  name?: string,
): void {
  const total = useNeedsYouTotal(store);
  const lost = useAttentionLost(store);
  useEffect(() => {
    document.title = formatTabTitle(total, name, lost);
  }, [total, name, lost]);
  // Leaving must not keep the last count on the tab.
  useEffect(
    () => () => {
      document.title = formatTabTitle(0, name);
    },
    [name],
  );
}

const TEXT_LIMIT = 60;

/**
 * Project names and agent names are opaque text from outside, and an operating system shows a
 * notification outside the page. Control characters and bidi overrides are removed first, so the
 * characters kept are all visible ones, then the text is cut to `limit` characters.
 */
function plainText(text: string, limit = TEXT_LIMIT): string {
  const kept = [...text].filter((ch) => {
    const c = ch.codePointAt(0) ?? 0;
    return !(
      c <= 0x1f ||
      c === 0x7f ||
      (c >= 0x202a && c <= 0x202e) ||
      (c >= 0x2066 && c <= 0x2069)
    );
  });
  return kept.slice(0, limit).join("");
}

/** The viewer's `desktopNotifications` choice, read through the same shape the overlay host uses. */
function desktopNotificationsEnabled(): boolean {
  const settings = getSettingsStore();
  return isDesktopNotificationsEnabled({
    get: <T>(key: string, fallback: T): T => {
      const values = settings.getSnapshot() as unknown as Record<string, unknown>;
      return key in values ? (values[key] as T) : fallback;
    },
    set: (key, value) => settings.set(key as "desktopNotifications", value as boolean),
  });
}

/** What a click on a notification asks to see: the request as it is now. */
export interface NotificationTarget {
  projectId: string;
  agentId: string;
  /** Undefined when the request is closed: there is nothing to review, only who asked. */
  requestId: string | undefined;
}

/** A notification on the desktop, and the request it was raised for. */
interface Raised {
  notification: Notification;
  news: NewRequest;
  /** Raised with privacy off, so it may carry names. */
  named: boolean;
}

const idsOf = ({ requestId, mergedRequestIds = [] }: FeedRecord) =>
  requestId === undefined ? mergedRequestIds : [requestId, ...mergedRequestIds];

/** What the page holds of each project, for a notification to say who. */
export interface Known {
  stateOf(projectId: string): ProjectState | null;
  /** The page is told that somebody is needed, not for what. */
  readonly untold?: boolean;
}

const NOTHING_KNOWN: Known = { stateOf: () => null };

const TIME_ZONE = Intl.DateTimeFormat().resolvedOptions().timeZone;

/** Who that is, numbered now where no card or row has named them yet. */
function identityOf(known: Known, projectId: string, agentId: string) {
  const state = known.stateOf(projectId);
  return state === null ? identityOnPage(projectId, agentId) : identityIn(state, agentId);
}

/**
 * Who a notification names with privacy off. The operating system may show or sync it elsewhere,
 * so it is not the card's heading: a helper or teammate by their given name, and a main session
 * by its tool alone, since the name recorded for it is the computer account's. Namesakes are told
 * apart by their start time or, where that ties, a short sign. Never a title, prompt line,
 * folder, path or command.
 */
function noticeName(known: Known, projectId: string, agentId: string): string {
  const state = known.stateOf(projectId);
  const identity = identityOf(known, projectId, agentId);
  const agent = state?.agents[agentId];
  if (identity === undefined || agent === undefined) return "Unknown";
  const given = agent.kind === "subagent" || agent.kind === "teammate";
  // A fed page says no kind that was not sent.
  const unsaid = agent.kind === "unknown" && rigOf(known, projectId, agentId) !== undefined;
  const name = !given
    ? unsaid
      ? identity.name
      : (RUNTIMES.get(agent.sourceId) ?? "Session")
    : identity.name === "Unknown"
      ? identity.name
      : (agent.displayName?.trim() ?? identity.name);
  if (identity.suffix === undefined) return name;
  // The name gives way, so the cut never takes what tells namesakes apart.
  const told = (sign: string) => `${plainText(name, TEXT_LIMIT - sign.length - 1)} ${sign}`;
  const startOf = (of: { projectId: string; agentId: string }) => {
    const theirs = known.stateOf(of.projectId);
    const sessionId = theirs?.activity?.[of.agentId]?.sessionId;
    return sessionId === undefined ? undefined : theirs?.sessions?.[sessionId]?.startedAt;
  };
  // A main session's card carries its sign: that one is said, whatever else could tell it apart.
  // A sign is known by where it comes from, never by how it reads: a folder may be called "#1".
  if (!given && identity.from === "sign") return told(identity.suffix);
  const others = namesakesOnPage(projectId, agentId);
  const own = startOf({ projectId, agentId });
  for (const seconds of own === undefined ? [] : [false, true]) {
    const at = localTime(own as string, TIME_ZONE, seconds);
    const tied = others.some((other) => {
      const theirs = startOf(other);
      return theirs !== undefined && localTime(theirs, TIME_ZONE, seconds) === at;
    });
    if (!tied) return told(at);
  }
  // The sign the card shows, where it shows one: `bare` and `plain` are always generated.
  const shown = identity.from === "sign" ? identity.suffix : (identity.bare ?? identity.plain);
  if (shown !== undefined) return told(shown);
  const hash = shortHash(JSON.stringify([projectId, agentId]));
  let length = 3;
  while (length < hash.length && others.some((o) => shortHash(o.key).endsWith(hash.slice(-length))))
    length++;
  return told(`#${hash.slice(-length)}`);
}

/** The computer an agent runs on, where the page is fed by several. */
const rigOf = (known: Known, projectId: string, agentId: string): string | undefined =>
  (known.stateOf(projectId)?.agents[agentId] as Fed | undefined)?.rig;

/** Whether a record is told as possible and not as fact: who asks, or whether it still waits. */
const possibly = (record: FeedRecord): boolean =>
  record.heuristic === true || record.waitUncertain === true;

function raise(notification: NewRequest, known: Known, silent: boolean): Raised {
  const { privacyMode } = getSettingsStore().getSnapshot();
  const { projectId, agentId, heuristic } = notification;
  const name = plainText(projectLabel(projectId, notification.projectName, privacyMode));
  // Never by an ID; under privacy by their number.
  const identity = identityOf(known, projectId, agentId);
  const who = !privacyMode
    ? plainText(noticeName(known, projectId, agentId))
    : identity === undefined
      ? "An agent"
      : privateName(identity);
  // Two computers can each have a project of one name: a fed page says which.
  const rig = rigOf(known, projectId, agentId);
  const where = rig === undefined ? "" : ` on ${plainText(rig)}`;
  // A guess is never told as a fact: it is said in the card's own words.
  const shown = new Notification(heuristic ? name : `${name} needs you`, {
    body: heuristic
      ? `${GUESSED_NEED} · ${who}${where}`
      : `${who} is waiting for ${known.untold ? "you" : "your answer"}${where}`,
    // One per request: another request's shows beside it, and only its own takes its place.
    tag: notification.key,
    silent,
  });
  return {
    notification: shown,
    news: notification,
    named: !privacyMode,
  };
}

/**
 * One notice for many requests: how many ask, how many of them only possibly, and where. No names
 * of agents or projects.
 */
function raiseMany(requests: readonly NewRequest[], known: Known): Notification {
  const rigs = new Set(requests.map((r) => rigOf(known, r.projectId, r.agentId)));
  const [rig] = rigs;
  const all = requests.length;
  const guessed = requests.filter((r) => r.heuristic).length;
  // One agent can ask several times: then what is counted is the requests.
  const asking = new Set(requests.map((r) => JSON.stringify([r.projectId, r.agentId])));
  const who = asking.size === all ? "agents" : "requests";
  const title =
    guessed === all
      ? `${all} ${who} possibly need you`
      : `${all} ${who} need you${guessed > 0 ? `, ${guessed} of them possibly` : ""}`;
  const shown = new Notification(title, {
    body: rigs.size === 1 && rig !== undefined ? `On ${plainText(rig)}` : `On ${rigs.size} rigs`,
    tag: "taskville:many",
  });
  shown.onclick = () => {
    window.focus();
    shown.close();
  };
  return shown;
}

/**
 * Raises a desktop notification for each new request in any project (opt-in, and only once the
 * browser granted permission). Stays quiet while the tab is visible and focused.
 * A notification is closed with its request, and one that carries names when privacy is turned
 * on. A click only shows: `open` is told where the request is now, and nothing is answered.
 */
export function useDesktopNotifications(
  store: AttentionStore = attentionStore,
  open: (target: NotificationTarget) => void = ({ projectId }) => selectProject(projectId),
  known: Known = NOTHING_KNOWN,
): void {
  const opener = useRef(open);
  const held = useRef(known);
  useLayoutEffect(() => {
    opener.current = open;
    held.current = known;
  });
  useEffect(() => {
    if (typeof Notification === "undefined") return;
    const settings = getSettingsStore();
    const news = createRequestNews();
    const strict = () => settings.getSnapshot().strictAttribution;
    const raised = new Map<string, Raised>();
    // Followed only through a record that holds that request still, under its own ID or merged
    // into another's: told apart again, the other has no part in it.
    const recordOf = ({ news: { projectId, requestId } }: Raised) =>
      store
        .getState()
        .feed[projectId]?.attention.find(
          (record) => record.level === "needs_you" && idsOf(record).includes(requestId),
        );
    /** The one rule for whether anything may be told now, new or said again. */
    const allowed = (requests: readonly NewRequest[]) =>
      decideDesktopNotifications({
        news: requests,
        enabled: desktopNotificationsEnabled(),
        permission: Notification.permission,
        view: {
          visible: document.visibilityState === "visible",
          focused: document.hasFocus(),
        },
      });
    const close = (key: string) => {
      raised.get(key)?.notification.close();
      raised.delete(key);
    };
    /**
     * Closes what no longer asks, and all but one of what is found to be one request: the one
     * raised under the ID it is held under now. What is left, and is now a guess, or no longer
     * one, or asks for somebody else, is said again in its own place, without a sound. A feed
     * that is not trusted says nothing of any of this.
     */
    const review = () => {
      if (!store.getState().ready) return;
      const kept = new Map<FeedRecord, [string, Raised]>();
      for (const [key, entry] of raised) {
        const record = recordOf(entry);
        if (record === undefined || !asksYou(record, strict())) {
          close(key);
          continue;
        }
        const other = kept.get(record);
        if (other === undefined) kept.set(record, [key, entry]);
        else if (entry.news.requestId === record.requestId) {
          close(other[0]);
          kept.set(record, [key, entry]);
        } else close(key);
      }
      for (const [record, [, { news }]] of kept) {
        const guessed = possibly(record);
        if (record.agentId === news.agentId && guessed === (news.heuristic === true)) continue;
        // New words are a new notification: the viewer may no longer ask for any, or be looking
        // at the page.
        if (allowed([news]).length === 0) {
          close(news.key);
          continue;
        }
        const { heuristic: _, ...rest } = news;
        const now = { ...rest, agentId: record.agentId };
        show(guessed ? { ...now, heuristic: true } : now, true);
      }
    };
    const show = (request: NewRequest, silent: boolean) => {
      const entry = raise(request, held.current, silent);
      entry.notification.onclick = () => {
        window.focus();
        const record = recordOf(entry);
        opener.current({
          projectId: request.projectId,
          agentId: record?.agentId ?? request.agentId,
          requestId: record?.requestId,
        });
        close(request.key);
      };
      // Put away by the viewer, it does not come back. The one it took the place of may say so
      // only now, and is no longer this request's.
      entry.notification.onclose = () => {
        if (raised.get(request.key) === entry) raised.delete(request.key);
      };
      raised.set(request.key, entry);
    };
    // What waits already is read, not announced.
    news(store.getState(), strict());
    let hidden = settings.getSnapshot().privacyMode;
    const offSettings = settings.subscribe(() => {
      const { privacyMode } = settings.getSnapshot();
      if (privacyMode && !hidden) {
        for (const [key, entry] of raised) if (entry.named) close(key);
      }
      hidden = privacyMode;
      review();
    });
    // A fed page is put into the city one project after another, each with its own news: what one
    // view brings is told of together, once all of it is in.
    const once = createFlood();
    let waiting: NewRequest[] = [];
    let many: { notification: Notification; news: readonly NewRequest[] } | undefined;
    let gone = false;
    const tellTogether = () => {
      const due = once(allowed(waiting));
      waiting = [];
      if (gone) return;
      if (due.length <= HANDFUL) {
        for (const request of due) show(request, false);
      } else many = { notification: raiseMany(due, held.current), news: due };
    };
    /**
     * The notice of many goes when none of them asks any longer, or when one it counted as a
     * certain wait no longer is.
     */
    const reviewMany = () => {
      if (many === undefined || !store.getState().ready) return;
      const left = many.news.flatMap((news) => {
        const record = recordOf({ news } as Raised);
        return record === undefined ? [] : [{ news, record }];
      });
      const stale = left.some(({ news, record }) => !news.heuristic && possibly(record));
      if (left.length > 0 && !stale) return;
      many.notification.close();
      many = undefined;
    };
    const offFeed = store.subscribe((state, before) => {
      if (state === before) return;
      // Followed while notifications are off too, so turning them on announces nothing old.
      const fresh = news(state, strict());
      review();
      reviewMany();
      if (!held.current.untold) {
        for (const request of allowed(fresh)) show(request, false);
      } else if (fresh.length > 0) {
        if (waiting.length === 0) queueMicrotask(tellTogether);
        waiting.push(...fresh);
      }
    });
    return () => {
      gone = true;
      many?.notification.close();
      offSettings();
      offFeed();
      for (const key of [...raised.keys()]) close(key);
    };
  }, [store]);
}
