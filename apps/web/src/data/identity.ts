import type { ScopedAgent } from "./cityTypes.ts";
import { fileSuffix, localQuote, shortHash, shownName } from "./privacy.ts";

// The short discriminator of a name (design "Person and project", "Short discriminator"). Pure: the
// caller keeps the last result and passes it back, so a suffix stays through departures and filters.
// Pass every local agent, before any filter.

export interface Identity {
  readonly projectId: string;
  /** Stable local numbers, which stand in for the names under privacy. */
  readonly projectNumber: number;
  readonly number: number;
  readonly role: "Session" | "Helper" | "Agent";
  readonly name: string;
  /** Present when another agent has the same name. */
  readonly suffix?: string;
  /** Where `suffix` comes from: a "folder" or a "title" one quotes what a source recorded. */
  readonly from?: "time" | "sign" | "folder" | "title";
  /** Stands for a `suffix` that quotes the title, beside another quoted line. */
  readonly plain?: string;
  /** Stands for a `suffix` made of a folder or a title, where neither may be read. */
  readonly bare?: string;
}

/** By `ScopedAgent.key`, departed agents included. */
export type Identities = ReadonlyMap<string, Identity>;

/** The name to show; `quoting` when the words beside it already hold a quoted line, `withheld`
 * where no folder or title may be read. */
export function namedAs(identity: Identity, quoting = false, withheld = false): string {
  const { name, suffix, plain, bare } = identity;
  const shown = withheld && bare !== undefined ? bare : quoting ? (plain ?? suffix) : suffix;
  return shown === undefined ? name : `${name} ${shown}`;
}

/** Building a formatter costs far more than using one, and the words are built every second. */
const formats = new Map<string, Intl.DateTimeFormat>();

/** Local time of a recorded instant, `HH:mm` or `HH:mm:ss`. */
export function localTime(at: string, timeZone: string, seconds = false): string {
  const key = `${timeZone} ${seconds}`;
  let format = formats.get(key);
  if (format === undefined) {
    format = new Intl.DateTimeFormat("en-GB", {
      timeZone,
      hourCycle: "h23",
      hour: "2-digit",
      minute: "2-digit",
      ...(seconds ? { second: "2-digit" } : {}),
    });
    formats.set(key, format);
  }
  return format.format(new Date(at));
}

const roleOf = ({ agent }: ScopedAgent): Identity["role"] => {
  if (agent.kind === "subagent") return "Helper";
  return agent.kind === "unknown" ? "Agent" : "Session";
};

/** Start order. First sight only orders; it is never shown as a start. */
const order = (a: ScopedAgent, b: ScopedAgent): number =>
  Date.parse(a.session?.startedAt ?? a.agent.firstSeenAt) -
    Date.parse(b.session?.startedAt ?? b.agent.firstSeenAt) ||
  (a.projectId === b.projectId ? (a.session?.startSeq ?? 0) - (b.session?.startSeq ?? 0) : 0) ||
  (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);

const folderOf = (a: ScopedAgent): string | undefined => a.session?.workingDirectory;

/** The shortest folder suffix that sets `agent` apart from `others`; none if one shares it. */
function folder(agent: ScopedAgent, others: readonly ScopedAgent[]): string | undefined {
  const own = folderOf(agent);
  if (own === undefined || others.some((o) => folderOf(o) === own)) return undefined;
  // Nothing of it may be shown (M11.37), so it tells nobody apart.
  if (shownName(own) === undefined) return undefined;
  return fileSuffix(
    own,
    others.flatMap((o) => folderOf(o) ?? []),
    32,
  );
}

type Level = (agent: ScopedAgent, others: readonly ScopedAgent[]) => string | undefined;

/** What can tell namesakes apart, shortest first. */
function levels(timeZone: string): Level[] {
  const time = (a: ScopedAgent, seconds = false) =>
    a.session?.startedAt === undefined
      ? undefined
      : localTime(a.session.startedAt, timeZone, seconds);
  return [
    folder,
    (a) => time(a),
    (a, others) => {
      const at = time(a);
      const where = folder(
        a,
        others.filter((o) => time(o) === at),
      );
      return at === undefined || where === undefined ? undefined : `${where} ${at}`;
    },
    (a) => time(a, true),
    (a) => {
      const title = localQuote(a.session?.title);
      if (title === undefined) return undefined;
      return [time(a, true), title].filter((part) => part !== undefined).join(" · ");
    },
  ];
}

/** Where each level above gets its words from, in their order. */
const FROM: readonly NonNullable<Identity["from"]>[] = [
  "folder",
  "time",
  "folder",
  "time",
  "title",
];

/** A short suffix from the scoped ID that no namesake has. */
function tag(key: string, taken: ReadonlySet<string>): string {
  const hash = shortHash(key);
  let length = 3;
  while (length < hash.length && taken.has(`#${hash.slice(-length)}`)) length++;
  return `#${hash.slice(-length)}`;
}

/** Suffixes for the namesakes that have none yet. Assigned ones never change. */
function disambiguate(
  group: readonly ScopedAgent[],
  identities: Map<string, Identity>,
  taken: Set<string>,
  timeZone: string,
): void {
  const give = (agent: ScopedAgent, suffix: string, from: NonNullable<Identity["from"]>) => {
    const recorded = from === "folder" || from === "title";
    const plain = suffix.includes("“") ? tag(agent.key, taken) : undefined;
    // A folder or a title is recorded text: a tag stands for it where that may not be read.
    const bare = recorded ? (plain ?? tag(agent.key, taken)) : undefined;
    identities.set(agent.key, {
      ...(identities.get(agent.key) as Identity),
      suffix,
      from,
      ...(plain === undefined ? {} : { plain }),
      ...(bare === undefined ? {} : { bare }),
    });
    taken.add(suffix);
    if (plain !== undefined) taken.add(plain);
    if (bare !== undefined) taken.add(bare);
  };
  let pending = group.filter((a) => identities.get(a.key)?.suffix === undefined);
  for (const [depth, level] of levels(timeZone).entries()) {
    const values = group.map((a) =>
      level(
        a,
        group.filter((o) => o !== a),
      ),
    );
    const accepted = pending.flatMap((a) => {
      const value = values[group.indexOf(a)];
      const alone = values.filter((v) => v === value).length === 1;
      return value !== undefined && alone && !taken.has(value) ? [{ a, value }] : [];
    });
    for (const { a, value } of accepted) give(a, value, FROM[depth] as (typeof FROM)[number]);
    pending = pending.filter((a) => identities.get(a.key)?.suffix === undefined);
  }
  for (const agent of pending) give(agent, tag(agent.key, taken), "sign");
}

/**
 * Each project's private number: given once, in the order first asked for, and kept while the page
 * lives, so that cards, filters, lists and notices all say the same one.
 */
const projectNumbers = new Map<string, number>();
let lastProjectNumber = 0;
export function projectNumber(projectId: string): number {
  let held = projectNumbers.get(projectId);
  if (held === undefined) {
    held = ++lastProjectNumber;
    projectNumbers.set(projectId, held);
  }
  return held;
}

/** Forgets the numbers of projects that are not to stay; no number is given twice (M12.06). */
export function forgetProjectNumbers(stays: (projectId: string) => boolean): void {
  for (const projectId of projectNumbers.keys()) {
    if (!stays(projectId)) projectNumbers.delete(projectId);
  }
}

/** Names and numbers for `agents`, keeping what `previous` assigned. No `previous` is a cold start. */
export function identify(
  agents: readonly ScopedAgent[],
  timeZone: string,
  previous?: Identities,
  /** Signs somebody carries elsewhere, which none of these is to be given. */
  reserved: readonly string[] = [],
): Identities {
  const identities = new Map(previous);
  let numbers = 0;
  for (const identity of identities.values()) {
    numbers = Math.max(numbers, identity.number);
  }
  const ordered = [...agents].sort(order);
  for (const agent of ordered) {
    const held = identities.get(agent.key);
    const name = shownName(agent.agent.displayName) ?? "Unknown";
    if (held?.name === name && held.role === roleOf(agent)) continue;
    identities.set(agent.key, {
      projectId: agent.projectId,
      projectNumber: projectNumber(agent.projectId),
      number: held?.number ?? ++numbers,
      role: roleOf(agent),
      name,
    });
  }

  const names = new Map<string, Identity[]>();
  for (const identity of identities.values()) {
    names.set(identity.name, [...(names.get(identity.name) ?? []), identity]);
  }
  for (const [name, namesakes] of names) {
    if (namesakes.length < 2) continue;
    const group = ordered.filter((a) => identities.get(a.key)?.name === name);
    const signs = namesakes.flatMap((i) => [i.suffix ?? [], i.plain ?? [], i.bare ?? []].flat());
    const taken = new Set([...reserved, ...signs]);
    disambiguate(group, identities, taken, timeZone);
  }
  return identities;
}
