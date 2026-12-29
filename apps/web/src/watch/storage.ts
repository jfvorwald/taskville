// M12.06: the watch page keeps its own settings and nothing else. The city remembers colours, a
// filter and more by project, and a rig's projects are not to outlive the page.

const KEY = "taskville.watch.settings";
const SETTINGS = /^taskville\.(overlay\.settings-panel|audio)\./;

interface Real {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function readKept(real: Real | null): [string, string][] {
  try {
    const kept: unknown = JSON.parse(real?.getItem(KEY) ?? "{}");
    return Object.entries(kept as object).filter(
      (entry): entry is [string, string] => SETTINGS.test(entry[0]) && typeof entry[1] === "string",
    );
  } catch {
    return [];
  }
}

/**
 * A storage for the page: all of it in memory, its settings also in `real`, together under one
 * key of the page's own.
 */
export function ownStorage(real: Real | null): Storage {
  const held = new Map(readKept(real));
  const keep = (key: string) => {
    if (!SETTINGS.test(key)) return;
    // This change alone, onto what is kept now: another tab may have changed the rest since.
    const latest = new Map(readKept(real));
    const value = held.get(key);
    if (value === undefined) latest.delete(key);
    else latest.set(key, value);
    try {
      real?.setItem(KEY, JSON.stringify(Object.fromEntries(latest)));
    } catch {
      // Blocked or full: the settings last as long as the page.
    }
  };
  return {
    getItem: (key) => held.get(key) ?? null,
    setItem(key, value) {
      held.set(key, String(value));
      keep(key);
    },
    removeItem(key) {
      held.delete(key);
      keep(key);
    },
    clear() {
      const keys = [...held.keys()];
      held.clear();
      for (const key of keys) keep(key);
    },
    key: (index) => [...held.keys()][index] ?? null,
    get length() {
      return held.size;
    },
  };
}
