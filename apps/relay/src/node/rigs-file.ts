// The rigs file: rig, name, key digest and last heard, readable by its owner alone. The running
// relay and the `add` and `cancel` commands are separate processes, so every change is made under
// a lock: without it, a "last heard" written by the relay could put a cancelled rig back.

import { randomBytes } from "node:crypto";
import {
  closeSync,
  fchmodSync,
  fsyncSync,
  mkdirSync,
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

export class RigsError extends Error {
  readonly code: "unreadable" | "locked" | "bad_name" | "taken" | "full" | "unknown";
  constructor(code: RigsError["code"]) {
    super(code);
    this.code = code;
  }
}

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

const LOCK_TRIES = 50;
const LOCK_WAIT_MS = 10;

const sleep = (ms: number): void => {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
};

const hasCode = (error: unknown, code: string): boolean =>
  (error as NodeJS.ErrnoException).code === code;

export function rigsFile(path: string): RigsFile {
  function read(): Rig[] {
    let text: string;
    try {
      text = readFileSync(path, "utf8");
    } catch (error) {
      if (hasCode(error, "ENOENT")) return [];
      throw new RigsError("unreadable");
    }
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

  /** Runs `change` with no other command in between. A lock left by a crash is removed by hand. */
  function locked<T>(change: () => T): T {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    const lock = `${path}.lock`;
    for (let tries = 1; ; tries++) {
      try {
        closeSync(openSync(lock, "wx", 0o600));
        break;
      } catch (error) {
        if (!hasCode(error, "EEXIST")) throw error;
        if (tries === LOCK_TRIES) throw new RigsError("locked");
        sleep(LOCK_WAIT_MS);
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

    async heard(rig, at) {
      locked(() => {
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
      locked(() => {
        const rigs = read();
        if (rigs.some((one) => sameName(one.name, name))) throw new RigsError("taken");
        if (rigs.length >= LIMITS.rigs) throw new RigsError("full");
        write([...rigs, { rig: randomBytes(8).toString("hex"), name, sha256 }]);
      });
      return key;
    },

    async cancel(name) {
      locked(() => {
        const rigs = read();
        const kept = rigs.filter((one) => !sameName(one.name, name));
        if (kept.length === rigs.length) throw new RigsError("unknown");
        write(kept);
      });
    },
  };
}
