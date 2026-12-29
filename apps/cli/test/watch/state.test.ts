// What says that something is shared (M12.05): the publisher's lock and its state file in the
// Taskville home. The mark on the local page and `watch status` are read from them, so they must
// go off when the publisher is gone, however it went.

import { spawnSync } from "node:child_process";
import {
  chmodSync,
  lstatSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { letOthersRead, mode as modeOf } from "../../../engine/test/access.ts";
import {
  lockHolder,
  readRecord,
  removeRecord,
  sharing,
  WATCH_LOCK_FILE,
  WATCH_STATE_FILE,
  type WatchRecord,
  writeRecord,
} from "../../src/watch/state.ts";
import { tempDir } from "../helpers.ts";

let dir: ReturnType<typeof tempDir>;
let home: string;
beforeEach(() => {
  dir = tempDir("taskville-watch-state-");
  home = dir.path;
});
afterEach(() => dir.remove());

const record = (more: Partial<WatchRecord> = {}): WatchRecord => ({
  pid: process.pid,
  run: "00000000-0000-4000-8000-000000000001",
  since: "2026-12-27T10:00:00.000Z",
  relay: "http://127.0.0.1:4790",
  engine: "following",
  problems: [],
  ...more,
});
const lock = (pid: number = process.pid) =>
  writeFileSync(join(home, WATCH_LOCK_FILE), `${pid}`, { mode: 0o600 });
const on = (more: Partial<WatchRecord> = {}) => {
  lock(more.pid);
  writeRecord(home, record(more));
};
const file = () => join(home, WATCH_STATE_FILE);
const longAgo = () => utimesSync(file(), new Date(0), new Date(0));
/** The number of a process that has ended. */
const gone = () => spawnSync(process.execPath, ["-e", ""]).pid as number;

describe("what says that something is shared", () => {
  it("says nothing in a home where nothing ran", () => {
    expect(sharing(home)).toBeUndefined();
    expect(readRecord(home)).toBeUndefined();
    expect(lockHolder(home)).toBeUndefined();
  });

  it("says since when while the lock and the state are one live process's", () => {
    on();
    expect(sharing(home)).toMatchObject({ since: "2026-12-27T10:00:00.000Z", pid: process.pid });
  });

  it("is off as soon as the lock is gone or another's", () => {
    on();
    rmSync(join(home, WATCH_LOCK_FILE));
    expect(sharing(home)).toBeUndefined();
    lock(process.ppid);
    expect(sharing(home)).toBeUndefined();
  });

  it("is off when the process is gone, as after kill -9", () => {
    on({ pid: gone() });
    expect(sharing(home)).toBeUndefined();
    expect(readRecord(home)).toBeDefined();
  });

  it("is not kept on by another program that got the number: the state must be fresh", () => {
    on();
    longAgo();
    expect(sharing(home)).toBeUndefined();
  });

  it("is made fresh by writing the same again, without a new file", () => {
    on();
    longAgo();
    const before = statSync(file()).ino;
    writeRecord(home, record());
    expect(sharing(home)).toBeDefined();
    expect(statSync(file()).ino).toBe(before);
  });

  it("keeps what was written, closed to others", () => {
    const sent = { at: "2026-12-27T10:00:01.000Z", body: '{"sessionName":"Session"}' };
    on({ sent, answer: 204, problems: ["relay_refused"] });
    expect(readRecord(home)).toMatchObject(
      record({ sent, answer: 204, problems: ["relay_refused"] }),
    );
    expect(modeOf(file())).toBe(0o600);
    removeRecord(home);
    expect(readRecord(home)).toBeUndefined();
  });

  it("keeps since when the front refuses, and takes nothing else for it", () => {
    const refusedSince = "2026-12-27T10:00:02.000Z";
    on({ refusedSince, problems: ["front_refused"] });
    expect(readRecord(home)).toMatchObject({ refusedSince });
    writeRecord(home, record({ refusedSince: "\u001b[2J" }));
    expect(readRecord(home)).toBeUndefined();
  });

  it("follows no link: not to read, and not to write", () => {
    const elsewhere = join(home, "elsewhere");
    writeFileSync(elsewhere, `${JSON.stringify(record())}\n`, { mode: 0o600 });
    symlinkSync(elsewhere, file());
    lock();
    expect(readRecord(home)).toBeUndefined();
    expect(sharing(home)).toBeUndefined();

    writeRecord(home, record({ relay: "http://127.0.0.1:4791" }));
    expect(lstatSync(file()).isFile()).toBe(true);
    expect(readFileSync(elsewhere, "utf8")).toBe(`${JSON.stringify(record())}\n`);

    rmSync(join(home, WATCH_LOCK_FILE));
    writeFileSync(elsewhere, `${process.pid}`);
    symlinkSync(elsewhere, join(home, WATCH_LOCK_FILE));
    expect(lockHolder(home)).toBeUndefined();
    expect(sharing(home)).toBeUndefined();
  });

  it("is not on with a state dated ahead of the clock", () => {
    on();
    const ahead = new Date(Date.now() + 60_000);
    utimesSync(file(), ahead, ahead);
    expect(sharing(home)).toBeUndefined();
  });

  it.each([WATCH_STATE_FILE, WATCH_LOCK_FILE])("takes a %s open to others for none", (name) => {
    on();
    letOthersRead(join(home, name));
    expect(sharing(home)).toBeUndefined();
    // Windows looks at the home once in a process; elsewhere the mode is read each time.
    if (process.platform === "win32") return;
    chmodSync(join(home, name), 0o600);
    expect(sharing(home)).toBeDefined();
  });

  it.skipIf(process.getuid === undefined)("takes another user's files for none", () => {
    on();
    const other = (process.getuid?.() ?? 0) + 1;
    const uid = vi.spyOn(process, "getuid").mockReturnValue(other);
    try {
      expect(readRecord(home)).toBeUndefined();
      expect(lockHolder(home)).toBeUndefined();
    } finally {
      uid.mockRestore();
    }
  });

  // On Windows this account's own process may refuse a signal, as an administrator's does.
  it.skipIf(process.platform === "win32")(
    "does not count a process of another user as alive",
    () => {
      on();
      const kill = vi.spyOn(process, "kill").mockImplementation(() => {
        throw Object.assign(new Error("synthetic"), { code: "EPERM" });
      });
      try {
        expect(sharing(home)).toBeUndefined();
      } finally {
        kill.mockRestore();
      }
    },
  );

  it.each([
    ["no JSON", "{"],
    ["no object", "[1]"],
    ["no process", JSON.stringify(record({ pid: -1 }))],
    ["a time that is none", JSON.stringify(record({ since: "\u001b[2J" }))],
    ["a relay elsewhere", JSON.stringify(record({ relay: "http://example.invalid:80" }))],
    ["an unknown problem", JSON.stringify(record({ problems: ["\u001b[2J" as never] }))],
    ["more than a state can take", JSON.stringify(record({ since: "x".repeat(512 * 1024) }))],
  ])("takes a state file with %s for no state", (_, text) => {
    lock();
    writeFileSync(file(), text, { mode: 0o600 });
    expect(readRecord(home)).toBeUndefined();
    expect(sharing(home)).toBeUndefined();
  });
});
