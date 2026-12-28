// The lock on the rigs file: a cancel that arrives while "last heard" is being written, and a disk
// that fills up.

import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { rigsFile } from "../src/node/rigs-file.ts";

/** `write` is run once, in the middle of the next write of the rigs: after the read, before the
 * rename. `full` leaves no room for what goes into a lock. */
const during = vi.hoisted(() => ({
  write: undefined as undefined | (() => void),
  locks: 0,
  full: false,
}));
vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();
  return {
    ...fs,
    openSync: (...args: Parameters<typeof fs.openSync>) => {
      if (String(args[0]).endsWith(".lock")) during.locks++;
      return fs.openSync(...args);
    },
    writeFileSync: (...args: Parameters<typeof fs.writeFileSync>) => {
      // The rigs begin with a brace; a lock holds a process number.
      if (during.full && args[1] === `${process.pid}\n`) {
        throw Object.assign(new Error("no room"), { code: "ENOSPC" });
      }
      if (String(args[1]).startsWith("{")) {
        const run = during.write;
        during.write = undefined;
        run?.();
      }
      fs.writeFileSync(...args);
    },
  };
});

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "relay-race-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

it("last heard tries the lock once and gives up at once", async () => {
  const path = join(dir, "rigs.json");
  const file = rigsFile(path);
  await file.add("Desk");
  writeFileSync(`${path}.lock`, "");
  during.locks = 0;
  let answer: string | undefined;
  file.heard("0".repeat(16), "2026-12-27T12:00:00Z").catch((error) => {
    answer = error.code;
  });
  await new Promise((resolve) => setImmediate(resolve));
  expect(answer).toBe("locked");
  expect(during.locks).toBe(1);
});

it("a lock whose process number cannot be written is taken away again", async () => {
  const file = rigsFile(join(dir, "rigs.json"));
  await file.add("Desk");
  during.full = true;
  await expect(file.cancel("Desk")).rejects.toMatchObject({ code: "ENOSPC" });
  during.full = false;
  expect(readdirSync(dir)).toEqual(["rigs.json"]);
  await file.cancel("Desk");
  expect(await file.list()).toEqual([]);
});

it("a cancel between the read and the save of last heard stays a cancel", async () => {
  const path = join(dir, "rigs.json");
  const file = rigsFile(path);
  await file.add("Desk");
  const [desk] = await file.list();
  let cancelled: Promise<void> | undefined;
  during.write = () => {
    // Another process, as far as the file can tell.
    cancelled = rigsFile(path).cancel("Desk");
  };
  await file.heard(desk?.rig as string, "2026-12-27T12:00:00Z");
  expect(cancelled).toBeDefined();
  await cancelled;
  expect(await file.list()).toEqual([]);
});
