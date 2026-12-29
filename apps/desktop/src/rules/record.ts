// The page of an engine that this home records may talk to it only while the record vouches for
// it. The page reconnects by itself and sends its session: once that engine stops, whoever takes
// the port would get it.

interface Probes {
  /** What `<home>/engine.json` names now. */
  read(): { origin: string; pid: number; startedAt: string } | undefined;
  runs(pid: number): boolean;
  /** Whether what listens at the address answers as Taskville. */
  answers(origin: string): Promise<boolean>;
}

export function createRecordGuard(probes: Probes) {
  /** Addresses held to the record, each with the start of the engine that answered there. */
  const held = new Map<string, string | undefined>();
  const vouching = (origin: string) => {
    const record = probes.read();
    return record?.origin === origin && probes.runs(record.pid) ? record : undefined;
  };
  return {
    /** A city at `origin` is about to be loaded. */
    note(origin: string): void {
      if (!held.has(origin) && vouching(origin) !== undefined) held.set(origin, undefined);
    },
    /** The person gave a link for `origin`: without a record, it is theirs to say. */
    release(origin: string): void {
      if (vouching(origin) === undefined) held.delete(origin);
    },
    /** Whether a request to `origin` may go out now. */
    async allows(origin: string): Promise<boolean> {
      if (!held.has(origin)) return true;
      const record = vouching(origin);
      if (record === undefined) return false;
      const start = `${record.pid} ${record.startedAt}`;
      if (held.get(origin) === start) return true;
      // A new start: asked once before the page's session goes to it.
      if (!(await probes.answers(origin))) return false;
      held.set(origin, start);
      return true;
    },
  };
}
