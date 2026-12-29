import { useRef, useState, useSyncExternalStore } from "react";
import { type LabelStore, movementLabels } from "../../city/movement/labels.ts";
import type { Surface, ViewerContext } from "../../data/capabilities.ts";
import { UNTIMED } from "../../data/citySource.ts";
import type { DataStore } from "../../data/store.ts";
import { useOptionalSession } from "../../pairing/session.tsx";
import { type ProjectsSource, storeProjects } from "../../wiring/agentWords.ts";
import { formatWaiting } from "../action-card/format.ts";
import { setAsideNow } from "../action-card/target.ts";
import { named } from "../project-picker/registry.ts";
import { getSettingsStore } from "../settings/store.ts";
import { type Card, createCardModel } from "./model.ts";

// M11.18: the cards, whatever size draws them: beside the city, or as a list and slots under it.

/** One set of request numbers for the page, so that a request keeps its number at every size. */
const NUMBERS = { live: new Map<string, number>(), history: new Map<string, number>() };

/** Frees the numbers of projects that are not to stay, where projects come and go (M12.06). */
export function forgetNumbersOf(stays: (projectId: string) => boolean): void {
  for (const key of NUMBERS.live.keys()) {
    const [projectId] = JSON.parse(key.slice("request:".length)) as [string];
    if (!stays(projectId)) NUMBERS.live.delete(key);
  }
}

/** For a test that shares its page with others: no number has been given yet. */
export function forgetNumbers(): void {
  NUMBERS.live.clear();
  NUMBERS.history.clear();
}

/**
 * Until when a request is known to have waited (M11.45). While its project is not live nobody knows
 * whether it still does, and the city keeps the last time it was known: `knownAt`.
 */
export const knownUntil = (knownAt: number | undefined, at: number): number => knownAt ?? at;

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
  /** Every card there should be at `at`, best first. */
  const listed = (at: number): readonly Card[] =>
    model({
      rows,
      projects: source(),
      selectedId,
      privacy: privacyMode,
      strict: strictAttribution,
      history: mode === "history",
      surface,
      paired,
      connectionOf: connectionOf ?? (() => store.getState().connection),
      now: at,
      timeZone,
    });
  /**
   * The request asked for, where the panel keeps to it. Under strict attribution a guess asks
   * nobody, and the panel turns to another of the person's (`cardTarget`).
   */
  const heeded = (asked: string | undefined, cards: readonly Card[]): string | undefined => {
    if (asked === undefined || !strictAttribution) return asked;
    const at = cards.find((card) => card.agentId === selectedId)?.projectId;
    const requests = source().find(({ projectId }) => projectId === at)?.state.requests ?? {};
    return setAsideNow(requests, asked, true, undefined) ? undefined : asked;
  };
  return { rows, breakTime, listed, heeded };
}

/** How long a request has waited, as its card says it; nothing where nobody was told since when. */
export const waited = (card: Card, at: number): string | undefined =>
  card.request === undefined || (card.request.openedAt === UNTIMED && card.request.timed !== true)
    ? undefined
    : formatWaiting(knownUntil(card.request.knownAt, at) - Date.parse(card.request.openedAt));
