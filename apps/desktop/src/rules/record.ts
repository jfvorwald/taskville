// The page of an engine that this home records may talk to it only while a live record names it.
// The page sends its session with every request: once that engine stops, whoever takes the port
// would get it. So an address this app has had from a record is guarded for as long as it runs,
// and one it has from a link alone is guarded from the moment a record names it.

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
  /** Told once of each address that is guarded from now on. */
  guarded(origin: string): void;
}

/** What the person is told of a link to an address that nothing is sent to. */
export const RECORD_NOT_LIVE =
  "This Taskville home records an engine at that address, and it is not running, so nothing was sent there. Start it again; or, if another engine runs there, delete engine.json in the Taskville home and open the app again.";

export function createRecordGuard(probes: Probes) {
  /** The guarded addresses, each with the start of the engine that answered there. */
  const guarded = new Map<string, string | undefined>();
  const live = (origin: string) => {
    const record = probes.read();
    return record?.origin === origin && probes.runs(record.pid) ? record : undefined;
  };
  const startOf = (record: Record) => `${record.pid} ${record.startedAt}`;
  const guard = (origin: string): void => {
    if (guarded.has(origin)) return;
    guarded.set(origin, undefined);
    probes.guarded(origin);
  };
  return {
    /** `origin` is known from a record: guard it, also if the record has gone by now. */
    guard,
    knows: (origin: string): boolean => guarded.has(origin),
    /**
     * Whether a link to `origin` must not be used: asked before anything goes there. From a live
     * record it is known from here on, though the record may be gone at the first request. One
     * that is not live only stands in the way: the person can delete it.
     */
    blocks(origin: string): boolean {
      const named = guarded.has(origin) || probes.read()?.origin === origin;
      if (!named) return false;
      if (live(origin) === undefined) return true;
      guard(origin);
      return false;
    },
    /** Whether the engine at `origin` reads the p key, as far as a live record says. */
    keyListener: (origin: string): boolean | undefined => live(origin)?.keyListener,
    /** Whether a request to `origin` may go out now. Every request is asked this. */
    async allows(origin: string): Promise<boolean> {
      if (probes.read()?.origin === origin) guard(origin);
      if (!guarded.has(origin)) return true;
      const record = live(origin);
      if (record === undefined) return false;
      const start = startOf(record);
      if (guarded.get(origin) === start) return true;
      // A new start: asked once before the page's session goes to it.
      if (!(await probes.answers(origin))) return false;
      // The engine may have gone while it was asked.
      const still = live(origin);
      if (still === undefined || startOf(still) !== start) return false;
      guarded.set(origin, start);
      return true;
    },
  };
}
