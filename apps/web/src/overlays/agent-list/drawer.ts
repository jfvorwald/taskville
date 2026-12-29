import { createContext } from "react";

// M11.18: whether the agent list is open. The header's "Agents" button, the L key and the list
// itself all move it.

/**
 * The list is a drawer at desktop size, and wherever the page around it has an "Agents" button to
 * open it: the whole app at every size.
 */
export const DrawerHost = createContext(false);

let open = false;
const listeners = new Set<() => void>();

export const drawer = {
  set(next: boolean): void {
    if (next === open) return;
    open = next;
    for (const listener of [...listeners]) listener();
  },
  toggle(): void {
    drawer.set(!open);
  },
  subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
  getSnapshot: (): boolean => open,
};

/** Marks the header's button, which takes the keyboard back when the list closes. */
export const AGENTS_BUTTON = "data-agents-button";

/**
 * Opens the list and hands it the keyboard, once it is drawn. A frame can be long: a keyboard that
 * has gone elsewhere by then stays there.
 */
export function openList(): void {
  const from = document.activeElement;
  drawer.set(true);
  requestAnimationFrame(() => {
    const now = document.activeElement;
    if (now !== from && now !== document.body) return;
    document.querySelector<HTMLElement>('[data-testid="agent-list"]')?.focus();
  });
}

const onScreen = (node: Element | null): node is HTMLElement =>
  node instanceof HTMLElement && node.getClientRects().length > 0;

/**
 * Gives the keyboard back when the list closes: to what it was on when the list opened, or else
 * to the "Agents" button. It stays where it is if the viewer has since moved it elsewhere.
 */
export function returnFocus(panel: () => Element | null): () => void {
  let opener: Element | null = null;
  return drawer.subscribe(() => {
    const active = document.activeElement;
    if (drawer.getSnapshot()) {
      opener = active;
      return;
    }
    if (active !== null && active !== document.body && panel()?.contains(active) !== true) return;
    const back =
      opener !== document.body && onScreen(opener)
        ? opener
        : document.querySelector<HTMLElement>(`[${AGENTS_BUTTON}]`);
    back?.focus();
  });
}
