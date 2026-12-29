// How the app knows an engine decides which store its page gets. A page sends its session with
// every request, so once its engine stops, whoever takes the port would get it. A home's store is
// for that home's engines: every request of it needs a live record of the home that names the
// address, and the engine there to have proved that it is that start. The link store is for engines
// known by a pasted link alone, and gives way as soon as the home records one of them.
import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import { basename, dirname, join } from "node:path";

interface Record {
  origin: string;
  pid: number;
  startedAt: string;
  /** The start's key: undefined for an engine from before keys. */
  proof: string | undefined;
  keyListener?: boolean | undefined;
}

interface Probes {
  /** What `<home>/engine.json` names now, or why the home is not read. */
  read(): Record | { refused: string } | undefined;
  runs(pid: number): boolean;
  /** Whether what listens at the record's address holds its key. */
  proves(record: Record): Promise<boolean>;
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

/** What the person is told where the record's process runs, and the address does not prove it. */
export const RECORD_UNPROVEN =
  "This Taskville home records an engine at that address, and what answers there could not prove that it is that one, so nothing was sent there. Start the engine of this home again.";

/** What the person is told where the record was written again before the page was loaded. */
export const ENGINE_CHANGED =
  "The engine of this Taskville home changed while it was opened, so nothing was sent to it. Try again.";

/** What the person is told of an engine of this home that is from before keys. */
export const OLD_ENGINE =
  "Restart the engine of this Taskville home: it was started before this app could check that it is the one, so nothing was loaded from it.";

/** One start of one engine: what a proof is of. */
const startOf = ({ origin, pid, startedAt, proof }: Record) =>
  `${origin} ${pid} ${startedAt} ${proof}`;

export function createRecordRule(probes: Probes) {
  /** The start that has proved itself. */
  let proven: string | undefined;
  /**
   * One reading of the home. One that finds another start or none running forgets the proof, so that
   * a process number that comes to life again has to prove itself, and cannot.
   */
  const look = () => {
    const found = probes.read();
    const refused = found !== undefined && "refused" in found;
    const record = found === undefined || "refused" in found ? undefined : found;
    const running = record !== undefined && probes.runs(record.pid) ? record : undefined;
    if (running === undefined || startOf(running) !== proven) proven = undefined;
    return { refused, record, running };
  };
  const live = (origin: string) => {
    const { running } = look();
    return running?.origin === origin ? running : undefined;
  };
  return {
    /** Whether the record names `origin`, live or not. */
    names: (origin: string): boolean => look().record?.origin === origin,
    /** Whether the home leaves `origin` to a pasted link: it is read, and records nothing there. */
    leaves(origin: string): boolean {
      const { refused, record } = look();
      return !refused && record?.origin !== origin;
    },
    live: (origin: string): boolean => live(origin) !== undefined,
    /** Whether the live record of `origin` is of an engine from before keys. */
    old(origin: string): boolean {
      const record = live(origin);
      return record !== undefined && record.proof === undefined;
    },
    /** Whether the engine at `origin` reads the p key, as far as a live record says. */
    keyListener: (origin: string): boolean | undefined => live(origin)?.keyListener,
    /** Whether a request of the home's store to `origin` may go out now. */
    async allows(origin: string): Promise<boolean> {
      const record = live(origin);
      if (record?.proof === undefined) return false;
      const start = startOf(record);
      if (start === proven) return true;
      if (!(await probes.proves(record))) return false;
      // The engine may have gone while it was asked.
      const still = live(origin);
      if (still === undefined || startOf(still) !== start) return false;
      proven = start;
      return true;
    },
  };
}
