// `taskville watch run`, which the service of `--keep` starts (M12.10): it waits for an engine.

import { chmodSync, existsSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { lockHolder, sharing } from "../../src/watch/state.ts";
import { putKey, type Reply, testRelay } from "./helpers.ts";
import { cleanup, posix, quiet, type Rig, rig, WAIT } from "./keep-rig.ts";

// The publisher as it is, with what the command gave it kept to be asked at any moment.
const started = vi.hoisted(() => ({ allowed: undefined as (() => boolean) | undefined }));
vi.mock("../../src/watch/publisher.ts", async (load) => {
  const real = await load<typeof import("../../src/watch/publisher.ts")>();
  const start: typeof real.start = (options) => {
    started.allowed = options.allowed;
    return real.start(options);
  };
  return { ...real, start };
});

posix("watch run, which the service starts", { timeout: 60_000 }, () => {
  /** Kept, with the service stopped again: as after a restart of the computer. */
  async function restarted(options?: { key?: boolean }) {
    const at = await rig(options);
    expect(await at.keep().done).toBe(0);
    await at.manager.service?.stop();
    at.relay.received.length = 0;
    return at;
  }

  it("waits for an engine without a word and starts none", async () => {
    const at = await restarted();
    await at.engine.stop();
    const before = readdirSync(at.engine.home).sort();
    at.manager.calls.length = 0;
    const service = at.watch(["run"]);
    await at.on();
    await quiet(2_500);
    expect(service.code()).toBeUndefined();
    expect(service.said.err).toBe("");
    expect(at.relay.received).toEqual([]);
    expect(existsSync(join(at.engine.home, "engine.json"))).toBe(false);
    expect(
      readdirSync(at.engine.home)
        .filter((n) => !before.includes(n))
        .sort(),
    ).toEqual(["watch-state.json", "watch.lock"]);
    expect(at.manager.calls).toEqual([]);
    const waiting = await at.status();
    expect(waiting).toMatch(/Sharing is on since/);
    expect(waiting).toMatch(/engine cannot be read/);
    // `off` and `on` again would end the keeping, and is no help while no engine runs.
    expect(waiting).not.toMatch(/then `on` again/);
    await at.engine.restart();
    await vi.waitFor(() => expect(at.relay.states().length).toBeGreaterThan(0), WAIT);
    expect(await service.stop()).toBe(0);
  });

  it("does nothing where nothing is kept for this home", async () => {
    const at = await rig();
    const command = at.watch(["run"]);
    expect(await command.done).toBe(1);
    expect(command.said.err).toMatch(/--keep/);
    expect(at.relay.received).toEqual([]);
    expect(lockHolder(at.engine.home)).toBeUndefined();
  });

  it("ends when what is kept is taken away, also where the lock stays", async () => {
    const at = await restarted();
    const service = at.watch(["run"]);
    await at.on();
    rmSync(join(at.engine.home, "watch-keep.json"));
    expect(await service.done).toBe(0);
    expect(sharing(at.engine.home)).toBeUndefined();
  });

  it("shares nothing where another account could replace what it starts", async () => {
    const at = await restarted();
    chmodSync(at.script, 0o664);
    const service = at.watch(["run"]);
    expect(await service.done).toBe(1);
    expect(service.said.err).toContain(`chmod go-w ${at.script}`);
    expect(at.relay.received).toEqual([]);
  });

  it("takes no record for a relay on this computer", async () => {
    const at = await restarted();
    const near = await testRelay();
    cleanup.push(() => near.close());
    putKey(at.engine.home, at.key);
    const record = { ...at.kept(), relay: near.url };
    writeFileSync(join(at.engine.home, "watch-keep.json"), JSON.stringify(record));
    const service = at.watch(["run"]);
    expect(await service.done).toBe(1);
    expect(near.received).toEqual([]);
  });

  it.each([
    [
      "names another relay",
      (at: Rig, path: string) =>
        writeFileSync(path, JSON.stringify({ ...at.kept(), relay: "https://other.example.test" })),
    ],
    [
      "names another home",
      (at: Rig, path: string) =>
        writeFileSync(path, JSON.stringify({ ...at.kept(), home: at.user.path })),
    ],
    ["cannot be read", (_: Rig, path: string) => chmodSync(path, 0o644)],
  ])("sends nothing more once its record %s", async (_, change) => {
    const at = await restarted();
    const service = at.watch(["run"]);
    await vi.waitFor(() => expect(at.relay.states().length).toBeGreaterThan(0), WAIT);
    expect(started.allowed?.()).toBe(true);
    change(at, join(at.engine.home, "watch-keep.json"));
    // At once, so before the next send, not only when the command next looks.
    expect(started.allowed?.()).toBe(false);
    const sent = at.relay.states().length;
    await at.engine.project("lantern-shoal", "Lantern Shoal");
    expect(await service.done).toBe(0);
    expect(at.relay.states()).toHaveLength(sent);
    expect(sharing(at.engine.home)).toBeUndefined();
  });

  it("shares nothing from a home that another account may write to", async () => {
    const at = await restarted();
    chmodSync(at.engine.home, 0o770);
    cleanup.push(() => chmodSync(at.engine.home, 0o700));
    const service = at.watch(["run"]);
    expect(await service.done).toBe(1);
    expect(service.said.err).toMatch(/writable by group or other/);
    expect(at.relay.received).toEqual([]);
  });

  it("ends for good at a refused key", async () => {
    const at = await restarted();
    at.relay.reply((): Reply => ({ status: 401 }));
    const service = at.watch(["run"]);
    expect(await service.done).toBe(5);
    expect(at.kept().ended).toBe("bad_key");
    at.relay.received.length = 0;
    const again = at.watch(["run"]);
    expect(await again.done).toBe(5);
    await quiet(600);
    expect(at.relay.received).toEqual([]);
    const text = await at.status();
    expect(text).toMatch(/will not come back by itself[\s\S]*refused this computer's key/);
    // With the relay it was for, or `--keep` would take the one on this computer.
    expect(text).toContain(`watch on --keep --relay ${at.relay.url}`);
    expect(text).not.toContain("watch on --relay");
    expect(again.said.err).toContain(`watch on --keep --relay ${at.relay.url}`);
    // `--keep` takes no kept home, so `off` comes first, wherever it is said.
    for (const said of [again.said.err, ...text.split("\n").filter((l) => l.includes("--keep"))]) {
      expect(said).toMatch(/`taskville watch off`[\s\S]*watch on --keep/);
    }
  });
});
