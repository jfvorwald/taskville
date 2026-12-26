import { useEffect, useRef } from "react";
import { selectionStore } from "../../city/interaction/selection.ts";
import { compareTimestamps } from "../../data/domain.ts";
import { projectSelection } from "../../data/project.ts";
import { AGENTS_BUTTON, drawer } from "../agent-list/drawer.ts";
import { type CardListProps, useCardList } from "../miniature/list.ts";
import type { Card } from "../miniature/model.ts";
import { useSettingsOpen, useToggleSettings } from "../settings/open.tsx";
import { getSettingsStore } from "../settings/store.ts";
import { singleKey, typing } from "./keys.ts";

// M11.18: the keys that open a request (1 to 9, N, Alt+Shift+N), Escape for the settings, and the
// way back for the keyboard from whatever was opened. None of them answers a request: they select,
// and the review card is where an answer is given.

/** A request open somewhere, as the attention news knows it, in its project's own IDs. */
export interface Waiting {
  readonly of: string;
  readonly agentId: string;
  readonly requestId: string;
  readonly since: string;
  /** Its agent or its request is a guess, which strict attribution does not show. */
  readonly guessed: boolean;
}

export interface ShortcutsProps extends CardListProps {
  /** Every open request of every project, oldest first. */
  readonly waiting: () => readonly Waiting[];
  /** Opens one as it is now, leaving a recording if one is shown. */
  readonly openLive: (of: string, agentId: string, requestId: string) => void;
  /** The project of a selected ID, where the city's IDs say more than the current project. */
  readonly current: (agentId: string) => string | undefined;
  /** The request on the open card, also where only its person was chosen. */
  readonly shown: () => string | undefined;
}

const compareText = (a: string, b: string) => (a < b ? -1 : Number(a > b));

/** Set while a key opens a request: no control was pressed to go back to. */
let keyed = false;

function byKey(open: () => void) {
  keyed = true;
  try {
    open();
  } finally {
    keyed = false;
  }
}

const shown = (node: HTMLElement | null): node is HTMLElement =>
  node?.isConnected === true &&
  node.getClientRects().length > 0 &&
  getComputedStyle(node).visibility !== "hidden" &&
  !node.matches(":disabled");

const find = (selector: string): HTMLElement | null =>
  [...document.querySelectorAll<HTMLElement>(selector)].find(shown) ?? null;

/**
 * What a card, a row of the list or a line of it is marked with, and the button of the cards that
 * have no place: those behind "+N" in a compact window, and those without a card beside the city.
 */
const OPENERS = "[data-card], [data-agent-id], [data-holds]";
const CARD = '[data-testid="agent-label"]';
const BUTTON = "[data-holds]";
/** The lists those buttons open, which go as a row of theirs is pressed. */
const ITS_LIST = '[data-testid="compact-rest"], [data-testid="miniature-overflow-list"]';

/** What was open last. */
interface Left {
  readonly agent: string;
  readonly request: string | undefined;
  readonly byKey: boolean;
  /** Pressed in the list of a button, so that the button stands for the row. */
  readonly listed: boolean;
}

/** Where the keyboard goes back to, when what opened the sheet is gone. */
function backFrom(left: Left, marks: readonly string[]): HTMLElement | null {
  // The request itself, wherever it is shown by now: its mark is its own, whatever its ID.
  for (const mark of marks) {
    const itself = find(`${CARD}[data-marks~="${mark}"]`) ?? find(`[data-holds~="${mark}"]`);
    if (itself !== null) return itself;
  }
  if (left.byKey) return find(`[${AGENTS_BUTTON}]`);
  return (
    (left.listed ? find(BUTTON) : null) ??
    find(`${CARD}[data-agent-id="${CSS.escape(left.agent)}"]`) ??
    find(CARD) ??
    find(`[${AGENTS_BUTTON}]`)
  );
}

/**
 * Gives the keyboard back when what was open goes: to what opened it, else to the same request or
 * person, else to the nearest control. Never to the page. `markOf` finds an open request, and
 * `idNow` says under which ID the open card's one is known by now.
 */
function useWayBack(
  markOf: (agentId: string, requestId: string) => string | undefined,
  idNow: () => string | undefined,
) {
  const latest = useRef({ markOf, idNow });
  latest.current = { markOf, idNow };
  useEffect(() => {
    let was = selectionStore.getSnapshot();
    let opener: HTMLElement | null = null;
    // The row a key led away from. The keyboard still on it was left there, not put there.
    let passed: HTMLElement | null = null;
    let last: Left = { agent: "", request: undefined, byKey: false, listed: false };
    let mark: string | undefined;
    let frame = 0;
    const marked = (id: string | undefined) =>
      last.request === undefined || id === undefined
        ? undefined
        : latest.current.markOf(last.agent, id);
    const unsubscribe = selectionStore.subscribe(() => {
      const next = selectionStore.getSnapshot();
      const active = document.activeElement;
      const held = active instanceof HTMLElement && active !== document.body ? active : null;
      if (next !== null) {
        let { listed } = last;
        if (keyed) {
          opener = null;
          listed = false;
          passed = held?.matches(OPENERS) ? held : null;
        } else if (was === null || held?.matches(OPENERS)) {
          opener = held;
          listed = held?.closest(ITS_LIST) != null;
          passed = null;
        }
        was = next;
        last = { agent: next, request: selectionStore.getRequest(), byKey: keyed, listed };
        mark = marked(last.request);
        return;
      }
      if (was === null) return;
      was = null;
      const from = opener;
      const left = last;
      // By the ID it was opened with, by the mark it had then, as its ID can have changed since, or
      // by the ID it has now, as it had no mark yet where it was opened out of a recording.
      const its = [marked(left.request), mark, marked(latest.current.idNow())].filter(
        (one) => one !== undefined,
      );
      opener = null;
      // After what was open has been taken away.
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        frame = requestAnimationFrame(() => {
          const now = document.activeElement;
          // Something else opened meanwhile keeps the keyboard where it is.
          if (selectionStore.getSnapshot() !== null) return;
          if (now !== null && now !== document.body && now !== passed) return;
          ((shown(from) ? from : null) ?? backFrom(left, its))?.focus();
        });
      });
    });
    return () => {
      cancelAnimationFrame(frame);
      unsubscribe();
    };
  }, []);
}

const altShiftN = (event: KeyboardEvent) =>
  event.code === "KeyN" &&
  event.altKey &&
  event.shiftKey &&
  !event.ctrlKey &&
  !event.metaKey &&
  !event.repeat &&
  !event.defaultPrevented &&
  !typing(event.target);

export function Shortcuts(props: ShortcutsProps) {
  const { listed } = useCardList(props);
  const settings = useSettingsOpen();
  const [settingsOpen, setSettingsOpen] = settings;
  // Settings' own way of closing, which gives the keyboard back to its button.
  const closeSettings = useToggleSettings(settings);
  const latest = useRef({ props, listed, settingsOpen, setSettingsOpen, closeSettings });
  latest.current = { props, listed, settingsOpen, setSettingsOpen, closeSettings };
  useWayBack(
    (agentId, requestId) =>
      listed(props.store.now())
        .find((card) => card.agentId === agentId && card.request?.id === requestId)
        ?.request?.marks.split(" ")[0],
    props.shown,
  );
  useEffect(() => {
    // The card stands where the settings and the list would.
    const clear = () => {
      latest.current.setSettingsOpen(false);
      drawer.set(false);
    };
    // Also in a recording, where the card only reads: no key there leaves it but N.
    const open = (card: Card) => {
      const { request } = card;
      if (request === undefined) return;
      clear();
      byKey(() => selectionStore.select(card.agentId, request.id));
    };
    const cards = () =>
      latest.current
        .listed(latest.current.props.store.now())
        .filter((card) => card.request !== undefined)
        .sort((a, b) => Number(a.request?.number) - Number(b.request?.number));
    /** Every project's open requests: those on the cards, and the news of those elsewhere. */
    const everywhere = () => {
      const { props: now } = latest.current;
      // A recording's cards are not what is waiting now.
      const here = now.mode === "live" ? latest.current.listed(now.store.now()) : [];
      const strict = getSettingsStore().getSnapshot().strictAttribution;
      const covered = new Set(here.map((card) => card.projectId));
      const news = now.waiting();
      // The news' time for every request it knows: a project's own record can give another, and
      // the order would change with the project shown.
      const told = new Map(news.map((one) => [`${one.of} ${one.requestId}`, one.since]));
      const since = (of: string, { id, openedAt }: { id: string; openedAt: string }) =>
        told.get(`${of} ${id}`) ?? openedAt;
      return [
        ...here.flatMap((card) => {
          const { request } = card;
          if (request === undefined) return [];
          const of = card.projectId ?? projectSelection.getState().projectId;
          return [{ of, id: request.id, since: since(of, request), open: () => open(card) }];
        }),
        ...news
          .filter((one) => !covered.has(one.of) && !(strict && one.guessed))
          .map((one) => ({
            of: one.of,
            id: one.requestId,
            since: one.since,
            open: () => {
              clear();
              byKey(() => latest.current.props.openLive(one.of, one.agentId, one.requestId));
            },
          })),
      ].sort(
        // Made at the same moment, they keep one order whichever project is shown.
        (a, b) =>
          compareTimestamps(a.since, b.since) || compareText(a.of, b.of) || compareText(a.id, b.id),
      );
    };
    const cycle = () => {
      const all = everywhere();
      const selected = selectionStore.getSnapshot();
      const shown = latest.current.props.shown();
      const of =
        (selected === null ? undefined : latest.current.props.current(selected)) ??
        projectSelection.getState().projectId;
      // A request is known by its project and its ID: projects repeat each other's.
      const at = selected === null ? -1 : all.findIndex((one) => one.of === of && one.id === shown);
      all[(at + 1) % all.length]?.open();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        const { settingsOpen: isOpen, closeSettings: close } = latest.current;
        // The list and the overflow stand over the settings and take the key first.
        if (!isOpen || event.defaultPrevented || typing(event.target)) return;
        if (drawer.getSnapshot() || document.querySelector("[data-escape-first]") !== null) return;
        event.preventDefault();
        event.stopPropagation();
        close();
        return;
      }
      const key = singleKey(event);
      if (key === "n" || altShiftN(event)) {
        event.preventDefault();
        cycle();
        return;
      }
      if (key === null || !/^[1-9]$/u.test(key)) return;
      const card = cards().find((c) => c.request?.number === Number(key));
      if (card === undefined) return;
      event.preventDefault();
      open(card);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);
  return null;
}
