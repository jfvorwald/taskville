// M11.18: whether the agent list is open. The header's "Agents" button, the L key and the list
// itself all move it.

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

/** Opens the list and hands it the keyboard, once it is drawn. */
export function openList(): void {
  drawer.set(true);
  requestAnimationFrame(() =>
    document.querySelector<HTMLElement>('[data-testid="agent-list"]')?.focus(),
  );
}
