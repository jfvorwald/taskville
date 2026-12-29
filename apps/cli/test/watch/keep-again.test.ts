// `taskville watch on --keep` (M12.10) where something is kept already, or comes in between.

import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { expect, it, vi } from "vitest";
import type { WatchIo } from "../../src/commands/watch.ts";
import { lockHolder, sharing } from "../../src/watch/state.ts";
import { putKey, rigKey, testRelay } from "./helpers.ts";
import {
  alone,
  cleanup,
  openToGroup,
  posix,
  quiet,
  type Rig,
  rig,
  there,
  WAIT,
} from "./keep-rig.ts";
import { tlsRelay } from "./tls-helpers.ts";

posix("watch on --keep, beside what is there", { timeout: 60_000 }, () => {
  /** `--keep` again must end before anything is asked, read, written or stopped. */
  async function refusesAgain(at: Rig, more: string[] = [], io: Partial<WatchIo> = {}) {
    const files = () =>
      [join(at.engine.home, "watch-key"), join(at.engine.home, "watch-keep.json")].map((path) =>
        lstatSync(path, { throwIfNoEntry: false })?.isFile() ? readFileSync(path, "utf8") : "",
      );
    const before = files();
    at.manager.calls.length = 0;
    const confirm = vi.fn(async () => true);
    const readSecret = vi.fn(async () => rigKey());
    const command = at.keep({ confirm, readSecret, ...io }, more);
    expect(await command.done).toBe(1);
    expect(confirm).not.toHaveBeenCalled();
    expect(readSecret).not.toHaveBeenCalled();
    expect(command.said.out).toBe("");
    expect(files()).toEqual(before);
    for (const call of at.manager.calls) {
      expect(["show-environment", "is-active", undefined]).toContain(call[2]);
    }
    return command.said.err;
  }

  it("asks for `watch off` first where the home is kept, and leaves the key as it is", async () => {
    const at = await rig();
    expect(await at.keep().done).toBe(0);
    await at.manager.service?.stop();
    const other = await tlsRelay();
    cleanup.push(() => other.close());
    const err = await refusesAgain(at, ["--relay", other.url]);
    expect(err).toMatch(/kept already[\s\S]*`taskville watch off` first/);
    expect(err.trim().split("\n")).toHaveLength(1);
  });

  it.each([
    ["cannot be read", (path: string) => chmodSync(path, 0o644)],
    [
      "is a folder",
      (path: string) => {
        rmSync(path);
        mkdirSync(path);
      },
    ],
    ["is no record", (path: string) => writeFileSync(path, "{}")],
  ])("asks for it also where the record %s", async (_, change) => {
    const at = await rig();
    const path = join(at.engine.home, "watch-keep.json");
    writeFileSync(path, "{}", { mode: 0o600 });
    change(path);
    expect(await refusesAgain(at)).toMatch(/`taskville watch off` first/);
  });

  it.each([
    [
      "a file of this home's name",
      (at: Rig, unit: string) => {
        rmSync(at.wants());
        writeFileSync(unit, "theirs\n");
      },
      (unit: string) => [`systemctl --user disable --now ${nameOf(unit)}`, `rm ${unit}`],
    ],
    [
      "a link that points at nothing",
      (_: Rig, unit: string) => rmSync(unit),
      (_: string, link: string) => [`rm ${link}`],
    ],
    [
      "a job the service manager holds",
      (at: Rig, unit: string) => {
        rmSync(at.wants());
        rmSync(unit);
        at.manager.holding = true;
      },
      (unit: string) => [`systemctl --user stop ${nameOf(unit)}`],
    ],
  ])("writes nothing where %s is there, and says what removes it", async (_, leave, commands) => {
    const at = await rig();
    expect(await at.keep().done).toBe(0);
    await at.manager.service?.stop();
    const unit = at.unit();
    const link = at.wants();
    rmSync(join(at.engine.home, "watch-keep.json"));
    leave(at, unit);
    const left = [there(unit), there(link)];
    const err = await refusesAgain(at);
    expect(err).toMatch(/nothing was changed/);
    expect(err.split("\n").slice(1, -1)).toEqual(commands(unit, link).map((c) => `  ${c}`));
    expect([there(unit), there(link)]).toEqual(left);
  });

  it.each([
    [
      "a record",
      (at: Rig, _unit: string) =>
        writeFileSync(join(at.engine.home, "watch-keep.json"), "{}", { mode: 0o600 }),
    ],
    ["a unit", (_: Rig, unit: string) => writeFileSync(unit, "theirs\n")],
    ["a job", (at: Rig) => (at.manager.holding = true)],
  ])("looks again after the yes: %s that came meanwhile stays", async (_, appear) => {
    const at = await rig({ key: false });
    mkdirSync(at.units, { recursive: true, mode: 0o755 });
    const command = at.keep({
      readSecret: async () => at.key,
      confirm: async () => {
        appear(at, /\n(\/\S+\.service) \(mode/.exec(command.said.out)?.[1] ?? "");
        return true;
      },
    });
    expect(await command.done).toBe(1);
    expect(command.said.err).toMatch(/nothing was changed/);
    // Before the first write, the key's too.
    expect(there(join(at.engine.home, "watch-key"))).toBe(false);
    for (const name of at.unitNames()) {
      expect(readFileSync(join(at.units, name), "utf8")).toBe("theirs\n");
    }
    expect(at.manager.calls.map((c) => c[2])).not.toContain("enable");
  });

  it("leaves a unit that appears after the last look, and takes back its record", async () => {
    const at = await rig({ key: false });
    mkdirSync(at.units, { recursive: true, mode: 0o755 });
    let unit = "";
    const command = at.keep({
      // Asked for after the second look, just before the files are written.
      readSecret: async () => {
        unit = /\n(\/\S+\.service) \(mode/.exec(command.said.out)?.[1] ?? "";
        writeFileSync(unit, "theirs\n");
        return at.key;
      },
    });
    expect(await command.done).toBe(1);
    expect(command.said.err).toMatch(/nothing was changed[\s\S]*disable --now/);
    expect(readFileSync(unit, "utf8")).toBe("theirs\n");
    expect(at.kept()).toBeUndefined();
    expect(there(at.wants())).toBe(false);
    for (const verb of ["daemon-reload", "enable", "restart", "disable"]) {
      expect(at.manager.calls.map((c) => c[2])).not.toContain(verb);
    }
  });

  it("leaves a record that appears after the last look, and writes no unit", async () => {
    const at = await rig({ key: false });
    const record = join(at.engine.home, "watch-keep.json");
    const command = at.keep({
      readSecret: async () => {
        writeFileSync(record, "theirs\n", { mode: 0o600 });
        return at.key;
      },
    });
    expect(await command.done).toBe(1);
    expect(command.said.err).toMatch(/`taskville watch off` first/);
    expect(readFileSync(record, "utf8")).toBe("theirs\n");
    expect(at.unitNames()).toEqual([]);
  });

  // --- D
  it("does not take a `watch on` that came in between for its service", async () => {
    const at = await rig();
    let go = () => {};
    at.manager.holds = new Promise((resolve) => {
      go = resolve;
    });
    const kept = at.keep();
    await vi.waitFor(
      () => expect(at.manager.calls.some((c) => c[2] === "daemon-reload")).toBe(true),
      WAIT,
    );
    const plain = at.watch(["on", "--relay", at.relay.url, "--yes"]);
    await at.on();
    go();
    expect(await kept.done).toBe(1);
    expect(kept.said.out).not.toMatch(/comes back by itself after a restart\. /);
    expect(kept.said.err).toMatch(/nothing is kept/);
    expect(at.kept()).toBeUndefined();
    expect(at.unitNames()).toEqual([]);
    expect(plain.code()).toBeUndefined();
    expect(sharing(at.engine.home)).toBeDefined();
  });

  it("says in the state on this computer alone that it is the service that shares", async () => {
    const at = await rig();
    expect(await at.keep().done).toBe(0);
    expect(sharing(at.engine.home)).toMatchObject({ kept: true });
    await vi.waitFor(() => expect(at.relay.states().length).toBeGreaterThan(0), WAIT);
    expect(at.relay.states().join()).not.toContain("kept");
    await at.manager.service?.stop();
    at.watch(["on", "--relay", at.relay.url, "--yes"]);
    await at.on();
    expect(sharing(at.engine.home)).not.toHaveProperty("kept");
  });

  // --- C
  const listed = "-rw-rw-r--+ 1 me me 0  x";

  it.each([
    ["an access list", listed],
    ["no answer", undefined],
    ["an answer of another shape", "ls: unrecognized option '--time-style=+'"],
    ["another mark", "-rw-rw-r--@ 1 me me 0  x"],
  ])("counts a path its own group may write as open where asking gives %s", async (_, line) => {
    const at = await rig();
    Object.assign(at.system, alone());
    chmodSync(at.script, 0o664);
    at.lists.line = (path) => (path === at.script ? line : "-rw-rw-r-- 1 me me 0  x");
    const command = at.keep({ confirm: undefined }, ["--yes"]);
    expect(await command.done).toBe(1);
    expect(command.said.err).toContain(`setfacl -b ${at.script}`);
    expect(command.said.err).toContain(`chmod g-w ${at.script}`);
    expect(command.said.err.trim().split("\n")).toHaveLength(1);
    at.nothingWritten();
  });

  it.each([
    ["a folder above the checkout", (at: Rig) => dirname(at.script)],
    ["the folder of the unit", (at: Rig) => at.units],
  ])("asks about %s as well", async (_, what) => {
    const at = await rig();
    Object.assign(at.system, alone());
    openToGroup(at);
    const path = what(at);
    at.lists.line = (asked) => (asked === path ? listed : "drwxrwxr-x 2 me me 0  x");
    const command = at.keep({ confirm: undefined }, ["--yes"]);
    expect(await command.done).toBe(1);
    expect(command.said.err).toContain(`setfacl -b ${path}`);
    expect(at.kept()).toBeUndefined();
    expect(at.unitNames()).toEqual([]);
  });

  it("asks only about a path its group may write, and takes a security mark for no list", async () => {
    const at = await rig();
    Object.assign(at.system, alone());
    chmodSync(at.script, 0o664);
    at.lists.line = () => "-rw-rw-r--. 1 me me 0  x";
    const command = at.keep({ confirm: undefined }, ["--yes"]);
    expect(await command.done).toBe(0);
    expect(new Set(at.lists.asked)).toEqual(new Set([at.script]));
  });

  it("makes one file of its own without a yes: the ID secret, which the preview needs", async () => {
    const at = await rig();
    const before = readdirSync(at.engine.home);
    expect(await at.keep({ confirm: async () => false }).done).toBe(1);
    const made = readdirSync(at.engine.home).filter((name) => !before.includes(name));
    expect(made.filter((name) => name.startsWith("watch"))).toEqual(["watch-id-secret"]);
    expect(statSync(join(at.engine.home, "watch-id-secret")).mode & 0o777).toBe(0o600);
    at.nothingWritten();
  });

  it("looks at what is kept again, under the lock, before it touches the key", async () => {
    const at = await rig();
    const near = await testRelay();
    cleanup.push(() => near.close());
    const file = readFileSync(join(at.engine.home, "watch-key"), "utf8");
    const readSecret = vi.fn(async () => rigKey());
    const command = at.watch(["on", "--relay", near.url], {
      readSecret,
      stdoutIsTTY: true,
      // Another one keeps this home while the question stands.
      confirm: async () => {
        writeFileSync(
          join(at.engine.home, "watch-keep.json"),
          JSON.stringify({
            home: at.engine.home,
            relay: at.relay.url,
            file: join(at.units, "x.service"),
            node: at.node,
            script: at.script,
          }),
          { mode: 0o600 },
        );
        return true;
      },
    });
    expect(await command.done).toBe(1);
    expect(command.said.err).toMatch(/`taskville watch off` first/);
    expect(readSecret).not.toHaveBeenCalled();
    expect(readFileSync(join(at.engine.home, "watch-key"), "utf8")).toBe(file);
    expect(near.received).toEqual([]);
    expect(lockHolder(at.engine.home)).toBeUndefined();
  });

  const nameOf = (unit: string) => unit.slice(unit.lastIndexOf("/") + 1);

  it.each(["http://127.0.0.1:4790", "http://[::1]:4790", undefined])(
    "keeps no sharing to a relay on this computer (%s)",
    async (near) => {
      const at = await rig();
      const relay = near === undefined ? [] : ["--relay", near];
      const command = at.watch(["on", "--keep", "--yes", ...relay]);
      expect(await command.done).toBe(1);
      expect(command.said.err).toMatch(/https only[\s\S]*port/);
      at.nothingWritten();
    },
  );

  it("changes nothing where another one is writing", async () => {
    const at = await rig();
    at.manager.startsNothing = true;
    const first = at.keep();
    await vi.waitFor(
      () => expect(at.manager.calls.some((c) => c[2] === "restart")).toBe(true),
      WAIT,
    );
    const before = [at.manager.calls.length, readFileSync(at.unit(), "utf8")];
    const second = at.keep();
    expect(await second.done).toBe(1);
    expect(second.said.err).toMatch(/nothing was changed/);
    expect(at.manager.calls.filter((c) => c[2] === "restart")).toHaveLength(1);
    expect(readFileSync(at.unit(), "utf8")).toBe(before[1]);
    expect(await first.stop()).toBe(130);
    expect(existsSync(join(at.engine.home, "watch-keep.lock"))).toBe(false);
  });

  it("is ended by a watch off that comes while its service starts", async () => {
    const at = await rig();
    at.manager.startsNothing = true;
    const first = at.keep();
    await vi.waitFor(
      () => expect(at.manager.calls.some((c) => c[2] === "restart")).toBe(true),
      WAIT,
    );
    const off = at.watch(["off"]);
    expect(await off.done).toBe(0);
    expect(await first.done).toBe(130);
    expect(at.kept()).toBeUndefined();
    expect(at.unitNames()).toEqual([]);
  });

  it("is not taken away under its hands: watch off waits until it is done", async () => {
    const at = await rig();
    let go = () => {};
    at.manager.holds = new Promise((resolve) => {
      go = resolve;
    });
    const first = at.keep();
    await vi.waitFor(
      () => expect(at.manager.calls.some((c) => c[2] === "daemon-reload")).toBe(true),
      WAIT,
    );
    const off = at.watch(["off"]);
    await quiet(600);
    expect(off.code()).toBeUndefined();
    expect(at.manager.calls.map((c) => c[2])).not.toContain("disable");
    go();
    expect(await off.done).toBe(0);
    expect(await first.done).toBe(130);
    expect(at.kept()).toBeUndefined();
    expect(at.unitNames()).toEqual([]);
    expect(sharing(at.engine.home)).toBeUndefined();
  });

  it("is named by a plain watch on for another relay, which leaves the key as it is", async () => {
    const at = await rig();
    expect(await at.keep().done).toBe(0);
    await at.manager.service?.stop();
    const near = await testRelay();
    cleanup.push(() => near.close());
    const file = readFileSync(join(at.engine.home, "watch-key"), "utf8");
    const readSecret = vi.fn(async () => rigKey());
    const command = at.watch(["on", "--relay", near.url, "--yes"], { readSecret });
    expect(await command.done).toBe(1);
    expect(command.said.err).toMatch(/kept[\s\S]*`taskville watch off` first/);
    expect(readSecret).not.toHaveBeenCalled();
    expect(readFileSync(join(at.engine.home, "watch-key"), "utf8")).toBe(file);
    expect(near.received).toEqual([]);
  });

  it("refuses a home whose path cannot be written into the file", async () => {
    const at = await rig();
    const command = at.watch(
      ["on", "--keep", "--yes", "--relay", at.relay.url],
      {},
      `${at.engine.home}\n[Service]`,
    );
    expect(await command.done).toBe(1);
    expect(command.said.err).toMatch(/cannot be kept/);
    at.nothingWritten();
  });

  it("is not offered where there is no way to keep it", async () => {
    const at = await rig();
    for (const io of [{ services: undefined }, { env: {} }, { platform: "freebsd" }]) {
      const command = at.keep(io as Partial<WatchIo>);
      expect(await command.done).toBe(1);
      expect(command.said.err).toMatch(/cannot be kept|HOME/);
    }
    at.nothingWritten();
  });

  it("leaves a watch on without --keep as it was", async () => {
    const at = await rig({ key: false });
    const near = await testRelay();
    cleanup.push(() => near.close());
    putKey(at.engine.home, at.key);
    const command = at.watch(["on", "--relay", near.url, "--yes"]);
    await at.on();
    expect(command.said.out).not.toMatch(/restart|keep/i);
    expect(at.kept()).toBeUndefined();
    expect(at.manager.calls).toEqual([]);
    expect(await at.status()).not.toMatch(/comes? back/);
    const off = at.watch(["off"]);
    expect(await off.done).toBe(0);
    expect(off.said.out).toBe("Sharing is off.\n");
    expect(at.manager.calls).toEqual([]);
  });
});
