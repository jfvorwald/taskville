import {
  memo,
  type KeyboardEvent as ReactKeyboardEvent,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
} from "react";
import { Button, GridList, GridListItem } from "react-aria-components";
import { TeamTaskQueue } from "../../city/crew/teams/TeamTaskQueue.tsx";
import { shouldClearOnEscape } from "../../city/interaction/escape.ts";
import { selectionStore } from "../../city/interaction/selection.ts";
import { movementLabels } from "../../city/movement/labels.ts";
import { type DataStore, dataStore } from "../../data/store.ts";
import { useDesktop } from "../header/desktop.ts";
import { singleKey } from "../header/keys.ts";
import { InteractiveRegion } from "../host/InteractiveRegion.tsx";
import type { OverlayDefinition, OverlayProps } from "../host/types.ts";
import { useCovered } from "../miniature/covered.ts";
import { tinted } from "../miniature/faces.tsx";
import { useCardList } from "../miniature/list.ts";
import type { Card } from "../miniature/model.ts";
import { Page } from "../page.ts";
import { getSettingsStore } from "../settings/store.ts";
import styles from "./agent-list.module.css";
import { DrawerHost, drawer, openList, returnFocus } from "./drawer.ts";
import { type AgentListRow, agentListRows } from "./rows.ts";
import { ListSource } from "./source.ts";

const SHEETS = '[data-testid="action-card"], [data-testid="agent-panel"]';
const GUIDE_URL = "https://github.com/jfvorwald/taskville#try-it";

function Command({ command }: { command: string }) {
  return (
    <span className={styles.command}>
      <code>{command}</code>
      <Button
        className={styles.copy}
        aria-label={`Copy ${command}`}
        onPress={() => void navigator.clipboard?.writeText(command)}
      >
        Copy
      </Button>
    </span>
  );
}

/** The project, by name and colour, and where a request can be answered. */
function Where({ card }: { card: Card | undefined }) {
  if (card?.project === undefined && card?.request?.offer === undefined && !card?.rig) return null;
  return (
    <span className={styles.where} style={tinted(card)}>
      {card.project !== undefined && <bdi className={styles.project}>{card.project}</bdi>}
      {card.rig !== undefined && <bdi>{card.rig}</bdi>}
      {card.request?.offer !== undefined && <span>{card.request.offer}</span>}
    </span>
  );
}

function EmptyGuidance() {
  return (
    <section className={styles.guidance} aria-label="Get agents">
      <p>
        To see the city at work, run <Command command="taskville demo" />
      </p>
      <p>
        <a href={GUIDE_URL} target="_blank" rel="noopener noreferrer">
          User guide
        </a>
      </p>
      <p>
        To watch your Claude Code sessions, run <Command command="taskville init" /> in your
        repository.
      </p>
    </section>
  );
}

/** One row and what the cards say of its person, if the list shows. */
interface Item extends AgentListRow {
  readonly card: Card | undefined;
}

const NONE: readonly Card[] = [];

/**
 * The rows with their cards. A row that says what it said is the very row it was, which the list
 * then does not draw again (M11.49).
 */
function useItems(rows: readonly AgentListRow[], cards: readonly Card[]): readonly Item[] {
  const held = useRef(new Map<string, Item>());
  return useMemo(() => {
    const facts = new Map<string, Card>();
    for (const card of cards) {
      if (facts.get(card.agentId)?.request === undefined) facts.set(card.agentId, card);
    }
    const next = new Map<string, Item>();
    const items = rows.map((row) => {
      const card = facts.get(row.id);
      const before = held.current.get(row.id);
      const same =
        before !== undefined &&
        before.card === card &&
        (Object.keys(row) as (keyof AgentListRow)[]).every((key) => before[key] === row[key]) &&
        Object.keys(before).length === Object.keys(row).length + 1;
      const item = same ? before : { ...row, card };
      next.set(row.id, item);
      return item;
    });
    held.current = next;
    return items;
  }, [rows, cards]);
}

/** The list itself, drawn again only when a row, the selection or what it says when empty has. */
const Rows = memo(function Rows({
  items,
  selectedKeys,
  choose,
  guide,
}: {
  items: readonly Item[];
  selectedKeys: string[];
  choose: (id: string) => void;
  /** An empty list says how to get agents, where something can be run from this page. */
  guide: boolean;
}) {
  return (
    <GridList
      aria-label="Agents"
      data-testid="agent-list"
      className={styles.list}
      selectionMode="single"
      selectionBehavior="toggle"
      // Escape belongs to what is on top, not to the selection.
      escapeKeyBehavior="none"
      selectedKeys={selectedKeys}
      onSelectionChange={(keys) => {
        // Emptying the set (clicking the selected row again) must not clear the city selection.
        const [key] = keys === "all" ? [] : keys;
        const held = selectedKeys[0];
        if (key !== undefined) choose(String(key));
        else if (held !== undefined) choose(held);
      }}
      onAction={(key) => choose(String(key))}
      items={items}
      renderEmptyState={() =>
        guide ? <EmptyGuidance /> : <p className={styles.empty}>No agents yet</p>
      }
    >
      {(row) => (
        <GridListItem
          id={row.id}
          textValue={row.description}
          className={styles.row}
          data-agent-id={row.id}
          data-urgent={row.urgent ? "true" : undefined}
        >
          <span className={styles.name}>
            {/* A right-to-left name keeps its direction to itself. */}
            <bdi>{row.name}</bdi>
            {row.kind !== undefined && <span className={styles.kind}> {row.kind}</span>}
          </span>
          <span className={styles.status}>{row.detail}</span>
          <Where card={row.card} />
        </GridListItem>
      )}
    </GridList>
  );
});

/**
 * The scene's agents as a list for keyboard and screen reader users. One tab stop, arrows move
 * between rows, Enter selects the agent in the city, and the selected row is aria-selected. It reads the same rows as the world labels.
 */
export function AgentList({
  mode,
  surface,
  selection,
  store,
}: OverlayProps & { store?: DataStore }) {
  const wide = useDesktop();
  const page = useContext(Page);
  const hosted = useContext(DrawerHost);
  const desktop = wide || hosted;
  const open = useSyncExternalStore(drawer.subscribe, drawer.getSnapshot);
  const list = useRef<HTMLDivElement>(null);
  const covered = useCovered(list);
  // Closed at the start, and again for whoever mounts it next.
  useEffect(() => () => drawer.set(false), []);
  // L opens the list and hands it the keyboard; pressed again, it closes it.
  useEffect(() => {
    if (!desktop) return;
    const onKey = (event: KeyboardEvent) => {
      if (singleKey(event) !== "l") return;
      event.preventDefault();
      if (drawer.getSnapshot()) drawer.set(false);
      else openList();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [desktop]);
  // The open list takes Escape before what is under it: a card, a panel, the recording.
  useEffect(() => {
    if (!desktop || !open) return;
    const onKey = (event: KeyboardEvent) => {
      if (!shouldClearOnEscape(event)) return;
      // Under the desktop size a request's sheet lies over the drawer: it is on top, and closes.
      if (!wide && document.querySelector(SHEETS) !== null) return;
      event.preventDefault();
      event.stopPropagation();
      drawer.set(false);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [desktop, open, wide]);
  useEffect(() => returnFocus(() => list.current?.parentElement ?? null), []);
  // What the cards say of each person, read only while the list shows.
  const source = useContext(ListSource);
  const everyone = source?.labels ?? movementLabels;
  const labels = useSyncExternalStore(
    everyone.subscribe,
    everyone.getSnapshot,
    everyone.getSnapshot,
  );
  const settings = getSettingsStore();
  const { breakTime } = useSyncExternalStore(
    settings.subscribe,
    settings.getSnapshot,
    settings.getSnapshot,
  );
  const rows = useMemo(() => agentListRows(labels, breakTime), [labels, breakTime]);
  const selectedId = selection.selectedId;
  const selectedKeys = useMemo(() => (selectedId === null ? [] : [selectedId]), [selectedId]);
  const shownStore = source?.store ?? store ?? dataStore;
  const { listed } = useCardList({
    store: shownStore,
    projects: source?.projects,
    connectionOf: source?.connectionOf,
    labels: source?.labels,
    selectedId,
    mode,
    surface,
  });
  const items = useItems(rows, !desktop || open ? listed(shownStore.now()) : NONE);
  // A row that offers an answer opens that very request, not whichever the person asked last.
  const pick = useRef((_id: string) => {});
  pick.current = (id: string) => {
    const card = items.find((item) => item.id === id)?.card;
    if (card?.request === undefined) selection.select(id);
    else selectionStore.select(card.agentId, card.request.id);
  };
  const choose = useCallback((id: string) => pick.current(id), []);
  // While a row is selected, React Aria's list no longer acts on Enter.
  const onEnter = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const id = event.target instanceof HTMLElement ? event.target.dataset.agentId : undefined;
    if (event.key !== "Enter" || id === undefined) return;
    event.preventDefault();
    event.stopPropagation();
    // Held down, it must not open a request that comes in meanwhile.
    if (!event.repeat) choose(id);
  };
  return (
    <InteractiveRegion
      className={desktop ? `${styles.panel} ${styles.drawer}` : styles.panel}
      hidden={desktop && !open}
    >
      <div ref={list} className={styles.body} inert={covered} onKeyDownCapture={onEnter}>
        {desktop && (
          <div className={styles.head}>
            <h2>Agents</h2>
            <button
              type="button"
              aria-label="Close the agent list"
              onClick={() => drawer.set(false)}
            >
              ×
            </button>
          </div>
        )}
        <Rows
          items={items}
          selectedKeys={selectedKeys}
          choose={choose}
          // Nothing is run from a fed page.
          guide={mode === "live" && page === undefined}
        />
        {page !== undefined && <page.More />}
        <div className={styles.queues}>
          <TeamTaskQueue
            {...(store === undefined ? {} : { store: source?.store ?? store })}
            surface={surface}
          />
        </div>
      </div>
    </InteractiveRegion>
  );
}

export const agentListOverlay: OverlayDefinition = {
  id: "agent-list",
  slot: "timeline",
  modes: ["live", "history"],
  Component: AgentList,
};
