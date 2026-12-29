// M11.57 (#788): a database that is damaged, or of a newer Taskville. What `start` says of it, and
// the look that `doctor` and `status` take while no engine runs.
//
// The look only reads. It opens a database as a file that nothing changes (SQLite's `immutable`),
// so it takes no lock, makes no journal file and waits for nobody.

import { closeSync, constants, fstatSync, lstatSync, openSync, readSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { homePaths } from "@taskville/engine/src/config/home.ts";
import { EVIDENCE_SCHEMA } from "@taskville/engine/src/evidence/index.ts";
import { LATEST_SCHEMA_VERSION, schemaTables } from "@taskville/engine/src/storage/index.ts";
import { visible } from "./context.ts";

/** What one of the home's two databases is, and what a person loses with an empty one. */
interface Kind {
  name: string;
  latest: number;
  /** Asks the file which schema it holds. */
  version: string;
  tables: (version: number) => readonly string[];
  without: string;
}

const MAIN: Kind = {
  name: "taskville.db",
  latest: LATEST_SCHEMA_VERSION,
  version: "SELECT coalesce(max(version), 0) FROM schema_migrations",
  tables: schemaTables,
  without: "the projects, history and paired browsers that are in them",
};

const EVIDENCE: Kind = {
  name: "evidence.db",
  latest: EVIDENCE_SCHEMA.version,
  version: "PRAGMA user_version",
  tables: (version) => (version === EVIDENCE_SCHEMA.version ? EVIDENCE_SCHEMA.tables : []),
  without: "the tool inputs and outputs kept in them",
};

export interface Trouble {
  /** The file and what is wrong with it: a clause with no full stop. */
  what: string;
  /** What to do, starting in lower case. */
  fix: string;
}

const putBack = (home: string) =>
  `move ${visible(home)} aside and keep it, put the backup in its place (docs/RUNBOOK.md, section 4)`;

const damaged = (home: string, file: string, kind: Kind): Trouble => ({
  what: `${visible(file)} is damaged or is not a database`,
  fix: `restore a backup of the Taskville folder: ${putBack(home)}. With no backup, move ${kind.name}, with any ${kind.name}-wal and ${kind.name}-shm, out of ${visible(home)} and keep them: the next start makes an empty one, without ${kind.without}`,
});

const newer = (home: string, file: string, kind: Kind, version: number): Trouble => ({
  what: `${visible(file)} was written by a newer Taskville (schema version ${version}; this one reads up to ${kind.latest})`,
  fix: `start that newer Taskville again, or restore a backup of the Taskville folder from before it was used: ${putBack(home)}`,
});

/** SQLITE_CORRUPT and SQLITE_NOTADB, and a schema that is not the one the file says it holds. */
function isDamage(error: unknown): boolean {
  const { code, errcode, message } = error as { code?: string; errcode?: number; message: string };
  if (code !== "ERR_SQLITE_ERROR" || errcode === undefined) return false;
  const primary = errcode & 0xff;
  if (primary === 11 || primary === 26) return true;
  return /^(no such table|no such column|malformed database schema|table \S+ already exists)/.test(
    message,
  );
}

const capitalized = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

export const sentences = ({ what, fix }: Trouble, detail?: string): string =>
  `${what}${detail === undefined ? "" : ` (${detail})`}. ${capitalized(fix)}.`;

/**
 * Runs `open`, which reads one of the home's databases. A failure of the database's own comes out
 * naming the file and, where the file is at fault, what to do; anything else comes out as it was.
 */
export function openingDatabase<T>(
  home: string,
  which: "main" | "evidence",
  open: () => T,
  refuse: (message: string) => Error,
): T {
  const kind = which === "main" ? MAIN : EVIDENCE;
  const paths = homePaths(home);
  const file = which === "main" ? paths.db : paths.evidenceDb;
  try {
    return open();
  } catch (error) {
    const { code, name, message: said } = error as Error & { code?: string };
    // It can name a table, which a damaged file may call anything.
    const message = visible(said);
    // The whole start of the engine's sentence: another refusal names a path, which may hold any words.
    const version =
      name === "StorageError"
        ? /^(?:database schema version|evidence\.db schema) (\d+) is newer than /.exec(message)?.[1]
        : undefined;
    if (version !== undefined) {
      throw refuse(sentences(newer(home, file, kind, Number(version))));
    }
    if (isDamage(error)) throw refuse(sentences(damaged(home, file, kind), message));
    if (code === "ERR_SQLITE_ERROR") throw refuse(`${visible(file)}: ${message}`);
    // What the engine refuses by its own rules names the file already.
    if (name === "StorageError") throw refuse(message);
    throw error;
  }
}

const MAGIC = Buffer.from("SQLite format 3\0", "latin1");

/** The first 100 bytes of a plain file, fewer where it is shorter; undefined where there is none. */
function header(file: string): Buffer | undefined {
  if (!lstatSync(file, { throwIfNoEntry: false })?.isFile()) return undefined;
  // Neither flag exists on Windows. They keep a link or a pipe put there since from being followed.
  const fd = openSync(
    file,
    constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
  );
  try {
    if (!fstatSync(fd).isFile()) return undefined;
    const bytes = Buffer.alloc(100);
    return bytes.subarray(0, readSync(fd, bytes, 0, 100, 0));
  } finally {
    closeSync(fd);
  }
}

const hasTable = (db: DatabaseSync, names: readonly string[]): boolean =>
  names.some(
    (name) =>
      db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?").get(name) !==
      undefined,
  );

function look(home: string, file: string, kind: Kind): Trouble | undefined {
  let journal = false;
  try {
    const start = header(file);
    // A new database is empty until its first write.
    if (start === undefined || start.length === 0) return undefined;
    if (start.length < 100 || !start.subarray(0, MAGIC.length).equals(MAGIC)) {
      return damaged(home, file, kind);
    }
    // A journal beside the file holds writes that the file does not have, so of its tables nothing
    // can be said from the file alone. A newer version in it stays true.
    journal = (lstatSync(`${file}-wal`, { throwIfNoEntry: false })?.size ?? 0) > 0;
    const db = new DatabaseSync(`${pathToFileURL(file).href}?immutable=1`, { readOnly: true });
    try {
      // One without a table is new, unless its header says that there were some.
      const empty = db.prepare("SELECT 1 FROM sqlite_schema LIMIT 1").get() === undefined;
      if (empty && kind === MAIN) return undefined;
      const version = Number(Object.values(db.prepare(kind.version).get() ?? {})[0] ?? 0);
      if (version > kind.latest) return newer(home, file, kind, version);
      if (journal) return undefined;
      // Such a file is taken for a new one, and its tables are then in the way of the new ones. Its
      // own record of the schema is not: a start takes the empty one that an earlier one left.
      const first = kind.tables(0);
      const later = kind.tables(kind.latest).filter((table) => !first.includes(table));
      if (version === 0 && hasTable(db, later)) return damaged(home, file, kind);
      for (const table of kind.tables(version)) {
        db.prepare(`SELECT * FROM ${table} NOT INDEXED LIMIT 1`).get();
      }
    } finally {
      db.close();
    }
  } catch (error) {
    if (!journal && isDamage(error)) return damaged(home, file, kind);
  }
  return undefined;
}

/**
 * What is wrong with a database of the home, as far as reading it tells. Undefined where nothing
 * is, or nothing can be told: a start says more.
 */
export function databaseTrouble(home: string): Trouble | undefined {
  // A home that is not a plain folder is refused for that, and nothing in it is opened.
  if (!lstatSync(home, { throwIfNoEntry: false })?.isDirectory()) return undefined;
  const { db, evidenceDb } = homePaths(home);
  return look(home, db, MAIN) ?? look(home, evidenceDb, EVIDENCE);
}
