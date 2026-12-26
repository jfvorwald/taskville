import { type ReactNode, useEffect, useReducer, useRef, useState } from "react";
import { shouldClearOnEscape } from "../../city/interaction/escape.ts";
import { selectionStore } from "../../city/interaction/selection.ts";
import type { ViewerContext } from "../../data/capabilities.ts";
import type { DataStore } from "../../data/store.ts";
import type { ProjectsSource } from "../../wiring/agentWords.ts";
import { AGENTS_BUTTON, drawer } from "../agent-list/drawer.ts";
import type { OverlayProps } from "../host/types.ts";
import { CardFace } from "./faces.tsx";
import { useCardList, waited } from "./list.ts";
import styles from "./miniature.module.css";
import type { Card } from "./model.ts";

// M11.18: the sizes under the one city (design "Size, density and access"): a reading list under a
// short city, two slots under a compact one, and the list alone where nothing can be drawn. The
// same cards, the same words and the same numbers; a row opens a look and answers nothing.

export interface ReadingProps extends Pick<OverlayProps, "selection" | "mode"> {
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
  const { selectedId } = selection;
  const { breakTime, listed } = useCardList({
    store,
    projects,
    connectionOf,
    selectedId,
    mode,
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
  // The compact size's list of the requests with no slot. It gives way to whatever else opens.
  const [listOpen, setListOpen] = useState(false);
  const restList = useRef<HTMLUListElement>(null);
  useEffect(() => {
    if (selectedId !== null) setListOpen(false);
  }, [selectedId]);
  useEffect(() => {
    if (!listOpen) return;
    restList.current?.querySelector<HTMLElement>("button")?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (!shouldClearOnEscape(event)) return;
      event.preventDefault();
      event.stopPropagation();
      setListOpen(false);
      counted.current?.focus();
    };
    const outside = ({ target }: PointerEvent) => {
      const inside = [restList.current, counted.current].some((el) => el?.contains(target as Node));
      if (!inside) setListOpen(false);
    };
    const off = drawer.subscribe(() => {
      if (drawer.getSnapshot()) setListOpen(false);
    });
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("pointerdown", outside, true);
    return () => {
      off();
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("pointerdown", outside, true);
    };
  }, [listOpen]);
  const pick = (card: Card, byCount = false) => {
    setListOpen(false);
    opened.current = { key: card.key, counted: byCount };
    // The host's selection names a person only; a request goes to the store beside it.
    if (card.request === undefined) selection.select(card.agentId);
    else selectionStore.select(card.agentId, card.request.id);
  };

  const now = store.now();
  const cards = listed(now);
  const face = (card: Card, byCount = false) => (
    <CardFace
      key={card.key}
      card={card}
      left={0}
      top={0}
      lit={card.agentId === selectedId}
      breakTime={breakTime}
      age={waited(card, now)}
      watch={nothing}
      onPick={(picked) => pick(picked, byCount)}
      onPoint={nothing}
    />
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
    const rest = requests.slice(2);
    const past = mode === "history" ? styles.past : "";
    return (
      <>
        <div ref={root} className={`${styles.compact} ${past}`}>
          <div className={styles.slots} data-testid="compact-slots">
            {requests.slice(0, 2).map((card) => face(card))}
            {requests.length === 0 && <p className={styles.quiet}>Nothing needs you</p>}
          </div>
          <div className={styles.foot}>
            <div className={styles.change}>{recent}</div>
            {rest.length > 0 && (
              <button
                type="button"
                className={styles.more}
                aria-label={`${rest.length} more ${rest.length === 1 ? "request" : "requests"}`}
                aria-expanded={listOpen}
                ref={counted}
                onClick={() => setListOpen((open) => !open)}
              >
                +{rest.length}
              </button>
            )}
          </div>
        </div>
        {listOpen && rest.length > 0 && (
          <ul
            ref={restList}
            className={`${styles.waiting} ${past}`}
            data-testid="compact-rest"
            data-escape-first="true"
          >
            {rest.map((card) => (
              <li key={card.key}>{face(card, true)}</li>
            ))}
          </ul>
        )}
      </>
    );
  }
  return (
    <div ref={root} className={frame} data-testid="reading-list">
      {undrawn}
      {cards.map((card) => face(card))}
      {recent}
    </div>
  );
}
