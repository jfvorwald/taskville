// A cancel that arrives while the relay is writing down when the rig was last heard.

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { rigsFile } from "../src/node/rigs-file.ts";

/** Run once, in the middle of the next write of the rigs: after the read, before the rename. */
const during = vi.hoisted(() => ({ write: undefined as undefined | (() => void), locks: 0 }));
vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();
  return {
    ...fs,
    writeFileSync: (...args: Parameters<typeof fs.writeFileSync>) => {
      // A number is the descriptor of the new file; the lock is written by path.
      if (String(args[0]).endsWith(".lock")) during.locks++;
      if (typeof args[0] === "number") {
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
