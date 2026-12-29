// `taskville watch on --keep` (M12.10), against a real engine, a little relay and a service manager
// of the test's own: what is written is what was shown, after a yes only; the kept publisher waits
// for an engine; `watch off` takes all of it away. No real service manager is ever asked: the
// commands go to the fake one, and every file lives in a temporary home.

import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { WatchIo } from "../../src/commands/watch.ts";
import { run } from "../../src/main.ts";
import { lockHolder, readRecord, sharing } from "../../src/watch/state.ts";
import { tempDir } from "../helpers.ts";
import {
  machinePass,
  putKey,
  type Reply,
  rigKey,
  spellings,
  testEngine,
  testRelay,
} from "./helpers.ts";

const cleanup: (() => unknown)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

const WAIT = { timeout: 20_000, interval: 50 };
/** Also a link that points at nothing, which `existsSync` takes for gone. */
const there = (path: string) => lstatSync(path, { throwIfNoEntry: false }) !== undefined;
const quiet = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function rig({ key = true } = {}) {
  const engine = await testEngine();
  cleanup.push(() => engine.remove());
  await engine.project("kite-fen", "Kite Fen");
  const relay = await testRelay();
  cleanup.push(() => relay.close());
  const rigsKey = rigKey();
  if (key) putKey(engine.home, rigsKey);
  // The user's own folder, for the service manager's files, and a Node and a checkout that the
  // test can take away.
  const user = tempDir("taskville-keep-");
  cleanup.push(() => user.remove());
  const node = join(user.path, "node", "bin", "node");
  const script = join(user.path, "checkout", "main.ts");
  for (const path of [node, script]) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, "");
  }
  const units = join(user.path, ".config", "systemd", "user");

  function watch(args: string[], io: Partial<WatchIo> = {}, home = engine.home) {
    const said = { out: "", err: "" };
    const abort = new AbortController();
    const done = run(["watch", ...args, "--home", home], {
      stdout: (text) => {
        said.out += text;
      },
      stderr: (text) => {
        said.err += text;
      },
      env: { HOME: user.path },
      cwd: user.path,
      platform: "linux",
      services,
      signal: abort.signal,
      ...io,
    } as WatchIo);
    let code: number | undefined;
    void done.then((c) => {
      code = c;
    });
    const stop = async () => {
      abort.abort();
      return done;
    };
    cleanup.push(stop);
    return { said, done, stop, code: () => code };
  }

  /** The fake service manager: it does with `watch run` what the real one does with the unit. */
  const manager = {
    calls: [] as string[][],
    /** What it says no to. */
    refuses: (_: string[]): boolean => false,
    linger: "no",
    /** The kept publisher it has started. */
    service: undefined as ReturnType<typeof watch> | undefined,
    startsNothing: false,
    /** The unit its `service` was started from. */
    started: "",
  };
  const services = {
    node,
    script,
    uid: 1000,
    run: async (argv: string[]) => {
      manager.calls.push(argv);
      if (manager.refuses(argv)) return { ok: false, out: "Failed to connect to bus\n" };
      if (argv[0] === "loginctl") return { ok: true, out: `${manager.linger}\n` };
      const verb = argv[2];
      const name = argv.at(-1) as string;
      const running =
        name === manager.started &&
        manager.service !== undefined &&
        manager.service.code() === undefined;
      if (verb === "enable") {
        mkdirSync(join(units, "default.target.wants"), { recursive: true });
        symlinkSync(join(units, name), join(units, "default.target.wants", name));
      }
      if (verb === "restart" && !manager.startsNothing) {
        manager.started = name;
        manager.service = watch(["run"]);
      }
      if (verb === "disable" && name === manager.started) await manager.service?.stop();
      if (verb === "is-active") return { ok: running, out: "" };
      return { ok: true, out: "" };
    },
  };

  const keep = (io: Partial<WatchIo> = {}, more: string[] = []) =>
    watch(["on", "--keep", "--relay", relay.url, ...more], {
      confirm: async () => true,
      stdoutIsTTY: true,
      ...io,
    });
  const kept = () => {
    const path = join(engine.home, "watch-keep.json");
    return existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : undefined;
  };
  const unitNames = () =>
    existsSync(units) ? readdirSync(units).filter((n) => n.endsWith(".service")) : [];
  const unit = () => join(units, unitNames()[0] as string);
  const wants = () => join(units, "default.target.wants", unitNames()[0] ?? "none");
  const status = async (json = false, home = engine.home) => {
    const command = watch(json ? ["status", "--json"] : ["status"], {}, home);
    expect(await command.done).toBe(0);
    return command.said.out;
  };
  const nothingWritten = () => {
    expect(kept()).toBeUndefined();
    expect(existsSync(join(user.path, ".config"))).toBe(false);
    expect(lockHolder(engine.home)).toBeUndefined();
    expect(manager.service).toBeUndefined();
    expect(manager.calls.filter((c) => c[2] !== "show-environment" && c[0] !== "loginctl")).toEqual(
      [],
    );
  };
  const on = () => vi.waitFor(() => expect(sharing(engine.home)).toBeDefined(), WAIT);
  return {
    engine,
    relay,
    key: rigsKey,
    user,
    node,
    script,
    units,
    watch,
    keep,
    manager,
    services,
    kept,
    unit,
    unitNames,
    wants,
    status,
    nothingWritten,
    on,
  };
}

describe("watch on --keep", { timeout: 60_000 }, () => {
  it("shows the whole files and the commands, and writes nothing without a yes", async () => {
    const at = await rig();
    let asked = "";
    const command = at.keep({
      confirm: async (question) => {
        await quiet(300);
        asked = question;
        at.nothingWritten();
        return false;
      },
    });
    expect(await command.done).toBe(1);
    expect(asked).toMatch(/after a restart/);
    expect(asked).toContain(at.relay.url);
    expect(command.said.out).toContain("[Service]\nExecStart=");
    expect(command.said.out).toContain("systemctl --user daemon-reload\n");
    at.nothingWritten();
    expect(at.relay.received).toEqual([]);
  });

  it("writes nothing without a terminal, or where it is stopped at the question", async () => {
    const at = await rig();
    const refused = at.keep({ confirm: undefined });
    expect(await refused.done).toBe(1);
    expect(refused.said.err).toMatch(/--yes/);
    at.nothingWritten();
    const stopped = at.keep({
      confirm: () => Promise.reject(new DOMException("synthetic", "AbortError")),
    });
    expect(await stopped.done).toBe(130);
    at.nothingWritten();
  });

  it("writes exactly what it showed, runs exactly the commands it showed, and shares", async () => {
    const at = await rig();
    const command = at.keep({ confirm: undefined }, ["--yes"]);
    expect(await command.done).toBe(0);
    const unit = readFileSync(at.unit(), "utf8");
    const record = readFileSync(join(at.engine.home, "watch-keep.json"), "utf8");
    expect(command.said.out).toContain(`${at.unit()} (mode 0600):\n${unit}`);
    expect(command.said.out).toContain(`watch-keep.json (mode 0600):\n${record}`);
    expect(statSync(at.unit()).mode & 0o777).toBe(0o600);
    expect(statSync(join(at.engine.home, "watch-keep.json")).mode & 0o777).toBe(0o600);
    const name = at.unitNames()[0] as string;
    expect(name).toMatch(/^taskville-watch-[a-z0-9-]+\.service$/);
    expect(
      at.manager.calls.filter((c) => c[0] === "systemctl" && c[2] !== "show-environment"),
    ).toEqual([
      ["systemctl", "--user", "daemon-reload"],
      ["systemctl", "--user", "enable", name],
      ["systemctl", "--user", "restart", name],
    ]);
    for (const c of ["daemon-reload", `enable ${name}`, `restart ${name}`]) {
      expect(command.said.out).toContain(`  systemctl --user ${c}\n`);
    }
    expect(unit).toContain(
      `ExecStart="${at.node}" "--max-semi-space-size=8" "${at.script}" "watch" "run" "--home" "${at.engine.home}"`,
    );
    expect(sharing(at.engine.home)).toBeDefined();
    await vi.waitFor(() => expect(at.relay.states().length).toBeGreaterThan(0), WAIT);
    expect(command.said.out).toMatch(/comes back by itself/);
  });

  it("puts no key and no pass into a file, a command or what it says", async () => {
    const at = await rig({ key: false });
    const key = at.key;
    const command = at.keep({ readSecret: async () => key });
    expect(await command.done).toBe(0);
    const all = [
      readFileSync(at.unit(), "utf8"),
      readFileSync(join(at.engine.home, "watch-keep.json"), "utf8"),
      JSON.stringify(at.manager.calls),
      command.said.out,
      command.said.err,
      at.manager.service?.said.out,
      at.manager.service?.said.err,
    ].join("\n");
    for (const spelling of spellings(key)) expect(all).not.toContain(spelling);
    // And none of the pass, where the stored line has one.
    const pass = machinePass();
    expect(all).not.toContain(pass.secret);
  });

  it("says when lingering is off what turning it on would do, and leaves that to the owner", async () => {
    const at = await rig();
    const off = at.keep({ confirm: async () => false });
    await off.done;
    expect(off.said.out).toMatch(/loginctl enable-linger/);
    expect(off.said.out).toMatch(/does not run it/);
    at.manager.linger = "yes";
    const on = at.keep({ confirm: async () => false });
    await on.done;
    expect(on.said.out).not.toMatch(/enable-linger/);
    expect(at.manager.calls.flat()).not.toContain("enable-linger");
  });

  it("writes nothing where no service manager answers", async () => {
    const at = await rig();
    at.manager.refuses = (argv) => argv[0] === "systemctl";
    const confirm = vi.fn(async () => true);
    const command = at.keep({ confirm });
    expect(await command.done).toBe(1);
    expect(command.said.err).toMatch(/nothing was written/);
    expect(confirm).not.toHaveBeenCalled();
    at.nothingWritten();
  });

  it.each([
    [
      "refuses a command",
      (at: Awaited<ReturnType<typeof rig>>) => {
        at.manager.refuses = (argv) => argv[2] === "enable";
      },
    ],
    [
      "starts nothing that shares",
      (at: Awaited<ReturnType<typeof rig>>) => {
        at.manager.startsNothing = true;
      },
    ],
  ])("takes it all away again where the service manager %s", async (_, broken) => {
    const at = await rig();
    broken(at);
    const command = at.keep();
    expect(await command.done).toBe(1);
    expect(command.said.err).toMatch(/nothing is kept/);
    expect(at.kept()).toBeUndefined();
    expect(at.unitNames()).toEqual([]);
    const links = join(at.units, "default.target.wants");
    expect(existsSync(links) ? readdirSync(links) : []).toEqual([]);
    expect(sharing(at.engine.home)).toBeUndefined();
  });

  it("takes it all away again where it is stopped while the service starts", async () => {
    const at = await rig();
    at.manager.startsNothing = true;
    const command = at.keep();
    await vi.waitFor(
      () => expect(at.manager.calls.some((c) => c[2] === "restart")).toBe(true),
      WAIT,
    );
    expect(await command.stop()).toBe(130);
    expect(command.said.err).toBe("Nothing is shared.\n");
    expect(at.kept()).toBeUndefined();
    expect(at.unitNames()).toEqual([]);
  });

  it("does not write beside what an earlier one wrote elsewhere", async () => {
    const at = await rig();
    expect(await at.keep().done).toBe(0);
    await at.manager.service?.stop();
    const before = at.unit();
    const moved = at.keep({
      env: { HOME: at.user.path, XDG_CONFIG_HOME: join(at.user.path, "x") },
    });
    expect(await moved.done).toBe(1);
    expect(moved.said.err).toContain(before);
    expect(moved.said.err).toMatch(/watch off/);
    expect(existsSync(join(at.user.path, "x"))).toBe(false);
    expect(existsSync(before)).toBe(true);
  });

  it("refuses a home that another account may write to, and writes nothing", async () => {
    const at = await rig();
    chmodSync(at.engine.home, 0o770);
    cleanup.push(() => chmodSync(at.engine.home, 0o700));
    const command = at.keep();
    expect(await command.done).toBe(1);
    expect(command.said.err).toMatch(/writable by group or other/);
    at.nothingWritten();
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
    const at = await rig();
    const command = at.watch(["on", "--relay", at.relay.url, "--yes"]);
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

describe("watch run, which the service starts", { timeout: 60_000 }, () => {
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
    expect(again.said.err).toContain(`watch on --keep --relay ${at.relay.url}`);
  });
});

describe("watch off, where sharing is kept", { timeout: 60_000 }, () => {
  async function keeping() {
    const at = await rig();
    expect(await at.keep().done).toBe(0);
    await vi.waitFor(() => expect(at.relay.states().length).toBeGreaterThan(0), WAIT);
    return at;
  }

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

  it("removes the record also where the system's folder cannot be told", async () => {
    const at = await keeping();
    const unit = at.unit();
    const off = at.watch(["off"], { env: {} });
    expect(await off.done).toBe(1);
    expect(off.said.out).toContain(`  rm ${unit}\n`);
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

  it("leaves another home's service alone where the record was copied", async () => {
    const at = await keeping();
    const copy = join(at.user.path, "copy");
    mkdirSync(copy, { mode: 0o700 });
    const record = readFileSync(join(at.engine.home, "watch-keep.json"));
    writeFileSync(join(copy, "watch-keep.json"), record, { mode: 0o600 });
    const off = at.watch(["off"], {}, copy);
    expect(await off.done).toBe(0);
    expect(off.said.out).not.toContain("removed");
    expect(existsSync(join(copy, "watch-keep.json"))).toBe(false);
    expect(existsSync(at.unit())).toBe(true);
    expect(at.kept()).toBeDefined();
    expect(sharing(at.engine.home)).toBeDefined();
  });

  it("takes away a file left without its record", async () => {
    const at = await keeping();
    await at.manager.service?.stop();
    rmSync(join(at.engine.home, "watch-keep.json"));
    expect(await at.status()).toMatch(/taskville watch off` removes it/);
    const off = at.watch(["off"]);
    expect(await off.done).toBe(0);
    expect(at.unitNames()).toEqual([]);
  });
});

describe("watch status, where sharing is kept", { timeout: 60_000 }, () => {
  it("says that it comes back by itself, and where that is written", async () => {
    const at = await rig();
    expect(await at.keep().done).toBe(0);
    const text = await at.status();
    expect(text).toMatch(/comes back by itself/);
    expect(text).toContain(at.unit());
    expect(JSON.parse(await at.status(true)).kept).toEqual({
      file: at.unit(),
      comesBack: true,
      problems: [],
    });
  });

  it.each([
    [
      "the Node is gone",
      (at: Awaited<ReturnType<typeof rig>>) => rmSync(at.node),
      /Node.*not there/,
    ],
    [
      "the checkout is gone",
      (at: Awaited<ReturnType<typeof rig>>) => rmSync(at.script),
      /Taskville.*not there/,
    ],
    ["the file is gone", (at: Awaited<ReturnType<typeof rig>>) => rmSync(at.unit()), /is gone/],
    [
      "the file was changed",
      (at: Awaited<ReturnType<typeof rig>>) => writeFileSync(at.unit(), "[Service]\n"),
      /is not what/,
    ],
    [
      "it is no longer enabled",
      (at: Awaited<ReturnType<typeof rig>>) => rmSync(at.wants()),
      /not enabled/,
    ],
    [
      "the key is gone",
      (at: Awaited<ReturnType<typeof rig>>) => rmSync(join(at.engine.home, "watch-key")),
      /rig key/i,
    ],
  ])("says why it will not come back when %s", async (_, broken, why) => {
    const at = await rig();
    expect(await at.keep().done).toBe(0);
    await at.manager.service?.stop();
    broken(at);
    const text = await at.status();
    expect(text).toMatch(/will not come back by itself/);
    expect(text).toMatch(why);
    expect(JSON.parse(await at.status(true)).kept).toMatchObject({ comesBack: false });
  });

  it("says so where the service starts another Node or Taskville than this one", async () => {
    const at = await rig();
    expect(await at.keep().done).toBe(0);
    expect(await at.status()).not.toMatch(/not the ones/);
    // An update beside the old one, which is still there.
    const updated = { ...at.services, node: join(at.user.path, "newer", "node") };
    const command = at.watch(["status"], { services: updated });
    expect(await command.done).toBe(0);
    expect(command.said.out).toMatch(/comes back by itself/);
    expect(command.said.out).toContain(`the Node at ${at.node}`);
    expect(command.said.out).toMatch(/not the ones this command runs on/);
  });

  it("says how to see why where it is kept and not running", async () => {
    const at = await rig();
    expect(await at.keep().done).toBe(0);
    await at.manager.service?.stop();
    const text = await at.status();
    expect(text).toMatch(/Sharing is off/);
    expect(text).toContain(`journalctl --user -u ${at.unitNames()[0]}`);
    expect(readRecord(at.engine.home)).toBeUndefined();
  });
});
