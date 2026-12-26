import {
  type ReactNode,
  useEffect,
  useReducer,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { Button, Dialog, DialogTrigger, Popover } from "react-aria-components";
import { selectionStore } from "../../city/interaction/selection.ts";
import { movementLineCounts } from "../../city/movement/lineCounts.ts";
import type { ViewerContext } from "../../data/capabilities.ts";
import type { DataStore } from "../../data/store.ts";
import type { ProjectsSource } from "../../wiring/agentWords.ts";
import { AGENTS_BUTTON, drawer } from "../agent-list/drawer.ts";
import type { OverlayProps } from "../host/types.ts";
import { WaitingCount } from "./counts.tsx";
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
  /** The settings panel stands over this area while it is open. */
  readonly settingsOpen?: boolean;
}

/** How often the ages move on. */
const TICK_MS = 1000;
const nothing = () => {};

export function Reading(props: ReadingProps) {
  const { size, alone, store, projects, connectionOf, selection, mode, recent } = props;
  const { settingsOpen = false } = props;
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
  const opened = useRef<{ card: Card; counted: boolean } | null>(null);
  // Once a key opens something else in the sheet, the shortcuts' own way back takes over.
  useEffect(
    () =>
      selectionStore.subscribe(() => {
        const next = selectionStore.getSnapshot();
        const card = opened.current?.card;
        if (next === null || card === undefined) return;
        const same = next === card.agentId && selectionStore.getRequest() === card.request?.id;
        if (!same) opened.current = null;
      }),
    [],
  );
  useEffect(() => {
    if (selectedId !== null || opened.current === null) return;
    const from = opened.current;
    opened.current = null;
    const rows = [...(root.current?.querySelectorAll<HTMLElement>("[data-card]") ?? [])];
    const opener = from.counted
      ? counted.current
      : rows.find((r) => r.dataset.card === from.card.key);
    const near =
      opener ??
      root.current?.querySelector<HTMLElement>("button") ??
      document.querySelector<HTMLElement>(`[${AGENTS_BUTTON}]`);
    near?.focus();
  }, [selectedId]);
  const pick = (card: Card, byCount = false) => {
    opened.current = { card, counted: byCount };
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
  // The requests with no slot in the compact size, listed when asked for. The list is open only
  // while that is true and nothing else stands over it, and once shut it waits to be asked again.
  const compact = size === "compact" && !alone;
  const requests = cards.filter((card) => card.request !== undefined);
  const rest = compact ? requests.slice(2) : [];
  const drawerOpen = useSyncExternalStore(drawer.subscribe, drawer.getSnapshot);
  const [asked, setAsked] = useState(false);
  const open = asked && rest.length > 0 && selectedId === null && !drawerOpen && !settingsOpen;
  useEffect(() => {
    if (!asked || open) return;
    setAsked(false);
    // With nothing left to list, its button goes too and takes the keyboard with it.
    if (rest.length > 0) return;
    const near =
      root.current?.querySelector<HTMLElement>("[data-card]") ??
      document.querySelector<HTMLElement>(`[${AGENTS_BUTTON}]`);
    near?.focus();
  }, [asked, open, rest.length]);

  // Who the waiting lines leave to their counts: one count here, among what is read.
  const lines = useSyncExternalStore(
    movementLineCounts.subscribe,
    movementLineCounts.getSnapshot,
    movementLineCounts.getSnapshot,
  );
  const waiting = !alone && <WaitingCount counts={lines} />;
  const undrawn = alone && (
    <p className={styles.undrawn} role="status">
      The city cannot be drawn. Requests and agents are listed here.
    </p>
  );
  const frame = [styles.reading, alone ? styles.alone : "", mode === "history" ? styles.past : ""]
    .filter(Boolean)
    .join(" ");

  if (compact) {
    return (
      <div ref={root} className={`${styles.compact} ${mode === "history" ? styles.past : ""}`}>
        <div className={styles.slots} data-testid="compact-slots">
          {requests.slice(0, 2).map((card) => face(card))}
          {requests.length === 0 && <p className={styles.quiet}>Nothing needs you</p>}
        </div>
        <div className={styles.foot}>
          <div className={styles.change}>{recent}</div>
          {waiting}
          {rest.length > 0 && (
            <DialogTrigger isOpen={open} onOpenChange={setAsked}>
              <Button
                ref={counted}
                className={styles.more}
                aria-label={`${rest.length} more ${rest.length === 1 ? "request" : "requests"}`}
              >
                +{rest.length}
              </Button>
              <Popover placement="top end" className={styles.waiting} data-testid="compact-rest">
                <Dialog aria-label="More requests">
                  <ul className={styles.restRows}>
                    {rest.map((card) => (
                      <li key={card.key}>{face(card, true)}</li>
                    ))}
                  </ul>
                </Dialog>
              </Popover>
            </DialogTrigger>
          )}
        </div>
      </div>
    );
  }
  return (
    <div ref={root} className={frame} data-testid="reading-list">
      {undrawn}
      {waiting}
      {cards.map((card) => face(card))}
      {recent}
    </div>
  );
}
