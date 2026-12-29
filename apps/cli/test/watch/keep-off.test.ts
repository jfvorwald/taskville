// `taskville watch off` where sharing is kept (M12.10): all of it is taken away.

import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { acquireLock } from "../../src/commands/serve.ts";
import { sharing } from "../../src/watch/state.ts";
import { cleanup, keeping, posix, quiet, rig, there, WAIT } from "./keep-rig.ts";

posix("watch off, where sharing is kept", { timeout: 60_000 }, () => {
  it("takes all of it away", async () => {
    const at = await keeping();
    const unit = at.unit();
    const link = at.wants();
    const off = at.watch(["off"]);
    expect(await off.done).toBe(0);
    expect(off.said.out).toContain("Sharing is off.\n");
    expect(off.said.out).toContain(`no longer comes back by itself: removed ${unit}`);
    expect(off.said.out).not.toMatch(/by hand/);
    expect(existsSync(unit)).toBe(false);
    expect(there(link)).toBe(false);
    expect(at.kept()).toBeUndefined();
    expect(sharing(at.engine.home)).toBeUndefined();
    expect(await at.manager.service?.done).toBe(0);
    const after = at.watch(["off"]);
    expect(await after.done).toBe(0);
    expect(after.said.out).toBe("Sharing is already off.\n");
  });

  it("takes the files away where the service manager does not answer, and says the rest", async () => {
    const at = await keeping();
    const unit = at.unit();
    const link = at.wants();
    const name = at.unitNames()[0] as string;
    at.manager.refuses = () => true;
    const off = at.watch(["off"]);
    expect(await off.done).toBe(1);
    expect(off.said.out).toContain(`  systemctl --user stop ${name}\n`);
    expect(off.said.out).toContain("  systemctl --user daemon-reload\n");
    expect(off.said.out).toMatch(/sends nothing more/i);
    expect(existsSync(unit)).toBe(false);
    expect(there(link)).toBe(false);
    expect(at.kept()).toBeUndefined();
    expect(await at.manager.service?.done).toBe(0);
  });

  it("needs no HOME where the record names the file", async () => {
    const at = await keeping();
    const unit = at.unit();
    const off = at.watch(["off"], { env: {} });
    expect(await off.done).toBe(0);
    expect(there(unit)).toBe(false);
    expect(at.kept()).toBeUndefined();
  });

  it("removes the record also where the system's file cannot be told", async () => {
    const at = await keeping();
    const file = join(at.user.path, "other.service");
    writeFileSync(join(at.engine.home, "watch-keep.json"), JSON.stringify({ ...at.kept(), file }));
    const off = at.watch(["off"], { env: {} });
    expect(await off.done).toBe(1);
    // Named, and no command to remove what may be anybody's.
    expect(off.said.out).toContain(file);
    expect(off.said.out).not.toContain(`rm ${file}`);
    expect(at.kept()).toBeUndefined();
  });

  it("ends what the one it waited for started, before it says off", async () => {
    const at = await rig();
    let go = () => {};
    const command = at.keep({
      confirm: async () => {
        // The look after the yes: the keep lock is held, the publisher's not yet.
        at.manager.held = "is-active";
        at.manager.holds = new Promise((resolve) => {
          go = resolve;
        });
        return true;
      },
    });
    await vi.waitFor(
      () => expect(at.manager.calls.filter((c) => c[2] === "is-active")).toHaveLength(2),
      WAIT,
    );
    const off = at.watch(["off"]);
    await quiet(600);
    expect(off.said.out).toBe("");
    go();
    expect(await command.done).toBe(0);
    expect(await off.done).toBe(0);
    expect(sharing(at.engine.home)).toBeUndefined();
    expect(off.said.out).toMatch(/^Sharing is off\.\n/);
    expect(at.kept()).toBeUndefined();
    expect(at.unitNames()).toEqual([]);
  });

  it("looks at the file again after its wait, and leaves one that was edited", async () => {
    const at = await keeping();
    await at.manager.service?.stop();
    const unit = at.unit();
    const release = await acquireLock(at.engine.home, { file: "watch-keep.lock", waitMs: 0 });
    at.manager.calls.length = 0;
    const off = at.watch(["off"]);
    await quiet(600);
    expect(off.code()).toBeUndefined();
    writeFileSync(unit, "mine\n");
    release();
    expect(await off.done).toBe(0);
    expect(off.said.out).toContain(`${unit} is left alone`);
    expect(off.said.out).toContain(`  rm ${unit}\n`);
    expect(readFileSync(unit, "utf8")).toBe("mine\n");
    expect(at.manager.calls).toEqual([]);
  });

  it("leaves a file that changed while the service was stopped", async () => {
    const at = await keeping();
    const unit = at.unit();
    at.manager.refuses = (argv) => {
      if (argv[2] === "disable") writeFileSync(unit, "mine\n");
      return false;
    };
    const off = at.watch(["off"]);
    expect(await off.done).toBe(1);
    expect(off.said.out).toContain(`  rm ${unit}\n`);
    expect(off.said.out).not.toContain("removed");
    expect(readFileSync(unit, "utf8")).toBe("mine\n");
    expect(at.kept()).toBeUndefined();
  });

  it("works with the engine and the relay gone", async () => {
    const at = await keeping();
    await at.relay.close();
    await at.engine.stop();
    const off = at.watch(["off"]);
    expect(await off.done).toBe(0);
    expect(at.unitNames()).toEqual([]);
    expect(at.kept()).toBeUndefined();
  });

  it("names a file it cannot remove, with the command for it", async () => {
    const at = await keeping();
    const unit = at.unit();
    chmodSync(at.units, 0o500);
    cleanup.push(() => chmodSync(at.units, 0o700));
    const off = at.watch(["off"]);
    expect(await off.done).toBe(1);
    expect(off.said.out).toContain(`  rm ${unit}\n`);
    expect(existsSync(unit)).toBe(true);
    // What is left does nothing: nothing is kept for this home any more.
    expect(at.kept()).toBeUndefined();
  });
});
