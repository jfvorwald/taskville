import { type ReactNode, useEffect, useLayoutEffect, useReducer, useRef } from "react";
import { selectionStore } from "../../city/interaction/selection.ts";
import type { ViewerContext } from "../../data/capabilities.ts";
import type { DataStore } from "../../data/store.ts";
import type { ProjectsSource } from "../../wiring/agentWords.ts";
import { AGENTS_BUTTON } from "../agent-list/drawer.ts";
import type { OverlayProps } from "../host/types.ts";
import { CardFace } from "./faces.tsx";
import { useCardList, waited } from "./list.ts";
import styles from "./miniature.module.css";
import type { Card } from "./model.ts";
import { carded } from "./occupied.ts";

// M11.18: the sizes under the one city (design "Size, density and access"): a reading list under a
// short city, two slots under a compact one, and the list alone where nothing can be drawn. The
// same cards, the same words and the same numbers; a row opens a look and answers nothing.

export interface ReadingProps extends Pick<OverlayProps, "selection" | "mode" | "surface"> {
  /** `compact` is the height below 540; `alone` is where the city cannot be drawn. */
  readonly size: "reading" | "compact";
  readonly alone: boolean;
  readonly store: DataStore;
  readonly projects?: ProjectsSource | undefined;
  readonly connectionOf?: ((projectId: string) => ViewerContext["connection"]) | undefined;
  /** The foot's one sentence, which stands at the end of the list here. */
  readonly recent: ReactNode;
}

/** How often the ages move on. */
const TICK_MS = 1000;
const nothing = () => {};

export function Reading(props: ReadingProps) {
  const { size, alone, store, projects, connectionOf, selection, mode, recent } = props;
  const { surface } = props;
  const { selectedId } = selection;
  const { breakTime, listed } = useCardList({
    store,
    projects,
    connectionOf,
    selectedId,
    mode,
    surface,
  });
  const [, bump] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    const unsubscribe = store.subscribe(bump);
    const other = projects?.subscribe?.(bump);
    const timer = setInterval(bump, TICK_MS);
    bump();
    return () => {
      unsubscribe();
      other?.();
      clearInterval(timer);
    };
  }, [store, projects]);

  // What opened the sheet takes the keyboard back when the sheet goes: the row, or the counted
  // button. Where that has gone, the nearest control does, never the page.
  const root = useRef<HTMLDivElement>(null);
  const counted = useRef<HTMLButtonElement>(null);
  const opened = useRef<{ key: string; counted: boolean } | null>(null);
  useEffect(() => {
    if (selectedId !== null || opened.current === null) return;
    const from = opened.current;
    opened.current = null;
    const rows = [...(root.current?.querySelectorAll<HTMLElement>("[data-card]") ?? [])];
    const opener = from.counted ? counted.current : rows.find((r) => r.dataset.card === from.key);
    const near =
      opener ??
      root.current?.querySelector<HTMLElement>("button") ??
      document.querySelector<HTMLElement>(`[${AGENTS_BUTTON}]`);
    near?.focus();
  }, [selectedId]);
  const pick = (card: Card, byCount = false) => {
    opened.current = { key: card.key, counted: byCount };
    // The host's selection names a person only; a request goes to the store beside it.
    if (card.request === undefined) selection.select(card.agentId);
    else selectionStore.select(card.agentId, card.request.id);
  };

  const now = store.now();
  const cards = listed(now);
  const face = (card: Card) => (
    <CardFace
      key={card.key}
      card={card}
      left={0}
      top={0}
      lit={card.agentId === selectedId}
      breakTime={breakTime}
      age={waited(card, now)}
      watch={nothing}
      onPick={(picked) => pick(picked)}
      onPoint={nothing}
    />
  );
  // Who has a row or a slot here has a card: the city's signs give way to it.
  useLayoutEffect(() => {
    const shown =
      size === "compact" && !alone
        ? cards.filter((card) => card.request !== undefined).slice(0, 2)
        : cards;
    carded.ids = new Set(shown.map((card) => card.agentId));
  });
  useEffect(
    () => () => {
      carded.ids = new Set();
    },
    [],
  );
  const undrawn = alone && (
    <p className={styles.undrawn} role="status">
      The city cannot be drawn. Requests and agents are listed here.
    </p>
  );
  const frame = [styles.reading, alone ? styles.alone : "", mode === "history" ? styles.past : ""]
    .filter(Boolean)
    .join(" ");

  if (size === "compact" && !alone) {
    const requests = cards.filter((card) => card.request !== undefined);
    const next = requests[2];
    const more = requests.length - 2;
    return (
      <div ref={root} className={`${styles.compact} ${mode === "history" ? styles.past : ""}`}>
        <div className={styles.slots} data-testid="compact-slots">
          {requests.slice(0, 2).map(face)}
          {requests.length === 0 && <p className={styles.quiet}>Nothing needs you</p>}
        </div>
        <div className={styles.foot}>
          <div className={styles.change}>{recent}</div>
          {next !== undefined && (
            <button
              type="button"
              className={styles.more}
              aria-label={`${more} more ${more === 1 ? "request" : "requests"}: open request ${next.request?.number}`}
              ref={counted}
              onClick={() => pick(next, true)}
            >
              +{more}
            </button>
          )}
        </div>
      </div>
    );
  }
  return (
    <div ref={root} className={frame} data-testid="reading-list">
      {undrawn}
      {cards.map(face)}
      {recent}
    </div>
  );
}
