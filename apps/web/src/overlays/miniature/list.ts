import { useRef, useState, useSyncExternalStore } from "react";
import { type LabelStore, movementLabels } from "../../city/movement/labels.ts";
import type { Surface, ViewerContext } from "../../data/capabilities.ts";
import type { DataStore } from "../../data/store.ts";
import { useOptionalSession } from "../../pairing/session.tsx";
import { type ProjectsSource, storeProjects } from "../../wiring/agentWords.ts";
import { formatWaiting } from "../action-card/format.ts";
import { named } from "../project-picker/registry.ts";
import { getSettingsStore } from "../settings/store.ts";
import { type Card, createCardModel } from "./model.ts";

// M11.18: the cards, whatever size draws them: beside the city, or as a list and slots under it.

/** One set of request numbers for the page, so that a request keeps its number at every size. */
const NUMBERS = { live: new Map<string, number>(), history: new Map<string, number>() };

/** For a test that shares its page with others: no number has been given yet. */
export function forgetNumbers(): void {
  NUMBERS.live.clear();
  NUMBERS.history.clear();
}

// M11.45: while a project is not live, nobody knows whether its agents still wait, so the wait on
// its requests stops at the last time it was known.

/** When each request was last known to be open. */
const known = new Map<string, number>();
/** When the engine was last heard, while it is offline: what the header's sentence counts from. */
let heard: number | undefined;

export function heardLast(at: number | undefined): void {
  heard = at;
}

/**
 * Until when this request is known to have waited: `at` while its project is live, and else the
 * last time it was, or the engine's last word where that is earlier.
 */
export function knownUntil(
  projectId: string,
  requestId: string,
  live: boolean,
  at: number,
): number {
  const key = JSON.stringify([projectId, requestId]);
  const before = known.get(key) ?? at;
  const until = live ? at : Math.min(before, heard ?? before);
  known.set(key, until);
  return until;
}

/** Where the wait of a card of the live city has stopped. A recording's cards are never here. */
const stopped = new WeakMap<Card, number>();

export interface CardListProps {
  readonly store: DataStore;
  /** Whose rows the cards are made from; the city's unless said. */
  readonly labels?: LabelStore | undefined;
  /** The projects the words are read from, where `store` does not hold them as they are. */
  readonly projects?: ProjectsSource | undefined;
  /** How each project is connected, where `store` does not say. */
  readonly connectionOf?: ((projectId: string) => ViewerContext["connection"]) | undefined;
  readonly selectedId: string | null;
  readonly mode: "live" | "history";
  readonly surface: Surface;
}

export function useCardList(props: CardListProps) {
  const { store, projects, connectionOf, selectedId, mode, labels = movementLabels } = props;
  const { surface } = props;
  const paired = (useOptionalSession() ?? "") !== "";
  const rows = useSyncExternalStore(labels.subscribe, labels.getSnapshot, labels.getSnapshot);
  const settings = getSettingsStore();
  const { privacyMode, strictAttribution, breakTime } = useSyncExternalStore(
    settings.subscribe,
    settings.getSnapshot,
    settings.getSnapshot,
  );
  const [model] = useState(() => createCardModel(NUMBERS));
  const [timeZone] = useState(() => Intl.DateTimeFormat().resolvedOptions().timeZone);
  const own = useRef<ProjectsSource | null>(null);
  const ownStore = useRef(store);
  if (own.current === null || ownStore.current !== store) {
    own.current = named(storeProjects(store));
    ownStore.current = store;
  }
  const source = projects ?? own.current;
  const connection = connectionOf ?? (() => store.getState().connection);
  /** Every card there should be at `at`, best first. */
  const listed = (at: number): readonly Card[] => {
    const cards = model({
      rows,
      projects: source(),
      selectedId,
      privacy: privacyMode,
      strict: strictAttribution,
      history: mode === "history",
      surface,
      paired,
      connectionOf: connection,
      now: at,
      timeZone,
    });
    if (mode === "history") return cards;
    for (const card of cards) {
      if (card.request === undefined || card.projectId === undefined) continue;
      const live = connection(card.projectId) === "live";
      const until = knownUntil(card.projectId, card.request.id, live, at);
      if (live) stopped.delete(card);
      else stopped.set(card, until);
    }
    return cards;
  };
  return { rows, breakTime, listed };
}

/** How long a request has waited, as its card says it. */
export const waited = (card: Card, at: number): string | undefined =>
  card.request === undefined
    ? undefined
    : formatWaiting((stopped.get(card) ?? at) - Date.parse(card.request.openedAt));
