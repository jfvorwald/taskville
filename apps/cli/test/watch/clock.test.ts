// M11.57 (#788): the state of a publisher is as old as its file says, by a clock that can be set
// back or forward. One dated ahead of the clock proves neither that sharing stopped nor that it
// runs. Everything is invented and lives in a temporary home.

import { spawn, spawnSync } from "node:child_process";
import { chmodSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  lockHolder,
  readRecord,
  sharing,
  WATCH_LOCK_FILE,
  WATCH_STATE_FILE,
  writeRecord,
} from "../../src/watch/state.ts";
import { cleanup, type Rig, rig, WAIT } from "./keep-rig.ts";

const DAY_MS = 86_400_000;
const RUN = "00000000-0000-4000-8000-000000000057";
const SINCE = "2026-12-27T10:00:00.000Z";

/** As after the clock was set back by a day, or forward. */
const dated = (home: string, fromNow: number) => {
  const at = new Date(Date.now() + fromNow);
  utimesSync(join(home, WATCH_STATE_FILE), at, at);
};

/** A live process that is no publisher, or a publisher that is stopped. */
function sleeper(): number {
  const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 120000)"]);
  cleanup.push(() => child.kill("SIGKILL"));
  return child.pid as number;
}

/** A state in the home as `watch on` leaves it, held by `pid`. */
function held(at: Rig, pid: number, more: { kept?: true } = {}) {
  writeFileSync(join(at.engine.home, WATCH_LOCK_FILE), `${pid}`, { mode: 0o600 });
  const record = {
    pid,
    run: RUN,
    since: SINCE,
    relay: at.relay.url,
    engine: "following" as const,
    problems: [],
    ...more,
  };
  writeRecord(at.engine.home, record);
}

/** `watch on` in this process, once it shares. */
async function shared() {
  const at = await rig();
  const running = at.watch(["on", "--relay", at.relay.url, "--yes"]);
  await vi.waitFor(() => expect(sharing(at.engine.home)?.sent).toBeDefined(), WAIT);
  return { at, running };
}

async function json(at: Rig) {
  return JSON.parse(await at.status(true));
}

describe("watch status after the clock was set", { timeout: 60_000 }, () => {
  it.each([
    ["back a day", DAY_MS],
    ["forward a day", -DAY_MS],
  ])("says that sharing is on while the publisher runs: %s", async (_, fromNow) => {
    const { at } = await shared();
    dated(at.engine.home, fromNow);
    // Read at once, before the publisher's next beat.
    const text = await at.status();
    expect(text).toContain("Sharing is on since ");
    expect(text).not.toMatch(/Sharing is off/);
  });

  it("waits for the beat of a publisher that another process is", async () => {
    const at = await rig();
    const pid = sleeper();
    held(at, pid);
    dated(at.engine.home, DAY_MS);
    const later = setTimeout(() => held(at, pid), 700);
    cleanup.push(() => clearTimeout(later));
    expect(await at.status()).toContain(`Sharing is on since ${SINCE}, to ${at.relay.url}.`);
  });

  // Root may read anything, and Windows has an access list instead.
  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "does not say off where the lock can no longer be read while it waits",
    async () => {
      const at = await rig();
      held(at, sleeper());
      dated(at.engine.home, DAY_MS);
      const lock = join(at.engine.home, WATCH_LOCK_FILE);
      const later = setTimeout(() => chmodSync(lock, 0o000), 500);
      cleanup.push(() => clearTimeout(later));
      const command = at.watch(["status"]);
      expect(await command.done).toBe(1);
      expect(command.said.out).toBe("");
      expect(command.said.err).toContain("Cannot tell whether this computer is shared");
      expect(command.said.err).toContain(lock);
    },
  );

  it("claims neither on nor off where the state dated ahead is not renewed", async () => {
    const at = await rig();
    const pid = sleeper();
    held(at, pid);
    dated(at.engine.home, DAY_MS);
    const text = await at.status();
    expect(text).not.toMatch(/Sharing is off|Sharing is on|It last ran/);
    expect(text).toContain(`Sharing may be on: process ${pid} holds it`);
    expect(text).toContain("dated ahead of this computer's clock");
    expect(text).toContain("`taskville watch off`");
    const told = await json(at);
    expect(told).toMatchObject({
      sharing: null,
      since: SINCE,
      problems: [{ code: "not_renewed" }],
    });
    // Why it is dated ahead was not looked into.
    expect(text + JSON.stringify(told)).not.toMatch(/set back/);

    // The remedy that it names.
    const off = at.watch(["off"]);
    expect(await off.done).toBe(0);
    expect(off.said.out).toMatch(/^Sharing is off\.\n/);
    expect(lockHolder(at.engine.home)).toBeUndefined();
    const after = await at.status();
    expect(after).toContain("Sharing is off.\n");
    expect(after).not.toContain("may be on");
  });

  it("does not take a state for renewed because the clock has caught up with it", async () => {
    const at = await rig();
    const pid = sleeper();
    held(at, pid);
    // Ahead by just more than a state stays fresh: a second on, it would pass for fresh.
    dated(at.engine.home, 11_000);
    const text = await at.status();
    expect(text).toContain(`Sharing may be on: process ${pid} holds it`);
    expect(text).not.toContain("Sharing is on");
    expect(text).toContain("dated ahead of this computer's clock");
  });

  it("claims no off either where an old state is not renewed by the process that holds it", async () => {
    const at = await rig();
    const pid = sleeper();
    held(at, pid);
    dated(at.engine.home, -DAY_MS);
    const text = await at.status();
    expect(text).not.toMatch(/Sharing is off|clock/);
    expect(text).toContain(`Sharing may be on: process ${pid} holds it`);
    const off = at.watch(["off"]);
    expect(await off.done).toBe(0);
    expect(off.said.out).toBe("Sharing is off.\n");
  });

  it("says off, and no end after now, where the process is gone", async () => {
    const at = await rig();
    const gone = spawnSync(process.execPath, ["-e", ""]).pid as number;
    held(at, gone);
    dated(at.engine.home, DAY_MS);
    const text = await at.status();
    expect(text).toContain("Sharing is off.\n");
    expect(text).toContain(`It last ran from ${SINCE}, to ${at.relay.url}.`);
    expect(text).not.toContain("to about");
    expect(text).toContain("dated ahead of this computer's clock");
    expect(await json(at)).toMatchObject({ sharing: false });
  });

  // The 10 s that a state may be ahead are for a publisher that runs.
  it("gives no end that is later than now, however little, to one that has ended", async () => {
    const at = await rig();
    const gone = spawnSync(process.execPath, ["-e", ""]).pid as number;
    held(at, gone);
    dated(at.engine.home, 5_000);
    const text = await at.status();
    expect(text).toContain("Sharing is off.\n");
    expect(text).not.toContain("to about");
    expect(text).toContain("dated ahead of this computer's clock");
  });

  it("does not say that `off` found it off already", async () => {
    const { at, running } = await shared();
    dated(at.engine.home, DAY_MS);
    const off = at.watch(["off"]);
    expect(await off.done).toBe(0);
    expect(off.said.out).toBe("Sharing is off.\n");
    expect(await running.done).toBe(0);
    expect(readRecord(at.engine.home)).toBeUndefined();
  });

  // The stand-in for the service manager is one of Linux.
  const linux = it.skipIf(process.platform === "win32");
  linux(
    "says of a kept one that does not run its beat neither off nor that it is not running",
    async () => {
      const at = await rig();
      expect(await at.keep().done).toBe(0);
      await at.manager.service?.stop();
      const pid = sleeper();
      held(at, pid, { kept: true });
      dated(at.engine.home, DAY_MS);
      const text = await at.status();
      expect(text).toContain("Sharing may be on");
      expect(text).not.toMatch(/Sharing is off|It is not running now/);
    },
  );
});
