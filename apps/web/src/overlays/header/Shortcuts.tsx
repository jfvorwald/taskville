import { useEffect, useRef } from "react";
import { selectionStore } from "../../city/interaction/selection.ts";
import { AGENTS_BUTTON, drawer } from "../agent-list/drawer.ts";
import { type CardListProps, useCardList } from "../miniature/list.ts";
import type { Card } from "../miniature/model.ts";
import { useSettingsOpen } from "../settings/open.tsx";
import { singleKey, typing } from "./keys.ts";

// M11.18: the keys that open a request (1 to 9, N, Alt+Shift+N), Escape for the settings, and the
// way back for the keyboard from whatever was opened. None of them answers a request: they select,
// and the review card is where an answer is given.

export interface ShortcutsProps extends CardListProps {
  /** Opens a recorded request as it is now, leaving the recording. */
  readonly openRecorded: (card: Card) => void;
  /** Opens whoever has waited longest, for requests that no card here holds. */
  readonly openOldest: () => void;
}

const shown = (node: HTMLElement | null): node is HTMLElement =>
  node !== null && node.isConnected && node.getClientRects().length > 0;

const find = (selector: string): HTMLElement | null =>
  [...document.querySelectorAll<HTMLElement>(selector)].find(shown) ?? null;

/** What a card, a row of the list or a line of it is marked with. */
const OPENERS = "[data-card], [data-agent-id]";

/**
 * Gives the keyboard back when what was open goes: to what opened it, else the card of the same
 * request or person, else the nearest control. Never to the page.
 */
function useWayBack() {
  useEffect(() => {
    let was = selectionStore.getSnapshot();
    let opener: HTMLElement | null = null;
    let last = { agent: "", request: undefined as string | undefined };
    let frame = 0;
    const unsubscribe = selectionStore.subscribe(() => {
      const next = selectionStore.getSnapshot();
      const active = document.activeElement;
      const held = active instanceof HTMLElement && active !== document.body ? active : null;
      if (next !== null) {
        if (was === null || held?.matches(OPENERS)) opener = held;
        was = next;
        last = { agent: next, request: selectionStore.getRequest() };
        return;
      }
      if (was === null) return;
      was = null;
      const from = opener;
      const left = last;
      opener = null;
      // After what was open has been taken away.
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        frame = requestAnimationFrame(() => {
          const now = document.activeElement;
          if (now !== null && now !== document.body) return;
          const card = '[data-testid="agent-label"]';
          const back =
            (shown(from) ? from : null) ??
            (left.request === undefined
              ? null
              : find(`${card}[data-request="${CSS.escape(left.request)}"]`)) ??
            find(`${card}[data-agent-id="${CSS.escape(left.agent)}"]`) ??
            find(card) ??
            find(`[${AGENTS_BUTTON}]`);
          back?.focus();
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
  const [settingsOpen, setSettingsOpen] = useSettingsOpen();
  const latest = useRef({ props, listed, settingsOpen, setSettingsOpen });
  latest.current = { props, listed, settingsOpen, setSettingsOpen };
  useWayBack();
  useEffect(() => {
    const open = (card: Card) => {
      const { props: now, setSettingsOpen: setSettings } = latest.current;
      if (card.request === undefined) return;
      // The card stands where the settings and the list would.
      setSettings(false);
      drawer.set(false);
      if (now.mode === "history") now.openRecorded(card);
      else selectionStore.select(card.agentId, card.request.id);
    };
    const requests = () =>
      latest.current
        .listed(latest.current.props.store.now())
        .filter((card) => card.request !== undefined)
        .sort((a, b) => Number(a.request?.number) - Number(b.request?.number));
    const cycle = () => {
      const all = requests();
      const at = all.findIndex(
        (card) =>
          card.agentId === selectionStore.getSnapshot() &&
          card.request?.id === selectionStore.getRequest(),
      );
      const next = all[(at + 1) % all.length];
      if (next === undefined) latest.current.props.openOldest();
      else open(next);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        const { settingsOpen: isOpen, setSettingsOpen: set } = latest.current;
        // The list and the overflow stand over the settings and take the key first.
        if (!isOpen || event.defaultPrevented || typing(event.target)) return;
        if (drawer.getSnapshot() || document.querySelector("[data-escape-first]") !== null) return;
        event.preventDefault();
        event.stopPropagation();
        set(false);
        document.querySelector<HTMLElement>("[data-settings-toggle]")?.focus();
        return;
      }
      const key = singleKey(event);
      if (key === "n" || altShiftN(event)) {
        event.preventDefault();
        cycle();
        return;
      }
      if (key === null || !/^[1-9]$/u.test(key)) return;
      const card = requests().find((c) => c.request?.number === Number(key));
      if (card === undefined) return;
      event.preventDefault();
      open(card);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);
  return null;
}
