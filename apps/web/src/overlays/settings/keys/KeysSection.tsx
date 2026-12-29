import { useContext, useSyncExternalStore } from "react";
import { Page } from "../../page.ts";
import styles from "../settings.module.css";
import { getSettingsStore, type SettingsStore } from "../store.ts";

export interface KeysSectionProps {
  /** Defaults to the app-wide store; tests pass their own. */
  store?: SettingsStore;
}

const KEYS: readonly (readonly [string, string])[] = [
  ["1 to 9", "Open the request with that number"],
  ["N or Alt+Shift+N", "Open the next request"],
  ["L", "Open the list of all agents"],
  ["H", "Open History"],
  ["[ and ]", "Step through an agent's family"],
  ["F", "Follow the Live tab"],
  ["Escape", "Close what is on top, then leave History"],
];

/** Where there is no History: no key opens it, and Escape has nothing to leave. */
const UNRECORDED = KEYS.filter(([key]) => key !== "H" && key !== "F").map(
  ([key, does]) => [key, key === "Escape" ? "Close what is on top" : does] as const,
);

/**
 * The keys (M11.18), and the one setting that turns the single keys off. Escape and Alt+Shift+N
 * always work. No key allows or denies a request.
 */
export function KeysSection({ store = getSettingsStore() }: KeysSectionProps) {
  const values = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
  const keys = useContext(Page) === undefined ? KEYS : UNRECORDED;
  return (
    <div className={styles.group} data-testid="settings-keys">
      <label className={styles.check}>
        <input
          type="checkbox"
          role="switch"
          checked={values.singleKeys}
          aria-checked={values.singleKeys}
          onChange={(event) => store.set("singleKeys", event.target.checked)}
        />
        Single-key shortcuts
      </label>
      <p className={styles.note}>
        While you write a note, these keys type and do nothing else, until you click elsewhere or
        press Tab.
      </p>
      <dl className={styles.keys}>
        {keys.map(([key, does]) => (
          <div key={key}>
            <dt>{key}</dt>
            <dd>{does}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}
