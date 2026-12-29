// `taskville watch off` (M12.10) beside what is not this home's, or cannot be removed: it is left and
// named.

import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import type { WatchIo } from "../../src/commands/watch.ts";
import { sharing } from "../../src/watch/state.ts";
import { keeping, posix, type Rig, there } from "./keep-rig.ts";

posix("watch off, beside what is not its own", { timeout: 60_000 }, () => {
  it("leaves another home's service alone where the record was copied", async () => {
    const at = await keeping();
    const copy = join(at.user.path, "copy");
    mkdirSync(copy, { mode: 0o700 });
    const record = readFileSync(join(at.engine.home, "watch-keep.json"));
    writeFileSync(join(copy, "watch-keep.json"), record, { mode: 0o600 });
    at.manager.calls.length = 0;
    const off = at.watch(["off"], {}, copy);
    expect(await off.done).toBe(0);
    expect(off.said.out).not.toContain("removed");
    expect(off.said.out).toContain(`${at.unit()} is left alone`);
    expect(at.manager.calls).toEqual([]);
    expect(existsSync(join(copy, "watch-keep.json"))).toBe(false);
    expect(there(at.wants())).toBe(true);
    expect(at.kept()).toBeDefined();
    expect(sharing(at.engine.home)).toBeDefined();
  });

  it.each([
    ["is edited to say the home is its own", (copy: string) => ({ home: copy })],
    ["names a home that is not there", (copy: string) => ({ home: join(copy, "gone") })],
  ])("leaves another home's service alone where the record %s", async (_, change) => {
    const at = await keeping();
    const copy = join(at.user.path, "copy");
    mkdirSync(copy, { mode: 0o700 });
    const record = { ...at.kept(), ...change(copy) };
    writeFileSync(join(copy, "watch-keep.json"), JSON.stringify(record), { mode: 0o600 });
    at.manager.calls.length = 0;
    const off = at.watch(["off"], {}, copy);
    // The file's name is not the one for the home it says, so it is not taken for that home's.
    expect(await off.done).toBe(1);
    expect(off.said.out).toContain(`The record names ${at.unit()}, which is not a file`);
    expect(off.said.out).toContain("Nothing of the system's was removed.");
    expect(at.manager.calls).toEqual([]);
    expect(existsSync(join(copy, "watch-keep.json"))).toBe(false);
    expect(there(at.wants())).toBe(true);
    expect(sharing(at.engine.home)).toBeDefined();
  });

  it("stops nothing by another home's record, also where its file is gone", async () => {
    const at = await keeping();
    const copy = join(at.user.path, "copy");
    mkdirSync(copy, { mode: 0o700 });
    const record = readFileSync(join(at.engine.home, "watch-keep.json"));
    writeFileSync(join(copy, "watch-keep.json"), record, { mode: 0o600 });
    rmSync(at.unit());
    at.manager.calls.length = 0;
    expect(await at.watch(["off"], {}, copy).done).toBe(0);
    expect(at.manager.calls).toEqual([]);
    expect(sharing(at.engine.home)).toBeDefined();
  });

  /** The file stays, named, with the commands that remove it; this home keeps nothing. */
  async function leftAlone(at: Rig, unit: string, io: Partial<WatchIo> = {}, home?: string) {
    const name = unit.slice(unit.lastIndexOf("/") + 1);
    at.manager.calls.length = 0;
    const off = at.watch(["off"], io, home);
    expect(await off.done).toBe(0);
    expect(off.said.out).toContain(`${unit} is left alone`);
    expect(off.said.out).toContain(`  systemctl --user disable --now ${name}\n  rm ${unit}\n`);
    expect(off.said.out).not.toContain("removed");
    expect(there(unit)).toBe(true);
    expect(at.manager.calls).toEqual([]);
    return off;
  }

  it.each([
    ["was changed", (text: string) => `${text}# mine\n`],
    [
      "names another Node than the record does",
      (text: string) => text.replace(/ExecStart="[^"]*"/, 'ExecStart="/opt/node"'),
    ],
  ])("leaves a file that %s, and takes its own record", async (_, change) => {
    const at = await keeping();
    const unit = at.unit();
    writeFileSync(unit, change(readFileSync(unit, "utf8")));
    const text = readFileSync(unit, "utf8");
    await leftAlone(at, unit);
    expect(readFileSync(unit, "utf8")).toBe(text);
    expect(at.kept()).toBeUndefined();
    expect(await at.manager.service?.done).toBe(0);
  });

  it("leaves a link to another file where the unit was, and says so", async () => {
    const at = await keeping();
    await at.manager.service?.stop();
    const unit = at.unit();
    const aside = join(at.user.path, "aside.service");
    renameSync(unit, aside);
    symlinkSync(aside, unit);
    await leftAlone(at, unit);
  });

  it("only reports a file of this home's name that has no record", async () => {
    const at = await keeping();
    await at.manager.service?.stop();
    const unit = at.unit();
    rmSync(join(at.engine.home, "watch-keep.json"));
    expect(await at.status()).toContain(`${unit} is there`);
    await leftAlone(at, unit);
    expect(there(at.wants())).toBe(true);
  });

  it("names the service of a home that was moved, with the commands that remove it", async () => {
    const at = await keeping();
    const unit = at.unit();
    await at.manager.service?.stop();
    await at.engine.stop();
    const moved = `${at.engine.home}-moved`;
    renameSync(at.engine.home, moved);
    await leftAlone(at, unit, {}, moved);
    expect(existsSync(join(moved, "watch-keep.json"))).toBe(false);
  });

  it("only reports the service of a home that was deleted, and makes no home", async () => {
    const at = await keeping();
    const unit = at.unit();
    await at.manager.service?.stop();
    await at.engine.stop();
    rmSync(at.engine.home, { recursive: true });
    await leftAlone(at, unit);
    expect(existsSync(at.engine.home)).toBe(false);
  });

  it.each([
    ["with no record left", true],
    ["with its record", false],
  ])("takes away a link that points at nothing, %s", async (_, noRecord) => {
    const at = await keeping();
    await at.manager.service?.stop();
    const link = at.wants();
    rmSync(at.unit());
    if (noRecord) rmSync(join(at.engine.home, "watch-keep.json"));
    expect(there(link)).toBe(true);
    const off = at.watch(["off"]);
    expect(await off.done).toBe(0);
    expect(there(link)).toBe(false);
  });

  it("removes the lock where the record is a folder, and says what stayed", async () => {
    const at = await keeping();
    const record = join(at.engine.home, "watch-keep.json");
    rmSync(record);
    mkdirSync(join(record, "in"), { recursive: true });
    const off = at.watch(["off"]);
    expect(await off.done).toBe(1);
    expect(off.said.err).toContain(record);
    expect(off.said.err).not.toContain("watch.lock");
    expect(off.said.err).not.toContain("still on");
    expect(await at.manager.service?.done).toBe(0);
    expect(sharing(at.engine.home)).toBeUndefined();
  });

  it("removes the record where the lock is a folder, and names the lock", async () => {
    const at = await keeping();
    const lock = join(at.engine.home, "watch.lock");
    await at.manager.service?.stop();
    mkdirSync(join(lock, "in"), { recursive: true });
    const off = at.watch(["off"]);
    expect(await off.done).toBe(1);
    expect(off.said.err).toContain(lock);
    expect(off.said.err).not.toContain("watch-keep.json");
    expect(at.kept()).toBeUndefined();
  });

  it("names both where neither can be removed", async () => {
    const at = await keeping();
    const lock = join(at.engine.home, "watch.lock");
    const record = join(at.engine.home, "watch-keep.json");
    await at.manager.service?.stop();
    for (const path of [lock, record]) {
      rmSync(path, { force: true });
      mkdirSync(join(path, "in"), { recursive: true });
    }
    const off = at.watch(["off"]);
    expect(await off.done).toBe(1);
    expect(off.said.err).toContain(record);
    expect(off.said.err).toContain(lock);
  });
});
