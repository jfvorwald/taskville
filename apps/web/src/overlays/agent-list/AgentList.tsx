import {
  type KeyboardEvent as ReactKeyboardEvent,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
} from "react";
import { Button, GridList, GridListItem } from "react-aria-components";
import { TeamTaskQueue } from "../../city/crew/teams/TeamTaskQueue.tsx";
import { movementLabels } from "../../city/movement/labels.ts";
import type { DataStore } from "../../data/store.ts";
import { useDesktop } from "../header/desktop.ts";
import { InteractiveRegion } from "../host/InteractiveRegion.tsx";
import type { OverlayDefinition, OverlayProps } from "../host/types.ts";
import { getSettingsStore } from "../settings/store.ts";
import styles from "./agent-list.module.css";
import { AGENTS_BUTTON, DrawerHost, drawer } from "./drawer.ts";
import { agentListRows } from "./rows.ts";

/** Whether a key press here is nobody's typing. */
const free = (target: EventTarget | null): boolean =>
  !(target instanceof HTMLElement) ||
  (target.closest('input, textarea, select, dialog, [role="dialog"], [role="alertdialog"]') ===
    null &&
    !target.isContentEditable);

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

/**
 * The scene's agents as a list for keyboard and screen reader users. One tab stop, arrows move
 * between rows, Enter selects the agent in the city, and the selected row is aria-selected. It reads the same rows as the world labels.
 */
export function AgentList({ mode, selection, store }: OverlayProps & { store?: DataStore }) {
  const wide = useDesktop();
  const hosted = useContext(DrawerHost);
  const desktop = wide || hosted;
  const open = useSyncExternalStore(drawer.subscribe, drawer.getSnapshot);
  const list = useRef<HTMLDivElement>(null);
  // Closed at the start, and again for whoever mounts it next.
  useEffect(() => () => drawer.set(false), []);
  // L opens and closes the list. In History it returns to live, and takes the key first.
  useEffect(() => {
    if (!desktop || mode !== "live") return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() !== "l" || event.defaultPrevented || event.repeat) return;
      if (event.ctrlKey || event.metaKey || event.altKey || !free(event.target)) return;
      event.preventDefault();
      drawer.toggle();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [desktop, mode]);
  const labels = useSyncExternalStore(
    movementLabels.subscribe,
    movementLabels.getSnapshot,
    movementLabels.getSnapshot,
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
  // With the keyboard inside, Escape closes the drawer and gives the keyboard back to "Agents".
  const closeOnEscape = (event: ReactKeyboardEvent) => {
    if (!desktop || event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    drawer.set(false);
    document.querySelector<HTMLElement>(`[${AGENTS_BUTTON}]`)?.focus();
  };
  const holding = (inside: boolean) => {
    if (list.current) list.current.toggleAttribute("data-escape-first", desktop && inside);
  };

  return (
    <InteractiveRegion
      className={desktop ? `${styles.panel} ${styles.drawer}` : styles.panel}
      hidden={desktop && !open}
      onKeyDownCapture={closeOnEscape}
      onFocus={() => holding(true)}
      onBlur={(event) => holding(event.currentTarget.contains(event.relatedTarget))}
    >
      <div ref={list} className={styles.body}>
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
        <GridList
          aria-label="Agents"
          data-testid="agent-list"
          className={styles.list}
          selectionMode="single"
          selectionBehavior="toggle"
          selectedKeys={selectedKeys}
          onSelectionChange={(keys) => {
            // Emptying the set (clicking the selected row again) must not clear the city selection.
            const [key] = keys === "all" ? [] : keys;
            if (key !== undefined) selection.select(String(key));
          }}
          onAction={(key) => selection.select(String(key))}
          items={rows}
          renderEmptyState={() =>
            mode === "live" ? <EmptyGuidance /> : <p className={styles.empty}>No agents yet</p>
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
                {row.name}
                {row.kind !== undefined && <span className={styles.kind}> {row.kind}</span>}
              </span>
              <span className={styles.status}>{row.detail}</span>
            </GridListItem>
          )}
        </GridList>
        <div className={styles.queues}>
          <TeamTaskQueue {...(store === undefined ? {} : { store })} />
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
