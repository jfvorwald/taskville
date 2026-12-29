// How the app knows an engine decides which store its page gets. A page sends its session with
// every request, so once its engine stops, whoever takes the port would get it. A home's store is
// for that home's engines: every request of it needs a live record of the home that names the
// address, at that moment. The link store is for engines known by a pasted link alone, and gives
// way as soon as the home records one of them.
import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import { basename, dirname, join } from "node:path";

interface Record {
  origin: string;
  pid: number;
  startedAt: string;
  keyListener?: boolean | undefined;
}

interface Probes {
  /** What `<home>/engine.json` names now. */
  read(): Record | undefined;
  runs(pid: number): boolean;
  /** Whether what listens at the address answers as Taskville. */
  answers(origin: string): Promise<boolean>;
}

export const LINK_STORE = "persist:link";

/** The real path, also of what is not there yet: the engine may not have made the home. */
const realPath = (path: string): string => {
  try {
    return realpathSync(path);
  } catch {
    const up = dirname(path);
    return up === path ? path : join(realPath(up), basename(path));
  }
};

/** The store of a Taskville home, one for each. */
export const homeStore = (home: string): string =>
  `persist:home-${createHash("sha256").update(realPath(home)).digest("hex").slice(0, 32)}`;

/** What the person is told of a link to an address that nothing is sent to. */
export const RECORD_NOT_LIVE =
  "This Taskville home records an engine at that address, and it is not running, so nothing was sent there. Start it again. If another engine runs there, delete engine.json in the Taskville home and use the link again.";

export function createRecordRule(probes: Probes) {
  const live = (origin: string) => {
    const record = probes.read();
    return record?.origin === origin && probes.runs(record.pid) ? record : undefined;
  };
  const startOf = (origin: string) => {
    const record = live(origin);
    return record && `${origin} ${record.pid} ${record.startedAt}`;
  };
  /** The last start that answered: a new one is asked once. */
  let answered: string | undefined;
  return {
    /** Whether the record names `origin`, live or not. */
    names: (origin: string): boolean => probes.read()?.origin === origin,
    live: (origin: string): boolean => live(origin) !== undefined,
    /** Whether the engine at `origin` reads the p key, as far as a live record says. */
    keyListener: (origin: string): boolean | undefined => live(origin)?.keyListener,
    /** Whether a request of the home's store to `origin` may go out now. */
    async allows(origin: string): Promise<boolean> {
      const start = startOf(origin);
      if (start === undefined) return false;
      if (start === answered) return true;
      if (!(await probes.answers(origin))) return false;
      // The engine may have gone while it was asked.
      if (startOf(origin) !== start) return false;
      answered = start;
      return true;
    },
  };
}
