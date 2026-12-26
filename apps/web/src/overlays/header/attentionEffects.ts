import { useEffect, useLayoutEffect, useRef } from "react";
import { identityOnPage, privateName } from "../../data/naming.ts";
import { projectSelection, selectProject } from "../../data/project.ts";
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
import { type AttentionStore, attentionStore, useNeedsYouTotal } from "./attentionSync.ts";

/** Puts the number of agents that need you, in every project, in the tab title: `(2) Taskville`. */
export function useAttentionTabTitle(store: AttentionStore = attentionStore): void {
  const total = useNeedsYouTotal(store);
  useEffect(() => {
    document.title = formatTabTitle(total);
  }, [total]);
  // Leaving must not keep the last count on the tab.
  useEffect(
    () => () => {
      document.title = formatTabTitle(0);
    },
    [],
  );
}

const TEXT_LIMIT = 60;

/**
 * Project names and agent IDs are opaque text from outside, and an operating system shows a
 * notification outside the page. Control characters and bidi overrides are removed first, so the
 * characters kept are all visible ones, then the text is cut to `TEXT_LIMIT` characters.
 */
function plainText(text: string): string {
  const kept = [...text].filter((ch) => {
    const c = ch.codePointAt(0) ?? 0;
    return !(
      c <= 0x1f ||
      c === 0x7f ||
      (c >= 0x202a && c <= 0x202e) ||
      (c >= 0x2066 && c <= 0x2069)
    );
  });
  return kept.slice(0, TEXT_LIMIT).join("");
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

function raise(notification: NewRequest): Raised {
  const { privacyMode } = getSettingsStore().getSnapshot();
  const name = projectLabel(notification.projectId, notification.projectName, privacyMode);
  // An agent's ID can be its name, so under privacy it is said by its number, or not at all.
  const identity = identityOnPage(notification.projectId, notification.agentId);
  const who = !privacyMode
    ? plainText(notification.agentId)
    : identity === undefined
      ? "An agent"
      : privateName(identity);
  const shown = new Notification(`${plainText(name)} needs you`, {
    body: `${who} is waiting for your answer`,
    // One per request: a new one shows beside the old, never in its place.
    tag: notification.key,
  });
  return {
    notification: shown,
    news: notification,
    named: !privacyMode,
  };
}

/**
 * Raises a desktop notification for each new request in any project (opt-in, and only once the
 * browser granted permission). Stays quiet while the tab is visible and focused on that project.
 * A notification is closed with its request, and one that carries names when privacy is turned
 * on. A click only shows: `open` is told where the request is now, and nothing is answered.
 */
export function useDesktopNotifications(
  store: AttentionStore = attentionStore,
  open: (target: NotificationTarget) => void = ({ projectId }) => selectProject(projectId),
): void {
  const opener = useRef(open);
  useLayoutEffect(() => {
    opener.current = open;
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
    const close = (key: string) => {
      raised.get(key)?.notification.close();
      raised.delete(key);
    };
    /** Closes what no longer asks. A feed that is not trusted says nothing about that. */
    const review = () => {
      if (!store.getState().ready) return;
      for (const [key, entry] of raised) {
        const record = recordOf(entry);
        if (record === undefined || !asksYou(record, strict())) close(key);
      }
    };
    const show = (request: NewRequest) => {
      const entry = raise(request);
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
    const offFeed = store.subscribe((state, before) => {
      if (state === before) return;
      // Followed while notifications are off too, so turning them on announces nothing old.
      const fresh = news(state, strict());
      review();
      const fired = decideDesktopNotifications({
        news: fresh,
        enabled: desktopNotificationsEnabled(),
        permission: Notification.permission,
        view: {
          visible: document.visibilityState === "visible",
          focused: document.hasFocus(),
          projectId: projectSelection.getState().projectId,
        },
      });
      for (const request of fired) show(request);
    });
    return () => {
      offSettings();
      offFeed();
      for (const key of [...raised.keys()]) close(key);
    };
  }, [store]);
}
