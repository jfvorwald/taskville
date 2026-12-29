import {
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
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
import { isPointSource } from "../host/anchors.ts";
import type { OverlayProps } from "../host/types.ts";
import { Page } from "../page.ts";
import { WaitingCount } from "./counts.tsx";
import { useCovered } from "./covered.ts";
import { CardFace } from "./faces.tsx";
import { useFrames, useResized } from "./frame.ts";
import { useCardList, waited } from "./list.ts";
import { Marks, writeMarks } from "./Marks.tsx";
import { askers, chosenCards } from "./marks.ts";
import styles from "./miniature.module.css";
import { type Card, refsOf } from "./model.ts";
import { carded } from "./occupied.ts";
import { type Person, person } from "./reserved.ts";

// M11.18: the sizes under the one city (design "Size, density and access"): a reading list under a
// short city, two slots under a compact one, and the list alone where nothing can be drawn. The
// same cards, the same words and the same numbers; a row opens a look and answers nothing.

export interface ReadingProps
  extends Pick<OverlayProps, "selection" | "mode" | "surface" | "anchors"> {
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
const unfollowed = () => () => {};
const untroubled = () => false;

export function Reading(props: ReadingProps) {
  const { size, alone, store, projects, connectionOf, selection, mode, recent } = props;
  const { surface, anchors } = props;
  const { settingsOpen = false } = props;
  const { selectedId } = selection;
  const wanted = useSyncExternalStore(selectionStore.subscribe, selectionStore.getRequest);
  // A fed page that hears nothing does not say that nobody needs anything.
  const page = useContext(Page);
  const deaf = useSyncExternalStore(
    page?.troubled.subscribe ?? unfollowed,
    page?.troubled.getSnapshot ?? untroubled,
  );
  const { rows, breakTime, listed, heeded } = useCardList({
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

  const root = useRef<HTMLDivElement>(null);
  const covered = useCovered(root);
  const pick = (card: Card) => {
    // The host's selection names a person only; a request goes to the store beside it.
    if (card.request === undefined) selection.select(card.agentId);
    else selectionStore.select(card.agentId, card.request.id);
  };

  const now = store.now();
  const cards = listed(now);
  const chosen = chosenCards(cards, selectedId, heeded(wanted, cards));
  const face = (card: Card) => (
    <CardFace
      key={card.key}
      card={card}
      left={0}
      top={0}
      lit={chosen.has(card.key)}
      breakTime={breakTime}
      age={waited(card, now)}
      watch={nothing}
      onPick={pick}
      onPoint={nothing}
    />
  );
  // The number on each robot that asks, put there again whenever the city moves.
  const asking = alone ? [] : askers(cards);
  const layer = useRef<HTMLDivElement>(null);
  const draw = useRef(() => {});
  const measured = useFrames(anchors, layer, draw);
  const watch = useResized(
    useCallback(() => {
      measured.current.mark = undefined;
      draw.current();
    }, [measured]),
  );
  useLayoutEffect(() => {
    draw.current = () => {
      const view = anchors.getViewport();
      if (layer.current === null || view === null || !isPointSource(anchors)) return;
      const people = new Map<string, Person>();
      for (const row of rows) {
        const found = person(anchors, row.id, row.urgent);
        if (found !== undefined) people.set(row.id, found);
      }
      writeMarks(layer.current, asking, people, view, measured.current);
    };
    draw.current();
  });
  const marks = (
    <div ref={layer} className={`${styles.layer} ${styles.small}`}>
      <Marks asking={asking} watch={watch} />
    </div>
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
  // The requests with no slot in the compact size, listed when asked for. The list is open only
  // while that is true and nothing else stands over it, and once shut it waits to be asked again.
  const compact = size === "compact" && !alone;
  const requests = cards.filter((card) => card.request !== undefined);
  const rest = compact ? requests.slice(2) : [];
  // With no request the city takes the slots' room (tokens.css), and gives it back with the first.
  const quiet = compact && requests.length === 0;
  useLayoutEffect(() => {
    if (!quiet) return;
    const page = document.documentElement;
    page.toggleAttribute("data-nobody-asks", true);
    return () => page.removeAttribute("data-nobody-asks");
  }, [quiet]);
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
      <>
        {marks}
        <div
          ref={root}
          className={`${styles.compact} ${mode === "history" ? styles.past : ""}`}
          inert={covered}
        >
          <div className={styles.slots} data-testid="compact-slots">
            {requests.slice(0, 2).map((card) => face(card))}
            {requests.length === 0 && !deaf && <p className={styles.quiet}>Nothing needs you</p>}
          </div>
          <div className={styles.foot}>
            <div className={styles.change}>{recent}</div>
            {waiting}
            {rest.length > 0 && (
              <DialogTrigger isOpen={open} onOpenChange={setAsked}>
                <Button
                  className={styles.more}
                  data-holds={refsOf(rest)}
                  aria-label={`${rest.length} more ${rest.length === 1 ? "request" : "requests"}`}
                >
                  +{rest.length}
                </Button>
                <Popover placement="top end" className={styles.waiting} data-testid="compact-rest">
                  <Dialog aria-label="More requests">
                    <ul className={styles.restRows}>
                      {rest.map((card) => (
                        <li key={card.key}>{face(card)}</li>
                      ))}
                    </ul>
                  </Dialog>
                </Popover>
              </DialogTrigger>
            )}
          </div>
        </div>
      </>
    );
  }
  return (
    <>
      {marks}
      <div ref={root} className={frame} data-testid="reading-list" inert={covered}>
        {undrawn}
        {waiting}
        {cards.map((card) => face(card))}
        {page !== undefined && <page.More />}
        {recent}
      </div>
    </>
  );
}
