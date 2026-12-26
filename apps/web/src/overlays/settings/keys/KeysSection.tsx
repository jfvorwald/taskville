import { useSyncExternalStore } from "react";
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

/**
 * The keys (M11.18), and the one setting that turns the single keys off. Escape and Alt+Shift+N
 * always work. No key allows or denies a request.
 */
export function KeysSection({ store = getSettingsStore() }: KeysSectionProps) {
  const values = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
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
      <dl className={styles.keys}>
        {KEYS.map(([key, does]) => (
          <div key={key}>
            <dt>{key}</dt>
            <dd>{does}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}
