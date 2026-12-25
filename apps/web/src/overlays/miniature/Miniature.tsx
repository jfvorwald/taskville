import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useReducer,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { shouldClearOnEscape } from "../../city/interaction/escape.ts";
import { selectionStore } from "../../city/interaction/selection.ts";
import { movementLabels } from "../../city/movement/labels.ts";
import { type LineCountStore, movementLineCounts } from "../../city/movement/lineCounts.ts";
import type { ViewerContext } from "../../data/capabilities.ts";
import { type DataStore, dataStore } from "../../data/store.ts";
import { useOptionalSession } from "../../pairing/session.tsx";
import { type ProjectsSource, storeProjects } from "../../wiring/agentWords.ts";
import { formatWaiting } from "../action-card/format.ts";
import { openList } from "../agent-list/drawer.ts";
import { isPointSource } from "../host/anchors.ts";
import type { OverlayProps } from "../host/types.ts";
import { named, publishProjectNumbers } from "../project-picker/registry.ts";
import { getSettingsStore } from "../settings/store.ts";
import { countKey, countText } from "./counts.tsx";
import { CardFace, CardLine, Cuts, Sentence, tinted } from "./faces.tsx";
import { type LayoutResult, layoutCards, type Rect } from "./layout.ts";
import styles from "./miniature.module.css";
import { type Card, createCardModel } from "./model.ts";
import { crowd, occupied } from "./occupied.ts";
import { chrome, fileScreen, landmarks, type Person, person } from "./reserved.ts";

// M11.18: the cards beside the city at desktop size. A card invites a look; it answers nothing.

/** The one city at 1190 by 705 and larger (design "Size, density and access"). */
export const isDesktop = (viewport: { width: number; height: number } | null): boolean =>
  viewport !== null && viewport.width >= 1190 && viewport.height >= 705;

/** How often the ages move on and the rest of the page is read again. */
const TICK_MS = 250;
const ROW = { width: 340, height: 56 };
const EMPTY: LayoutResult = { placed: [], overflow: [] };
/** The cards are not drawn below the desktop size; an open request keeps its number all along. */
const NUMBERS = { live: new Map<string, number>(), history: new Map<string, number>() };

type Size = { readonly width: number; readonly height: number };
/** How long somebody has to stand before their card may move to them. */
const STOOD_MS = 700;

/** Where somebody was last drawn, since when, and whether their card was offered a move since. */
interface Standing {
  readonly x: number;
  readonly y: number;
  readonly since: number;
  offered: boolean;
}

/**
 * Those whose card may move now: each has arrived and stands still, and is asked once for that
 * arrival. `standing` remembers from one look to the next.
 */
function settled(
  standing: Map<string, Standing>,
  people: ReadonlyMap<string, Person>,
  now: number,
): Set<string> {
  const found = new Set<string>();
  for (const [id, { body }] of people) {
    const held = standing.get(id);
    if (held === undefined || Math.hypot(body.left - held.x, body.top - held.y) > 2) {
      standing.set(id, { x: body.left, y: body.top, since: now, offered: false });
    } else if (!held.offered && now - held.since >= STOOD_MS) {
      found.add(id);
    }
  }
  return found;
}

export interface MiniatureProps extends OverlayProps {
  store?: DataStore | undefined;
  /** The projects the words are read from, where `store` does not hold them as they are. */
  projects?: ProjectsSource | undefined;
  /** How each project is connected, where `store` does not say. */
  connectionOf?: ((projectId: string) => ViewerContext["connection"]) | undefined;
  lineCounts?: LineCountStore | undefined;
}

/** Tells when a card's size changes on its own, as when a font arrives. */
function useResized(changed: () => void) {
  const observer = useRef<ResizeObserver | null>(null);
  const watch = useCallback(
    (element: HTMLElement | null) => {
      if (element === null) return;
      observer.current ??= new ResizeObserver(changed);
      observer.current.observe(element);
      return () => observer.current?.unobserve(element);
    },
    [changed],
  );
  useEffect(() => () => observer.current?.disconnect(), []);
  return watch;
}

/** The size of every card drawn, by key. Read after the commit, so it is never a frame old. */
function sizesIn(layer: HTMLElement): Map<string, Size> {
  return new Map(
    [...layer.querySelectorAll<HTMLElement>("[data-card]")].map((card) => [
      card.dataset.card as string,
      { width: card.offsetWidth, height: card.offsetHeight },
    ]),
  );
}

export function Miniature({
  anchors,
  selection,
  mode,
  store = dataStore,
  projects,
  connectionOf,
  lineCounts = movementLineCounts,
}: MiniatureProps) {
  const paired = (useOptionalSession() ?? "") !== "";
  const rows = useSyncExternalStore(
    movementLabels.subscribe,
    movementLabels.getSnapshot,
    movementLabels.getSnapshot,
  );
  const settings = getSettingsStore();
  const { privacyMode, strictAttribution, breakTime } = useSyncExternalStore(
    settings.subscribe,
    settings.getSnapshot,
    settings.getSnapshot,
  );
  // The camera and every walker move the anchors.
  useSyncExternalStore(anchors.subscribe, anchors.getVersion, anchors.getVersion);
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

  const [model] = useState(() => createCardModel(NUMBERS));
  const own = useRef<ProjectsSource | null>(null);
  const ownStore = useRef(store);
  if (own.current === null || ownStore.current !== store) {
    own.current = named(storeProjects(store));
    ownStore.current = store;
  }
  const source = projects ?? own.current;
  const now = store.now();
  const counts = useSyncExternalStore(
    lineCounts.subscribe,
    lineCounts.getSnapshot,
    lineCounts.getSnapshot,
  );
  const counted = new Set(counts.flatMap((line) => line.ids));
  const all = model({
    rows,
    projects: source(),
    selectedId: selection.selectedId,
    privacy: privacyMode,
    strict: strictAttribution,
    history: mode === "history",
    paired,
    connectionOf: connectionOf ?? (() => store.getState().connection),
    now,
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  });
  // Behind a number there is no card; one who asks is drawn and has one.
  const cards = all.filter((card) => card.request !== undefined || !counted.has(card.agentId));

  const layer = useRef<HTMLDivElement>(null);
  const watch = useResized(bump);
  const [layout, setLayout] = useState<LayoutResult>(EMPTY);
  const shownLayout = useRef(EMPTY);
  const standing = useRef(new Map<string, Standing>());
  const [pointed, setPointed] = useState<string | null>(null);
  // The signs and the chrome: a line passes under them, so that their words stay readable.
  const [under, setUnder] = useState<readonly Rect[]>([]);
  const cut = useId();

  // After every render, once the DOM holds what it says and before it is shown: the city, the
  // page and the words may each have moved.
  useEffect(() => publishProjectNumbers(model.identities()));
  useLayoutEffect(() => {
    const root = layer.current;
    const viewport = anchors.getViewport();
    if (root === null || viewport === null || !isPointSource(anchors)) return;
    const people = new Map<string, Person>();
    for (const row of rows) {
      const found = person(anchors, row.id, row.urgent);
      if (found !== undefined) people.set(row.id, found);
    }
    const page = chrome(root);
    if (JSON.stringify(page) !== JSON.stringify(under)) setUnder(page);
    const reserved: Rect[] = [...page, ...fileScreen(root), ...landmarks(anchors)];
    for (const { body, palm } of people.values()) {
      reserved.push(body);
      if (palm !== undefined) reserved.push(palm);
    }
    // Someone out of view has no card: they are named in the row. A request keeps its card.
    const away = (card: Card) => {
      const seen = people.get(card.agentId);
      const gone = seen === undefined || seen.out === true;
      return card.request === undefined && gone ? card.key : undefined;
    };
    const elsewhere = cards.flatMap((card) => away(card) ?? []);
    const sizes = sizesIn(root);
    const arrived = settled(standing.current, people, performance.now());
    // Each count is a card at its own place, after the requests and before everyone else.
    const tallies = counts.flatMap((line) => {
      const at = anchors.projectPoint([line.x, line.y, line.z]);
      const key = countKey(line);
      const size = sizes.get(key);
      if (at === null || !at.visible || size === undefined) return [];
      return [{ key, size, at }];
    });
    const wanted = cards
      .filter((card) => away(card) === undefined && sizes.has(card.key))
      .map((card) => {
        // A card under the pointer, in focus or selected never moves under the viewer.
        const free = card.key !== pointed && card.agentId !== selection.selectedId;
        const settle = free && arrived.has(card.agentId);
        if (settle) (standing.current.get(card.agentId) as Standing).offered = true;
        return {
          id: card.key,
          ...(sizes.get(card.key) as Size),
          decision: card.request !== undefined,
          body: people.get(card.agentId)?.body,
          settle,
        };
      });
    const previous = new Map<string, { left: number; top: number }>(
      shownLayout.current.placed.map((c) => [c.id, c]),
    );
    for (const { key, size, at } of tallies) {
      previous.set(key, { left: at.x - size.width / 2, top: at.y - size.height / 2 });
    }
    const decisions = wanted.filter((card) => card.decision);
    const next = layoutCards({
      viewport,
      reserved,
      cards: [
        ...decisions,
        ...tallies.map(({ key, size, at }) => ({
          id: key,
          ...size,
          pinned: true,
          body: { left: at.x - 8, top: at.y - 8, right: at.x + 8, bottom: at.y + 8 },
        })),
        ...wanted.filter((card) => !card.decision),
      ],
      previous,
      row: ROW,
      listed: elsewhere.length > 0,
    });
    const left = [...next.overflow, ...elsewhere.filter((key) => !next.overflow.includes(key))];
    // A count with no free place stands on its own: nobody it counts may go unsaid.
    const crowded = tallies
      .filter(({ key }) => next.overflow.includes(key))
      .map(({ key, size, at }) => ({
        id: key,
        ...size,
        left: at.x - size.width / 2,
        top: at.y - size.height / 2,
      }));
    const result: LayoutResult = {
      placed: [...next.placed, ...crowded],
      overflow: cards.filter((card) => left.includes(card.key)).map((card) => card.key),
      ...(next.row === undefined ? {} : { row: next.row }),
    };
    crowd.set(
      [...people.values()].flatMap(({ body, palm }) =>
        palm === undefined ? [body] : [body, palm],
      ),
    );
    occupied.set([
      ...page,
      ...result.placed.map((c) => ({
        left: c.left,
        top: c.top,
        right: c.left + c.width,
        bottom: c.top + c.height,
      })),
      ...(result.row === undefined ? [] : [result.row]),
    ]);
    if (JSON.stringify(result) === JSON.stringify(shownLayout.current)) return;
    shownLayout.current = result;
    setLayout(result);
  });
  useEffect(
    () => () => {
      occupied.clear();
      crowd.clear();
    },
    [],
  );

  const [listOpen, setListOpen] = useState(false);
  const placed = new Map(layout.placed.map((c) => [c.id, c]));
  const unplaced = new Set(layout.overflow);
  const rest = cards.filter((card) => unplaced.has(card.key));
  const open = listOpen && rest.length > 0;
  const restButton = useRef<HTMLButtonElement>(null);
  // An open list takes the first Escape, before the recording, the panel and the city.
  useEffect(() => {
    if (!open) return;
    const close = (event: KeyboardEvent) => {
      if (!shouldClearOnEscape(event)) return;
      event.preventDefault();
      event.stopPropagation();
      setListOpen(false);
      restButton.current?.focus();
    };
    window.addEventListener("keydown", close, true);
    return () => window.removeEventListener("keydown", close, true);
  }, [open]);
  const lit = (card: Card) => card.key === pointed || card.agentId === selection.selectedId;
  // The same function all along, so that a card is not built again for it.
  const select = useRef(selection.select);
  select.current = selection.select;
  const pick = useCallback((card: Card) => {
    setListOpen(false);
    // The host's selection names a person only; a request goes to the store beside it.
    if (card.request === undefined) select.current(card.agentId);
    else selectionStore.select(card.agentId, card.request.id);
  }, []);

  return (
    <div ref={layer} className={styles.layer}>
      <svg className={styles.lines} aria-hidden="true">
        <Cuts id={cut} under={under} />
        <g mask={`url(#${cut})`}>
          {counts.map((count) => {
            const line = placed.get(countKey(count))?.line;
            if (line === undefined) return null;
            return (
              <g key={countKey(count)} className={styles.line} data-testid="count-line">
                <line className={styles.casing} {...line} />
                <line className={styles.stroke} {...line} />
              </g>
            );
          })}
          {cards.map((card) => {
            const line = placed.get(card.key)?.line;
            return line === undefined ? null : (
              <CardLine key={card.key} card={card} lit={lit(card)} {...line} />
            );
          })}
        </g>
      </svg>
      {cards.map((card) => {
        const at = unplaced.has(card.key) ? undefined : placed.get(card.key);
        return (
          <CardFace
            key={card.key}
            card={card}
            left={at?.left}
            top={at?.top}
            lit={lit(card)}
            breakTime={breakTime}
            age={
              card.request === undefined
                ? undefined
                : formatWaiting(now - Date.parse(card.request.openedAt))
            }
            watch={watch}
            onPick={pick}
            onPoint={setPointed}
          />
        );
      })}
      {counts.map((line) => {
        const key = countKey(line);
        const at = placed.get(key);
        return (
          <button
            type="button"
            key={key}
            ref={watch}
            className={`${styles.count} ${styles.laid}`}
            style={{
              transform: at === undefined ? undefined : `translate(${at.left}px, ${at.top}px)`,
              visibility: at === undefined ? "hidden" : "visible",
            }}
            data-card={key}
            data-testid="line-count"
            onClick={openList}
          >
            {countText(line)}
          </button>
        );
      })}
      {layout.row !== undefined && rest.length > 0 && (
        <button
          type="button"
          ref={restButton}
          className={styles.rest}
          style={{
            transform: `translate(${layout.row.left}px, ${layout.row.top}px)`,
            width: ROW.width,
            height: ROW.height,
          }}
          data-testid="miniature-overflow"
          data-urgent={rest.some((card) => card.request !== undefined) ? "true" : undefined}
          aria-expanded={open}
          onClick={() => setListOpen(!open)}
        >
          <span className={styles.restCount}>
            {rest.some((card) => card.request !== undefined)
              ? `${rest.filter((card) => card.request !== undefined).length} need you · `
              : ""}
            {rest.length} without a card
          </span>
          <span className={styles.restNames}>
            {rest.map((card, i) => (
              <bdi key={card.key} data-overflow-id={card.agentId}>
                {i > 0 ? ", " : ""}
                {card.name}
                {card.time === undefined ? "" : ` ${card.time}`}
              </bdi>
            ))}
          </span>
        </button>
      )}
      {open && layout.row !== undefined && (
        <ul
          className={styles.list}
          style={{
            left: layout.row.left,
            width: ROW.width,
            bottom: `calc(100% - ${layout.row.top - 8}px)`,
          }}
          data-testid="miniature-overflow-list"
          data-escape-first="true"
        >
          {rest.map((card) => (
            <li key={card.key}>
              <button
                type="button"
                className={
                  card.request === undefined ? styles.entry : `${styles.entry} ${styles.need}`
                }
                style={tinted(card)}
                data-agent-id={card.agentId}
                data-request={card.request?.id}
                onClick={() => pick(card)}
              >
                <span className={styles.who}>
                  {card.request !== undefined && (
                    <span className={styles.number}>{card.request.number}</span>
                  )}
                  <bdi className={styles.name}>{card.name}</bdi>
                  {card.time !== undefined && <span className={styles.time}>{card.time}</span>}
                  {card.project !== undefined && (
                    <span className={styles.where}>
                      <bdi className={styles.project}>{card.project}</bdi>
                    </span>
                  )}
                </span>
                <Sentence card={card} />
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
