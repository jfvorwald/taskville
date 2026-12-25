import {
  type CSSProperties,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useReducer,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { breakNote } from "../../city/agents/label.ts";
import { shouldClearOnEscape } from "../../city/interaction/escape.ts";
import { selectionStore } from "../../city/interaction/selection.ts";
import { movementLabels } from "../../city/movement/labels.ts";
import type { ViewerContext } from "../../data/capabilities.ts";
import { type DataStore, dataStore } from "../../data/store.ts";
import { useOptionalSession } from "../../pairing/session.tsx";
import { type ProjectsSource, storeProjects } from "../../wiring/agentWords.ts";
import { formatWaiting } from "../action-card/format.ts";
import { isPointSource } from "../host/anchors.ts";
import type { OverlayProps } from "../host/types.ts";
import { named, projectTint } from "../project-picker/registry.ts";
import { getSettingsStore } from "../settings/store.ts";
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

/** What the card says is happening, or is asked. */
function Sentence({ card }: { card: Card }) {
  return (
    <span className={styles.action}>
      {card.need !== undefined && <span className={styles.unseen}>{card.need} · </span>}
      {card.action}
    </span>
  );
}

/** The card's project colour, for its time, its mark and its line. */
const tinted = ({ projectId }: Card): CSSProperties =>
  projectId === undefined ? {} : ({ "--tv-project": projectTint(projectId) } as CSSProperties);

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
  const cards = model({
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
    const away = (card: Card) =>
      card.request === undefined && !people.has(card.agentId) ? card.key : undefined;
    const elsewhere = cards.flatMap((card) => away(card) ?? []);
    const sizes = sizesIn(root);
    const arrived = settled(standing.current, people, performance.now());
    const next = layoutCards({
      viewport,
      reserved,
      cards: cards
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
        }),
      previous: new Map(shownLayout.current.placed.map((c) => [c.id, c])),
      row: ROW,
      listed: elsewhere.length > 0,
    });
    const left = [...next.overflow, ...elsewhere.filter((key) => !next.overflow.includes(key))];
    const result: LayoutResult = {
      placed: next.placed,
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
  const pick = (card: Card) => {
    setListOpen(false);
    // The host's selection names a person only; a request goes to the store beside it.
    if (card.request === undefined) selection.select(card.agentId);
    else selectionStore.select(card.agentId, card.request.id);
  };

  return (
    <div ref={layer} className={styles.layer}>
      <svg className={styles.lines} aria-hidden="true">
        <mask id={cut} maskUnits="userSpaceOnUse" x="0" y="0" width="100%" height="100%">
          <rect width="100%" height="100%" fill="white" />
          {under.map((r) => (
            <rect
              key={`${r.left} ${r.top} ${r.right}`}
              data-testid="miniature-cut"
              x={r.left}
              y={r.top}
              width={r.right - r.left}
              height={r.bottom - r.top}
              fill="black"
            />
          ))}
        </mask>
        <g mask={`url(#${cut})`}>
          {cards.map((card) => {
            const line = placed.get(card.key)?.line;
            if (line === undefined) return null;
            const to = { x1: line.x1, y1: line.y1, x2: line.x2, y2: line.y2 };
            return (
              <g
                key={card.key}
                className={card.request === undefined ? styles.line : styles.needLine}
                style={tinted(card)}
                data-lit={lit(card) ? "true" : undefined}
                data-testid="miniature-line"
                data-for={card.agentId}
                data-x={line.x1}
                data-y={line.y1}
              >
                <line className={styles.casing} {...to} />
                <line className={styles.stroke} {...to} />
                <circle cx={line.x1} cy={line.y1} r="2.5" />
              </g>
            );
          })}
        </g>
      </svg>
      {cards.map((card) => {
        // One with no place stays drawn and hidden, so that it can still be measured.
        const at = unplaced.has(card.key) ? undefined : placed.get(card.key);
        const { request } = card;
        const note = breakTime ? breakNote(card.action, card.onBreak) : null;
        return (
          <button
            type="button"
            key={card.key}
            ref={watch}
            className={request === undefined ? styles.card : `${styles.card} ${styles.need}`}
            style={{
              ...tinted(card),
              transform: at === undefined ? undefined : `translate(${at.left}px, ${at.top}px)`,
              visibility: at === undefined ? "hidden" : "visible",
            }}
            data-card={card.key}
            data-testid="agent-label"
            data-agent-id={card.agentId}
            data-state={card.state}
            data-urgent={card.urgent ? "true" : undefined}
            data-request={request?.id}
            data-lit={lit(card) ? "true" : undefined}
            onClick={() => pick(card)}
            onPointerEnter={() => setPointed(card.key)}
            onPointerLeave={() => setPointed(null)}
            onFocus={() => setPointed(card.key)}
            onBlur={() => setPointed(null)}
          >
            <span className={styles.who}>
              {request === undefined ? (
                <span className={styles.mark} aria-hidden="true" />
              ) : (
                <span className={styles.number}>{request.number}</span>
              )}
              <bdi className={styles.name}>{card.name}</bdi>
              {card.time !== undefined && <span className={styles.time}>{card.time}</span>}
              <span className={styles.where}>
                {card.project !== undefined && <bdi className={styles.project}>{card.project}</bdi>}
                {request !== undefined && (
                  <span className={styles.age}>
                    {formatWaiting(now - Date.parse(request.openedAt))}
                  </span>
                )}
              </span>
            </span>
            <Sentence card={card} />
            {request?.offer !== undefined && <span className={styles.offer}>{request.offer}</span>}
            {card.second.map((text) => (
              <span key={text} className={styles.detail}>
                {text}
              </span>
            ))}
            {card.stopped !== undefined && (
              <span className={styles.detail} data-testid="agent-label-stopped">
                {card.stopped}
              </span>
            )}
            {note !== null && (
              <span className={styles.detail} data-testid="agent-label-on-break">
                {note}
              </span>
            )}
            {card.onTheWay && <span className={styles.detail}>on the way</span>}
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
