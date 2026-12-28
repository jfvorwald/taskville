// The lock on the rigs file: a cancel that arrives while "last heard" is being written, and a disk
// that fills up.

import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { rigsFile } from "../src/node/rigs-file.ts";

/** `write` is run once, in the middle of the next write of the rigs: after the read, before the
 * rename. `full` leaves no room for what goes into a lock, said when it is written or, as some file
 * systems do, only when it is closed. */
const during = vi.hoisted(() => ({
  write: undefined as undefined | (() => void),
  locks: 0,
  lock: undefined as undefined | number,
  full: undefined as undefined | "written" | "closed",
}));
const noRoom = () => Object.assign(new Error("no room"), { code: "ENOSPC" });
vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();
  return {
    ...fs,
    openSync: (...args: Parameters<typeof fs.openSync>) => {
      const lock = String(args[0]).endsWith(".lock");
      if (lock) during.locks++;
      const file = fs.openSync(...args);
      if (lock) during.lock = file;
      return file;
    },
    closeSync: (file: number) => {
      fs.closeSync(file);
      if (during.full === "closed" && file === during.lock) throw noRoom();
    },
    writeFileSync: (...args: Parameters<typeof fs.writeFileSync>) => {
      // The rigs begin with a brace; a lock holds a process number.
      if (during.full === "written" && args[1] === `${process.pid}\n`) throw noRoom();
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

it.each(["written", "closed"] as const)(
  "a lock that cannot be %s is taken away again",
  async (when) => {
    const file = rigsFile(join(dir, "rigs.json"));
    await file.add("Desk");
    during.full = when;
    await expect(file.cancel("Desk")).rejects.toMatchObject({ code: "ENOSPC" });
    during.full = undefined;
    expect(readdirSync(dir)).toEqual(["rigs.json"]);
    await file.cancel("Desk");
    expect(await file.list()).toEqual([]);
  },
);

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
