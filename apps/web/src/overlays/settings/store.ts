import type { StorageLike } from "../host/props.ts";
import type { Selector } from "../host/types.ts";

/** The overlay id the panel registers under; it also namespaces the stored keys. */
export const SETTINGS_OVERLAY_ID = "settings-panel";

export const DAY_NIGHT_CHOICES = ["auto", "day", "night"] as const;
export type DayNight = (typeof DAY_NIGHT_CHOICES)[number];

export const REDUCED_MOTION_CHOICES = ["system", "on", "off"] as const;
export type ReducedMotionSetting = (typeof REDUCED_MOTION_CHOICES)[number];

/**
 * What the viewer chose. This is the interface the theme system (M3.07) and lighting (M3.12)
 * read: `Selector<SettingsValues>`, a stable snapshot that changes only when a value does.
 */
export interface SettingsValues {
  /** A theme id. The store does not know which themes exist; the theme system falls back. */
  theme: string;
  /** `auto` follows the city clock, `day` and `night` pin the lighting. */
  dayNight: DayNight;
  /** `system` follows `prefers-reduced-motion`; resolve with `resolveReducedMotion`. */
  reducedMotion: ReducedMotionSetting;
  /** Raise a desktop notification when an agent in any project starts needing you. */
  desktopNotifications: boolean;
  /** Hide code bodies in the Live tab and files (M5.09). */
  privacyMode: boolean;
  /** Show only recorded teammate links and red states, not guesses from text (M5.13). */
  strictAttribution: boolean;
  /** Show the "on break" note on a Waiting agent whose break plan says it is on a break (M9.04). */
  breakTime: boolean;
  /** The single-key shortcuts: digits, letters and brackets (M11.18). */
  singleKeys: boolean;
}

export const DEFAULT_SETTINGS: SettingsValues = {
  theme: "cyberpunk",
  dayNight: "auto",
  reducedMotion: "system",
  desktopNotifications: false,
  privacyMode: false,
  strictAttribution: false,
  breakTime: true,
  singleKeys: true,
};

export interface SettingsStore extends Selector<SettingsValues> {
  set<K extends keyof SettingsValues>(key: K, value: SettingsValues[K]): void;
}

type Validators = { [K in keyof SettingsValues]: (value: unknown) => value is SettingsValues[K] };

const oneOf =
  <T extends string>(choices: readonly T[]) =>
  (value: unknown): value is T =>
    typeof value === "string" && (choices as readonly string[]).includes(value);

/** A theme id is later used by the theme system, so only short, plain ids are accepted. */
const THEME_ID = /^[a-z0-9][a-z0-9_-]{0,63}$/;

const VALID: Validators = {
  theme: (value): value is string => typeof value === "string" && THEME_ID.test(value),
  dayNight: oneOf(DAY_NIGHT_CHOICES),
  reducedMotion: oneOf(REDUCED_MOTION_CHOICES),
  desktopNotifications: (value): value is boolean => typeof value === "boolean",
  privacyMode: (value): value is boolean => typeof value === "boolean",
  strictAttribution: (value): value is boolean => typeof value === "boolean",
  breakTime: (value): value is boolean => typeof value === "boolean",
  singleKeys: (value): value is boolean => typeof value === "boolean",
};

const KEYS = Object.keys(DEFAULT_SETTINGS) as (keyof SettingsValues)[];

/** Same key shape as the overlay host's `settings` API, so both read and write the same values. */
const storageKey = (key: string) => `taskville.overlay.${SETTINGS_OVERLAY_ID}.${key}`;

function read<K extends keyof SettingsValues>(
  storage: StorageLike | null,
  key: K,
): SettingsValues[K] {
  try {
    const raw = storage?.getItem(storageKey(key));
    if (raw === null || raw === undefined) return DEFAULT_SETTINGS[key];
    const value: unknown = JSON.parse(raw);
    return VALID[key](value) ? value : DEFAULT_SETTINGS[key];
  } catch {
    return DEFAULT_SETTINGS[key];
  }
}

/**
 * The viewer's settings, kept in local storage and never sent to the engine. With no storage, or
 * storage that throws (private mode, full), the values still work for the life of the page.
 */
export function createSettingsStore(storage: StorageLike | null): SettingsStore {
  let snapshot = { ...DEFAULT_SETTINGS };
  for (const key of KEYS) (snapshot as Record<string, unknown>)[key] = read(storage, key);
  const listeners = new Set<() => void>();
  const notify = () => {
    for (const listener of listeners) listener();
  };

  /** Re-reads one key from storage into the snapshot; true when the value changed. */
  const refresh = (key: keyof SettingsValues) => {
    const next = read(storage, key);
    if (snapshot[key] === next) return false;
    snapshot = { ...snapshot, [key]: next };
    return true;
  };

  // Another tab changed storage: follow it. A null key means storage was cleared.
  if (storage && typeof window !== "undefined" && typeof window.addEventListener === "function") {
    window.addEventListener("storage", (event) => {
      const { key, storageArea } = event as StorageEvent;
      if (storageArea && storageArea !== storage) return;
      const changed = KEYS.filter((k) => key === null || storageKey(k) === key).map(refresh);
      if (changed.includes(true)) notify();
    });
  }

  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getSnapshot: () => snapshot,
    set(key, value) {
      if (!VALID[key](value)) return;
      const raw = JSON.stringify(value);
      try {
        // Compare with storage, not memory: this tab may have missed another tab's change.
        if (storage && storage.getItem(storageKey(key)) !== raw) {
          storage.setItem(storageKey(key), raw);
        }
      } catch {
        // A setting that does not stick across reloads is not worth a crash.
      }
      if (snapshot[key] === value) return;
      snapshot = { ...snapshot, [key]: value };
      notify();
    },
  };
}

/** Whether animation should be reduced, given the setting and the OS `prefers-reduced-motion`. */
export function resolveReducedMotion(setting: ReducedMotionSetting, systemPrefers: boolean) {
  return setting === "system" ? systemPrefers : setting === "on";
}

let appStore: SettingsStore | undefined;

/** The app-wide store over `localStorage`, created on first use. */
export function getSettingsStore(): SettingsStore {
  if (!appStore) {
    let storage: Storage | null = null;
    try {
      storage = window.localStorage;
    } catch {
      // Blocked storage: in-memory only.
    }
    appStore = createSettingsStore(storage);
  }
  return appStore;
}
