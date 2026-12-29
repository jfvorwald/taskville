// The rigs file: rig, name, key digest and last heard, readable by its owner alone. The running
// relay and the `add` and `cancel` commands are separate processes, so every change is made under
// a lock: without it, a "last heard" written by the relay could put a cancelled rig back.

import { randomBytes } from "node:crypto";
import {
  closeSync,
  fchmodSync,
  fsyncSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname } from "node:path";
import { watchNameSchema } from "@taskville/protocol";
import { z } from "zod";
import { digestOf, newRigKey } from "../keys.ts";
import { LIMITS } from "../limits.ts";
import type { Rig, Rigs } from "../rigs.ts";
import { hasCode, ownFolder, readOwn, UntrustedError } from "./owned.ts";

export class RigsError extends Error {
  readonly code: "unreadable" | "unsafe" | "locked" | "bad_name" | "taken" | "full" | "unknown";
  /** Which file and what to do about it, for the owner's terminal. Never logged. */
  readonly detail: string | undefined;
  constructor(code: RigsError["code"], detail?: string) {
    super(code);
    this.code = code;
    this.detail = detail;
  }
}

const trouble = (error: unknown): RigsError =>
  error instanceof UntrustedError
    ? new RigsError("unsafe", error.message)
    : new RigsError("unreadable");

export interface RigsFile extends Rigs {
  /** Returns the new rig's key, which cannot be read again. */
  add(name: string): Promise<string>;
  cancel(name: string): Promise<void>;
}

const fileSchema = z.strictObject({
  rigs: z
    .array(
      z.strictObject({
        rig: z.string().regex(/^[0-9a-f]{16}$/),
        name: watchNameSchema,
        sha256: z.string().regex(/^[0-9a-f]{64}$/),
        lastHeard: z.iso.datetime({ precision: 0 }).optional(),
      }),
    )
    .max(LIMITS.rigs),
});

/** Two names that would read as one on the page are one name. */
const sameName = (a: string, b: string): boolean =>
  a.normalize("NFKC").toLowerCase() === b.normalize("NFKC").toLowerCase();

/** How often `add` and `cancel` try for the lock, and how long apart. */
const LOCK_TRIES = 50;
const LOCK_WAIT_MS = 10;

/** Who holds the lock, and how to tell that nobody does: one left by a crash is removed by hand. */
function inTheWay(lock: string): string {
  let holder = 0;
  try {
    holder = Number(readFileSync(lock, "utf8").trim());
  } catch {
    // Gone or unreadable: no number to give.
  }
  return Number.isInteger(holder) && holder > 0
    ? `${lock} is held by process ${holder}. If "ps -p ${holder}" shows no relay command, remove that file.`
    : `${lock} is held by another command. If no relay command is running, remove that file.`;
}

/** Creates the lock, or throws. One that was made and could not be filled is taken away again. */
function createLock(lock: string): void {
  const file = openSync(lock, "wx", 0o600);
  try {
    try {
      writeFileSync(file, `${process.pid}\n`);
    } finally {
      closeSync(file);
    }
  } catch (error) {
    rmSync(lock, { force: true });
    throw error;
  }
}

export function rigsFile(path: string): RigsFile {
  // Closing the file to others does not undo what they may have written in it, and the list shows no
  // keys, so one swapped under a familiar name would not be seen.
  const repair =
    "Stop the relay, remove that file and add every rig anew: a key may have been swapped.";

  function read(): Rig[] {
    let text: string | undefined;
    try {
      if (!ownFolder(dirname(path), false)) return [];
      text = readOwn(path, 0o077, repair);
    } catch (error) {
      throw trouble(error);
    }
    if (text === undefined) return [];
    try {
      return fileSchema.parse(JSON.parse(text)).rigs;
    } catch {
      // Not guessed at: a file that cannot be read lets no rig in and is not written over.
      throw new RigsError("unreadable");
    }
  }

  /** Written whole or not at all: a new file, synced, then renamed over the old one. */
  function write(rigs: Rig[]): void {
    const next = `${path}.${randomBytes(6).toString("hex")}.tmp`;
    try {
      const file = openSync(next, "wx", 0o600);
      try {
        fchmodSync(file, 0o600);
        writeFileSync(file, `${JSON.stringify({ rigs }, null, 2)}\n`);
        fsyncSync(file);
      } finally {
        closeSync(file);
      }
      renameSync(next, path);
    } finally {
      rmSync(next, { force: true });
    }
    // So that a cancel is still a cancel after the power fails.
    const folder = openSync(dirname(path), "r");
    try {
      fsyncSync(folder);
    } finally {
      closeSync(folder);
    }
  }

  /**
   * Runs `change` with no other command in between. It never holds up the thread while it waits: a
   * relay that is serving has others to answer.
   */
  async function locked<T>(tries: number, change: () => T): Promise<T> {
    try {
      ownFolder(dirname(path), true);
    } catch (error) {
      throw trouble(error);
    }
    const lock = `${path}.lock`;
    for (let left = tries; ; left--) {
      try {
        createLock(lock);
        break;
      } catch (error) {
        if (!hasCode(error, "EEXIST")) throw error;
        if (left <= 1) throw new RigsError("locked", inTheWay(lock));
        await new Promise((resolve) => setTimeout(resolve, LOCK_WAIT_MS));
      }
    }
    try {
      return change();
    } finally {
      rmSync(lock, { force: true });
    }
  }

  return {
    async list() {
      return read();
    },

    // Once: what is not written now is written the next time the relay has something to say.
    async heard(rig, at) {
      await locked(1, () => {
        const rigs = read();
        const found = rigs.find((one) => one.rig === rig);
        if (found === undefined) return;
        found.lastHeard = at;
        write(rigs);
      });
    },

    async add(name) {
      if (!watchNameSchema.safeParse(name).success) throw new RigsError("bad_name");
      const key = newRigKey();
      const sha256 = await digestOf(key);
      await locked(LOCK_TRIES, () => {
        const rigs = read();
        if (rigs.some((one) => sameName(one.name, name))) throw new RigsError("taken");
        if (rigs.length >= LIMITS.rigs) throw new RigsError("full");
        write([...rigs, { rig: randomBytes(8).toString("hex"), name, sha256 }]);
      });
      return key;
    },

    async cancel(name) {
      await locked(LOCK_TRIES, () => {
        const rigs = read();
        const kept = rigs.filter((one) => !sameName(one.name, name));
        if (kept.length === rigs.length) throw new RigsError("unknown");
        write(kept);
      });
    },
  };
}
