// `taskville watch on --keep` (M12.10), against a real engine, a little relay and a service manager
// of the test's own: what is written is what was shown, after a yes only; the kept publisher waits
// for an engine; `watch off` takes all of it away. No real service manager is ever asked: the
// commands go to the fake one, and every file lives in a temporary home.

import { subscribe, unsubscribe } from "node:diagnostics_channel";
import {
  appendFileSync,
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import type { IncomingMessage } from "node:http";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EngineClient } from "../../src/client.ts";
import { listPath, type ParentView } from "../../src/commands/install-files.ts";
import { acquireLock } from "../../src/commands/serve.ts";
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
import { tlsRelay } from "./tls-helpers.ts";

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

const cleanup: (() => unknown)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

const WAIT = { timeout: 20_000, interval: 50 };
/** Also a link that points at nothing, which `existsSync` takes for gone. */
const there = (path: string) => lstatSync(path, { throwIfNoEntry: false }) !== undefined;
const quiet = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

type Rig = Awaited<ReturnType<typeof rig>>;

async function rig({ key = true } = {}) {
  const engine = await testEngine();
  cleanup.push(() => engine.remove());
  await engine.project("kite-fen", "Kite Fen");
  // Over TLS, as `--keep` asks: by a name that resolves nowhere, told to the client only.
  const relay = await tlsRelay();
  cleanup.push(() => relay.close());
  const rigsKey = rigKey();
  if (key) putKey(engine.home, rigsKey, relay.url);
  // The user's own folder, for the service manager's files, and a Node and a checkout that the
  // test can take away.
  const made = tempDir("taskville-keep-");
  cleanup.push(() => made.remove());
  // What is refused is named by its real path, and on a Mac the temporary folder lies behind a link.
  const user = { path: realpathSync.native(made.path) };
  const node = join(user.path, "node", "bin", "node");
  const script = join(user.path, "checkout", "main.ts");
  // Modes said outright: under a umask of 002 they would be open to the group, and refused.
  for (const [path, mode] of [
    [node, 0o755],
    [script, 0o644],
  ] as const) {
    mkdirSync(dirname(path), { recursive: true, mode: 0o755 });
    writeFileSync(path, "", { mode });
  }
  const units = join(user.path, ".config", "systemd", "user");
  // The temporary folder lies under one that every account may write to. What is above the test's
  // own folder is taken as closed; from there down the real files are read.
  const system: { group?: string; passwd?: string; nsswitch?: string } = {};
  /** What `ls -ld` would print for a path that has an access list; asked paths are noted. */
  const lists: { line: (path: string) => string | undefined; asked: string[] } = {
    line: () => "-rw-rw-r-- 1 me me 0  x",
    asked: [],
  };
  const view: ParentView = {
    list: (path) => {
      lists.asked.push(path);
      return lists.line(path);
    },
    read: (path) =>
      ({
        "/etc/group": system.group,
        "/etc/passwd": system.passwd,
        "/etc/nsswitch.conf": system.nsswitch,
      })[path],
    lstat: (path) => {
      const stat = lstatSync(path, { throwIfNoEntry: false });
      if (stat === undefined || path.startsWith(user.path)) return stat;
      return {
        uid: process.getuid?.() ?? 0,
        mode: 0o755,
        isDirectory: () => stat.isDirectory(),
        isSymbolicLink: () => stat.isSymbolicLink(),
      };
    },
    readlink: (path) => readlinkSync(path),
  };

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
      relayTrust: relay.trust,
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
    /** A job it holds that no test started. */
    holding: false,
    /** Holds the next command of `held` back until it resolves. */
    held: "daemon-reload",
    holds: undefined as Promise<void> | undefined,
    /** The unit its `service` was started from. */
    started: "",
    /** The home that unit names, where it is not the engine's own path. */
    home: undefined as string | undefined,
  };
  const services = {
    node,
    script,
    view,
    uid: 1000,
    run: async (argv: string[]) => {
      manager.calls.push(argv);
      if (argv[2] === manager.held && manager.holds !== undefined) {
        const held = manager.holds;
        manager.holds = undefined;
        await held;
      }
      if (manager.refuses(argv)) return { ok: false, out: "Failed to connect to bus\n" };
      if (argv[0] === "loginctl") return { ok: true, out: `${manager.linger}\n` };
      const verb = argv[2];
      const name = argv.at(-1) as string;
      const running =
        name === manager.started &&
        manager.service !== undefined &&
        manager.service.code() === undefined;
      const link = join(units, "default.target.wants", name);
      // As `systemctl`, which is content where it is enabled already.
      if (verb === "enable" && !there(link)) {
        mkdirSync(dirname(link), { recursive: true });
        symlinkSync(join(units, name), link);
      }
      if (verb === "restart" && !manager.startsNothing) {
        manager.started = name;
        manager.service = watch(["run"], {}, manager.home);
      }
      // As `systemctl`, which takes the link by its name, wherever it points.
      if (verb === "disable" && there(link) && lstatSync(link).isSymbolicLink()) rmSync(link);
      if ((verb === "disable" || verb === "stop") && name === manager.started) {
        await manager.service?.stop();
      }
      if (verb === "is-active") return { ok: running || manager.holding, out: "" };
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
    expect(
      manager.calls.filter(
        (c) => c[2] !== "show-environment" && c[2] !== "is-active" && c[0] !== "loginctl",
      ),
    ).toEqual([]);
  };
  const on = () => vi.waitFor(() => expect(sharing(engine.home)).toBeDefined(), WAIT);
  return {
    engine,
    relay,
    system,
    lists,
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

// Every other test of access lists answers for `ls` itself, so this one asks the real one.
it.skipIf(process.platform !== "linux")("gets from `ls` a mode it can read", () => {
  const dir = tempDir("taskville-keep-");
  cleanup.push(() => dir.remove());
  const file = join(dir.path, "file");
  writeFileSync(file, "");
  chmodSync(file, 0o664);
  expect(listPath(file)).toMatch(/^-rw-rw-r--[ .]/);
});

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
      at.manager.calls.filter(
        (c) => c[0] === "systemctl" && c[2] !== "show-environment" && c[2] !== "is-active",
      ),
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
    // Over TLS, the bytes that were shown, under the key.
    expect(command.said.out.split("\n")).toContain(at.relay.states()[0]);
    expect(at.relay.received[0]?.headers.authorization).toBe(`Bearer ${at.key}`);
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

  it("leaves a unit that was changed while it tried, and says how to remove it", async () => {
    const at = await rig();
    at.manager.startsNothing = true;
    const command = at.keep();
    await vi.waitFor(
      () => expect(at.manager.calls.some((c) => c[2] === "restart")).toBe(true),
      WAIT,
    );
    const unit = at.unit();
    writeFileSync(unit, "mine\n");
    expect(await command.stop()).toBe(130);
    expect(command.said.err).toContain(`  rm ${unit}\n`);
    expect(readFileSync(unit, "utf8")).toBe("mine\n");
    expect(at.manager.calls.map((c) => c[2])).not.toContain("disable");
    expect(at.kept()).toBeUndefined();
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
    expect(moved.said.err).toContain(join(at.engine.home, "watch-keep.json"));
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

  it.each([
    ["the folder of Node", (at: Rig) => dirname(at.node), 0o775],
    ["Node itself", (at: Rig) => at.node, 0o775],
    ["the folder of Taskville", (at: Rig) => dirname(at.script), 0o757],
    ["Taskville itself", (at: Rig) => at.script, 0o664],
  ])("refuses where another account could replace %s", async (_, what, mode) => {
    const at = await rig();
    const path = what(at);
    chmodSync(path, mode);
    const confirm = vi.fn(async () => true);
    const command = at.keep({ confirm });
    expect(await command.done).toBe(1);
    expect(command.said.err).toContain(`chmod go-w ${path}`);
    expect(command.said.err.trim().split("\n")).toHaveLength(1);
    expect(confirm).not.toHaveBeenCalled();
    at.nothingWritten();
  });

  const GID = process.getgid?.() ?? 0;
  const UID = process.getuid?.() ?? 0;
  const account = (name: string, uid: number, gid: number) =>
    `${name}:x:${uid}:${gid}::/home/${name}:/bin/sh\n`;
  const group = (gid: number, members = "") => `g${gid}:x:${gid}:${members}\n`;
  /** As Ubuntu makes an account: a group of its own, with nobody else in it. */
  const alone = () => ({
    group: group(0) + group(GID),
    passwd: account("root", 0, 0) + account("me", UID, GID) + account("you", UID + 1, GID + 1),
  });
  /** A checkout made under a umask of 002, and the user's folders for the service manager. */
  function openToGroup(at: Rig): void {
    mkdirSync(join(at.units, "default.target.wants"), { recursive: true });
    for (const path of [dirname(at.node), at.node, dirname(at.script)]) chmodSync(path, 0o775);
    chmodSync(at.script, 0o664);
    for (const path of [at.units, join(at.units, "default.target.wants"), at.user.path]) {
      chmodSync(path, 0o775);
    }
  }

  it.each([
    ["nobody", ""],
    ["only this account", "me"],
  ])("takes a checkout its own group may write, where the group lists %s", async (_, members) => {
    const at = await rig();
    Object.assign(at.system, alone(), { group: group(0) + group(GID, members) });
    openToGroup(at);
    const command = at.keep({ confirm: undefined }, ["--yes"]);
    expect(await command.done).toBe(0);
    expect(command.said.err).toBe("");
    expect(await at.status()).toMatch(/comes back by itself/);
  });

  it.each([
    ["lists another account", { group: group(GID, "me,you") }],
    ["has another account with it as its own", { passwd: alone().passwd + account("he", 4, GID) }],
    ["is listed twice, once with another account", { group: group(GID) + group(GID, "you") }],
    ["is not in /etc/group", { group: group(0) }],
    ["cannot be looked up: no /etc/group", { group: undefined }],
    ["cannot be looked up: no /etc/passwd", { passwd: undefined }],
    ["belongs to an account that is not in /etc/passwd", { passwd: account("root", 0, 0) }],
  ])("counts a group as shared that %s", async (_, change) => {
    const at = await rig();
    Object.assign(at.system, alone(), change);
    chmodSync(at.script, 0o664);
    const command = at.keep({ confirm: undefined }, ["--yes"]);
    expect(await command.done).toBe(1);
    expect(command.said.err).toContain(`chmod go-w ${at.script}`);
    at.nothingWritten();
  });

  it.each([
    "passwd: files sss",
    "group: files systemd\ngroup:files ldap",
    "  initgroups: winbind",
    "passwd: compat",
    "passwd: files\ngroup: files [NOTFOUND=return] sss # and more",
    "group\tfiles nis",
  ])("counts a group as shared where accounts also come from elsewhere: %j", async (nsswitch) => {
    const at = await rig();
    Object.assign(at.system, alone(), { nsswitch });
    chmodSync(at.script, 0o664);
    const command = at.keep({ confirm: undefined }, ["--yes"]);
    expect(await command.done).toBe(1);
    expect(command.said.err).toContain(`chmod go-w ${at.script}`);
    at.nothingWritten();
  });

  it("takes the group for its own where only local sources are named", async () => {
    const at = await rig();
    Object.assign(at.system, alone(), {
      nsswitch: [
        "# passwd: ldap",
        "passwd:         files systemd  # sss",
        "group:          files [SUCCESS=merge] systemd",
        "initgroups:     files [ !UNAVAIL = return ]",
        "shadow:         ldap",
        "hosts:          files mdns4_minimal [NOTFOUND=return] dns",
        "",
      ].join("\n"),
    });
    chmodSync(at.script, 0o664);
    expect(await at.keep({ confirm: undefined }, ["--yes"]).done).toBe(0);
  });

  it("takes nothing that every account may write, whatever the group", async () => {
    const at = await rig();
    Object.assign(at.system, alone());
    chmodSync(at.script, 0o646);
    const command = at.keep({ confirm: undefined }, ["--yes"]);
    expect(await command.done).toBe(1);
    expect(command.said.err).toContain(`chmod go-w ${at.script}`);
    at.nothingWritten();
  });

  it.each([
    ["the folder of the unit", (at: Rig) => at.units, /run chmod go-w /],
    [
      "the folder that enables it",
      (at: Rig) => join(at.units, "default.target.wants"),
      /chmod go-w /,
    ],
    ["a folder above them", (at: Rig) => join(at.user.path, ".config"), /run chmod go-w /],
  ])("writes nothing where another account could write %s", async (_, what, said) => {
    const at = await rig();
    mkdirSync(join(at.units, "default.target.wants"), { recursive: true, mode: 0o755 });
    const path = what(at);
    chmodSync(path, 0o757);
    const confirm = vi.fn(async () => true);
    const command = at.keep({ confirm });
    expect(await command.done).toBe(1);
    expect(command.said.err).toMatch(said);
    expect(command.said.err).toContain(path);
    expect(confirm).not.toHaveBeenCalled();
    expect(at.kept()).toBeUndefined();
    expect(at.unitNames()).toEqual([]);
  });

  it("follows a link to the folder of the unit", async () => {
    const at = await rig();
    const open = join(at.user.path, "shared");
    mkdirSync(open);
    chmodSync(open, 0o757);
    mkdirSync(dirname(at.units), { recursive: true, mode: 0o755 });
    symlinkSync(open, at.units);
    const command = at.keep({ confirm: undefined }, ["--yes"]);
    expect(await command.done).toBe(1);
    expect(command.said.err).toContain(`chmod go-w ${open}`);
    expect(readdirSync(open)).toEqual([]);
  });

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

  it("says in one sentence that it is not ready on Windows", async () => {
    const at = await rig();
    const command = at.keep({ platform: "win32" } as Partial<WatchIo>);
    expect(await command.done).toBe(1);
    expect(command.said.err.trim()).toBe(
      "taskville: `--keep` is not ready on Windows yet, so nothing was written.",
    );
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
      "another account could replace the checkout",
      (at: Awaited<ReturnType<typeof rig>>) => chmodSync(dirname(at.script), 0o775),
      /chmod go-w/,
    ],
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
      "what enables it leads elsewhere",
      (at: Awaited<ReturnType<typeof rig>>) => {
        const link = at.wants();
        rmSync(link);
        symlinkSync(at.script, link);
      },
      /not enabled/,
    ],
    [
      "what enables it leads nowhere",
      (at: Awaited<ReturnType<typeof rig>>) => {
        const link = at.wants();
        rmSync(link);
        symlinkSync(join(at.user.path, "gone"), link);
      },
      /not enabled/,
    ],
    [
      "another account may write to the home",
      (at: Awaited<ReturnType<typeof rig>>) => {
        chmodSync(at.engine.home, 0o770);
        cleanup.push(() => chmodSync(at.engine.home, 0o700));
      },
      /writable by group or other/,
    ],
    [
      "another account could write the folder of the unit",
      (at: Awaited<ReturnType<typeof rig>>) => chmodSync(at.units, 0o757),
      /chmod go-w/,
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

  it("says whether it comes back also where HOME is not set", async () => {
    const at = await rig();
    expect(await at.keep().done).toBe(0);
    const command = at.watch(["status", "--json"], { env: {} });
    expect(await command.done).toBe(0);
    expect(JSON.parse(command.said.out).kept).toEqual({
      file: at.unit(),
      comesBack: true,
      problems: [],
    });
  });

  it("names the recorded file and says that it cannot tell, where it cannot", async () => {
    const at = await rig();
    expect(await at.keep().done).toBe(0);
    const file = join(at.user.path, "other.service");
    writeFileSync(join(at.engine.home, "watch-keep.json"), JSON.stringify({ ...at.kept(), file }));
    const text = at.watch(["status"], { env: {} });
    expect(await text.done).toBe(0);
    expect(text.said.out).toContain(file);
    expect(text.said.out).toMatch(/cannot tell whether it comes back/);
    const json = at.watch(["status", "--json"], { env: {} });
    expect(await json.done).toBe(0);
    const { kept } = JSON.parse(json.said.out);
    const why = expect.stringMatching(/not a file that `--keep` writes/);
    expect(kept).toMatchObject({ file, problems: [why] });
    expect(kept).not.toHaveProperty("comesBack");
  });

  it("says that the service stopped also while a `watch on` shares in a terminal", async () => {
    const at = await rig();
    expect(await at.keep().done).toBe(0);
    expect(await at.status()).not.toMatch(/not running/);
    await at.manager.service?.stop();
    at.watch(["on", "--relay", at.relay.url, "--yes"]);
    await at.on();
    expect(await at.status()).toMatch(/Sharing is on[\s\S]*It is not running now/);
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

/** A path to the engine's home through a link, and a way to point that link at another folder. */
function throughLink(at: Rig) {
  const dir = tempDir("taskville-way-");
  cleanup.push(() => dir.remove());
  const link = join(dir.path, "link");
  const other = join(dir.path, "other");
  const elsewhere = join(other, "home");
  mkdirSync(elsewhere, { recursive: true, mode: 0o700 });
  symlinkSync(dirname(at.engine.home), link);
  const repoint = () => {
    rmSync(link);
    symlinkSync(other, link);
  };
  return { home: join(link, "home"), elsewhere, repoint };
}

describe("where the home's path comes to lead elsewhere", { timeout: 60_000 }, () => {
  it("takes no keep lock and reads no record after the question", async () => {
    const at = await rig();
    const way = throughLink(at);
    let release: (() => void) | undefined;
    const command = at.watch(
      ["on", "--keep", "--relay", at.relay.url],
      {
        stdoutIsTTY: true,
        confirm: async () => {
          // Either would be refused in its own words, were it looked at.
          release = await acquireLock(at.engine.home, { file: "watch-keep.lock" });
          writeFileSync(join(at.engine.home, "watch-keep.json"), "{}", { mode: 0o600 });
          way.repoint();
          return true;
        },
      },
      way.home,
    );

    expect(await command.done).toBe(130);
    release?.();
    expect(command.said.err).toContain("no longer leads to");
    expect(command.said.err).toContain("Nothing is shared.");
    expect(at.unitNames()).toEqual([]);
    expect(readdirSync(way.elsewhere)).toEqual([]);
  });

  it("takes back what --keep wrote where the path moves before the service shares", async () => {
    const at = await rig();
    const way = throughLink(at);
    at.manager.home = way.home;
    let release = () => {};
    at.manager.holds = new Promise<void>((resolve) => {
      release = resolve;
    });
    const command = at.watch(
      ["on", "--keep", "--relay", at.relay.url],
      { confirm: async () => true, stdoutIsTTY: true },
      way.home,
    );
    await vi.waitFor(() => expect(at.unitNames()).toHaveLength(1), WAIT);
    // The record and the unit name the home as it was given, which `watch off` follows.
    expect(at.kept().home).toBe(way.home);
    expect(readFileSync(at.unit(), "utf8")).toContain(way.home);
    way.repoint();
    release();

    expect(await command.done).toBe(130);
    expect(command.said.err).toContain("no longer leads to");
    expect(at.kept()).toBeUndefined();
    expect(at.unitNames()).toEqual([]);
    expect(readdirSync(way.elsewhere)).toEqual([]);
  });

  it("ends the service, which holds its folder as `watch on` does", async () => {
    const at = await rig();
    const way = throughLink(at);
    at.manager.home = way.home;
    const command = at.watch(
      ["on", "--keep", "--relay", at.relay.url],
      { confirm: async () => true, stdoutIsTTY: true },
      way.home,
    );
    expect(await command.done, command.said.err).toBe(0);

    way.repoint();

    expect(await at.manager.service?.done).toBe(0);
    expect(at.manager.service?.said.err).toContain("no longer leads to");
    expect(at.manager.service?.said.out).toContain("Sharing is off.");
    expect(lockHolder(at.engine.home)).toBeUndefined();
    // The yes stays: only `watch off` takes it back.
    expect(at.kept().home).toBe(way.home);
    expect(readdirSync(way.elsewhere)).toEqual([]);
  });
});

describe("watch off and status on Windows, with a record that came from elsewhere", () => {
  /** Stands in for PowerShell: local drives, and a home only this account may open. */
  const windows: WatchIo["checkWindows"] = (_script, env) => {
    if (env.TASKVILLE_DRIVE !== undefined) return "Fixed";
    const me = "S-1-5-21-1-2-3-1001";
    const list = `A;2032127;3;${me}`;
    const above = (env.TASKVILLE_CHECK_ABOVE ?? "").split("\n").filter(Boolean);
    const lines = above.map((path) => `above\tplain\t${me}\t${list}\t${path}`);
    lines.push(`item\tfolder\t${me}\t${list}\t`);
    return [`me\t${me}`, "volume\tFixed\tNTFS", ...lines, `end\t${lines.length}`, ""].join("\n");
  };

  it("says nothing of a service, asks no service manager and leaves no record", async () => {
    const at = await rig();
    expect(await at.keep().done).toBe(0);
    await at.manager.service?.stop();
    at.manager.calls.length = 0;
    const io = { platform: "win32", checkWindows: windows } as Partial<WatchIo>;

    const status = at.watch(["status"], io);
    expect(await status.done, status.said.err).toBe(0);
    expect(status.said.out).not.toMatch(/comes? back|is kept|watch off/);

    // Nor is a lock left beside it waited for.
    cleanup.push(await acquireLock(at.engine.home, { file: "watch-keep.lock" }));
    const off = at.watch(["off"], io);
    expect(await off.done, off.said.err).toBe(0);
    expect(off.said.out).toBe("Sharing is already off.\n");
    expect(at.manager.calls).toEqual([]);
    expect(at.kept()).toBeUndefined();
  });
});

/** Puts `around` about the command's own question to the engine, whether the service shares. */
function aroundItsQuestion(around: (ask: () => Promise<Response>) => Promise<Response>) {
  type Fetch = (url: string, init: RequestInit) => Promise<Response>;
  const client = EngineClient.prototype as unknown as { fetch: Fetch };
  const real = client.fetch;
  const limit = Error.stackTraceLimit;
  Error.stackTraceLimit = 50;
  const spy = vi.spyOn(client, "fetch").mockImplementation(function (this: unknown, url, init) {
    const ask = () => real.call(this, url, init);
    // The service asks the same: only the command's own question counts.
    return new Error().stack?.includes("sharingKept") === true ? around(ask) : ask();
  });
  cleanup.push(() => {
    spy.mockRestore();
    Error.stackTraceLimit = limit;
  });
}

/** Stops the engine right after its answer to the command that the service shares. */
const stopsOnceItSaysShared = (at: Rig) =>
  aroundItsQuestion(async (ask) => {
    const response = await ask();
    const text = await response.text();
    if ((JSON.parse(text) as { sharing?: unknown }).sharing !== undefined) await at.engine.stop();
    return new Response(text, { status: response.status });
  });

/** Leaves the engine as it is, and cuts off whoever asks for its page. */
function pageDoesNotAnswer(at: Rig) {
  const started = "http.server.request.start";
  const cut = (message: unknown) => {
    const { request } = message as { request: IncomingMessage };
    const ours = request.headers.host === new URL(at.engine.url()).host;
    if (ours && request.url === "/") request.socket.destroy();
  };
  subscribe(started, cut);
  cleanup.push(() => void unsubscribe(started, cut));
}

describe("what --keep and off leave, and what they say of it", { timeout: 60_000 }, () => {
  it.each([
    ["has stopped", stopsOnceItSaysShared],
    ["does not answer", pageDoesNotAnswer],
  ])("says that it is kept where the engine %s after it shared", async (_, silence) => {
    const at = await rig();
    silence(at);

    const command = at.keep();

    expect(await command.done, command.said.err).toBe(0);
    expect(command.said.out).toContain("comes back by itself after a restart");
    expect(command.said.out).toContain("The engine does not answer just now");
    expect(command.said.out).not.toContain('"Shared"');
    expect(at.kept()).toBeDefined();
    expect(at.unitNames()).toHaveLength(1);
  });

  it("removes only a link where the link was, and names anything else", async () => {
    const at = await rig();
    expect(await at.keep().done).toBe(0);
    const link = at.wants();
    rmSync(link);
    writeFileSync(link, "mine\n");

    const off = at.watch(["off"]);

    expect(await off.done).toBe(1);
    expect(readFileSync(link, "utf8")).toBe("mine\n");
    expect(off.said.out).toMatch(/To finish by hand:\n {2}rm .*default\.target\.wants/);
  });

  it("says what stands where `off` cannot wait any longer for a --keep", async () => {
    const at = await rig();
    expect(await at.keep().done).toBe(0);
    cleanup.push(await acquireLock(at.engine.home, { file: "watch-keep.lock" }));
    // The wait is counted by the clock, which is moved past it.
    vi.useFakeTimers({ toFake: ["Date"] });
    cleanup.push(() => vi.useRealTimers());

    const off = at.watch(["off"]);
    await vi.waitFor(() => expect(at.kept()).toBeUndefined(), WAIT);
    vi.setSystemTime(Date.now() + 60_000);

    expect(await off.done).toBe(1);
    expect(off.said.err).toContain("Sharing has stopped and does not come back");
    expect(off.said.err).toContain("may still be installed: run `taskville watch off` again");
    expect(off.said.err).not.toContain("nothing was changed");
    expect(at.unitNames()).toHaveLength(1);
  });
});

describe("what is looked at again after the last prompt", { timeout: 60_000 }, () => {
  const openScript = (at: Rig) => chmodSync(at.script, 0o666);
  const changes: [string, (at: Rig) => void, RegExp][] = [
    ["Taskville", openScript, /the service runs it unattended: .*main\.ts is writable/],
    [
      "Node",
      (at) => chmodSync(at.node, 0o777),
      /the service runs it unattended: .*node is writable/,
    ],
    ["the home", (at) => chmodSync(at.engine.home, 0o777), /writable by group or other/],
    [
      "the folder of the unit",
      (at) => {
        mkdirSync(at.units, { recursive: true });
        chmodSync(at.units, 0o777);
      },
      /the service is started from there: /,
    ],
  ];

  it.each(changes)(
    "keeps nothing and stores no key where %s was opened while the key was asked for",
    async (_, open, said) => {
      const at = await rig({ key: false });
      cleanup.push(() => chmodSync(at.engine.home, 0o700));

      const command = at.keep({
        readSecret: async () => {
          open(at);
          return at.key;
        },
      });

      expect(await command.done).toBe(1);
      expect(command.said.err).toMatch(said);
      expect(existsSync(join(at.engine.home, "watch-key"))).toBe(false);
      expect(at.kept()).toBeUndefined();
      expect(at.unitNames()).toEqual([]);
      expect(at.manager.service).toBeUndefined();
    },
  );

  it.each(changes)(
    "keeps nothing where %s was opened while the question stood",
    async (_, open, said) => {
      const at = await rig();
      cleanup.push(() => chmodSync(at.engine.home, 0o700));

      const command = at.keep({
        confirm: async () => {
          open(at);
          return true;
        },
      });

      expect(await command.done).toBe(1);
      expect(command.said.err).toMatch(said);
      expect(at.kept()).toBeUndefined();
      expect(at.unitNames()).toEqual([]);
      expect(at.manager.service).toBeUndefined();
    },
  );
});

it.each([
  ["mine.service"],
  // Of the form `--keep` writes, and another home's.
  ["taskville-watch-other-0123abcd.service"],
])("takes no other file for its own where the record names %s", async (other) => {
  const at = await rig();
  expect(await at.keep().done).toBe(0);
  const unit = at.unit();
  const link = at.wants();
  const named = join(at.units, other);
  writeFileSync(named, "mine\n");
  const record = join(at.engine.home, "watch-keep.json");
  writeFileSync(record, JSON.stringify({ ...at.kept(), file: named }), { mode: 0o600 });
  at.manager.calls.length = 0;

  const status = await at.status();
  const off = at.watch(["off"]);

  expect(await off.done).toBe(1);
  for (const text of [status, off.said.out]) {
    expect(text).toContain(named);
    expect(text).toContain("which is not a file that `--keep` writes");
  }
  // The yes is taken back, and the files stay: the one under this home's name is named too.
  expect(at.kept()).toBeUndefined();
  expect(readFileSync(named, "utf8")).toBe("mine\n");
  expect([there(unit), there(link)]).toEqual([true, true]);
  expect(off.said.out).toContain(unit);
  expect(at.manager.calls.filter((c) => c[2] === "disable" || c[2] === "stop")).toEqual([]);
});

describe("the link that enables it, pointed elsewhere by hand", { timeout: 60_000 }, () => {
  /** Kept, and then the link made to lead to `name` beside the unit. */
  async function repointed(name: string) {
    const at = await rig();
    expect(await at.keep().done).toBe(0);
    const unit = at.unit();
    const link = at.wants();
    const target = join(at.units, name);
    rmSync(link);
    symlinkSync(target, link);
    at.manager.calls.length = 0;
    return { at, unit, link, target };
  }

  it("leaves a link to another unit, and names it", async () => {
    const { at, unit, link, target } = await repointed("other.service");
    writeFileSync(target, "[Service]\n");

    const off = at.watch(["off"]);

    expect(await off.done).toBe(1);
    expect(readlinkSync(link)).toBe(target);
    expect(there(unit)).toBe(false);
    expect(off.said.out).toMatch(
      /To finish by hand:\n {2}# .*default\.target\.wants\S+ leads elsewhere: look at it yourself/,
    );
    expect(off.said.out).not.toContain(`rm ${link}`);
    // Stopped, not disabled: `disable` would have taken the link.
    expect(at.manager.calls.map((c) => c[2])).not.toContain("disable");
    expect(await at.manager.service?.done).toBe(0);
  });

  it("prints no command for it where the unit file is gone", async () => {
    const { at, unit, link, target } = await repointed("other.service");
    writeFileSync(target, "[Service]\n");
    rmSync(unit);

    const off = at.watch(["off"]);

    expect(await off.done).toBe(1);
    expect(off.said.out).toContain(`# ${link} leads elsewhere`);
    expect(off.said.out).not.toContain(`rm ${link}`);
    expect(readlinkSync(link)).toBe(target);
  });

  it("prints no command for it where --keep finds it without a record", async () => {
    const { at, unit, link, target } = await repointed("other.service");
    writeFileSync(target, "[Service]\n");
    await at.manager.service?.stop();
    rmSync(unit);
    rmSync(join(at.engine.home, "watch-keep.json"));

    const command = at.keep();

    expect(await command.done).toBe(1);
    expect(command.said.err).toContain(`# ${link} leads elsewhere`);
    expect(command.said.err).not.toContain(`rm ${link}`);
  });

  it("looks again before it removes it, after the manager was asked", async () => {
    const at = await rig();
    expect(await at.keep().done).toBe(0);
    const link = at.wants();
    const target = join(at.units, "other.service");
    writeFileSync(target, "[Service]\n");
    let go = () => {};
    at.manager.held = "is-active";
    at.manager.holds = new Promise<void>((resolve) => {
      go = resolve;
    });
    at.manager.calls.length = 0;

    const off = at.watch(["off"]);
    await vi.waitFor(() => expect(at.manager.calls.map((c) => c[2])).toContain("is-active"), WAIT);
    // `disable` took ours, and somebody puts another in its place.
    symlinkSync(target, link);
    go();

    expect(await off.done).toBe(1);
    expect(readlinkSync(link)).toBe(target);
    expect(off.said.out).toContain(`# ${link} leads elsewhere`);
  });

  it("removes a link that leads nowhere", async () => {
    const { at, link } = await repointed("gone.service");

    const off = at.watch(["off"]);

    expect(await off.done).toBe(0);
    expect(there(link)).toBe(false);
  });

  it("prints no command that would take the link, where the unit is left too", async () => {
    const { at, unit, link, target } = await repointed("other.service");
    writeFileSync(target, "[Service]\n");
    writeFileSync(unit, "# mine\n", { flag: "a" });

    const off = at.watch(["off"]);
    await off.done;

    expect(off.said.out).toContain("systemctl --user stop ");
    expect(off.said.out).not.toContain("disable");
    expect(readlinkSync(link)).toBe(target);
  });
});

describe("a refused key, while another writes or takes away", { timeout: 60_000 }, () => {
  it("is not marked in the record: what was taken away stays away", async () => {
    const at = await rig();
    expect(await at.keep().done).toBe(0);
    await at.manager.service?.stop();
    cleanup.push(await acquireLock(at.engine.home, { file: "watch-keep.lock" }));
    at.relay.reply((): Reply => ({ status: 401 }));

    const service = at.watch(["run"]);

    expect(await service.done).toBe(5);
    expect(at.kept().ended).toBeUndefined();
  });

  it("is said by the --keep that started the service, which holds that lock", async () => {
    const at = await rig();
    at.relay.reply((): Reply => ({ status: 401 }));
    // The engine answers the command only once the service has had the relay's no.
    let refusing = true;
    aroundItsQuestion(async (ask) => {
      if (refusing) await at.manager.service?.done;
      return ask();
    });

    const command = at.keep();

    expect(await command.done, command.said.out).toBe(5);
    expect(command.said.err).toContain("The relay refused this computer's key");
    expect(at.kept()).toBeUndefined();
    expect(at.unitNames()).toEqual([]);

    // What that publisher left says nothing about the next one.
    refusing = false;
    at.relay.reply((): Reply => ({ status: 204 }));
    const again = at.keep();
    expect(await again.done, again.said.err).toBe(0);
  });
});

describe("the same home by another path", { timeout: 60_000 }, () => {
  /** Kept through a link to the folder above the home. */
  async function keptThroughLink() {
    const at = await rig();
    const way = throughLink(at);
    at.manager.home = way.home;
    const command = at.watch(
      ["on", "--keep", "--relay", at.relay.url],
      { confirm: async () => true, stdoutIsTTY: true },
      way.home,
    );
    expect(await command.done, command.said.err).toBe(0);
    return { at, way };
  }

  it("is this home to `status`", async () => {
    const { at, way } = await keptThroughLink();

    const { kept } = JSON.parse(await at.status(true));

    expect(kept).toEqual({ file: at.unit(), comesBack: true, problems: [] });
    expect(await at.status()).not.toContain("moved or copied");
    expect(at.kept().home).toBe(way.home);
  });

  it("still looks at what starts it", async () => {
    const { at } = await keptThroughLink();
    rmSync(at.wants());

    const { kept } = JSON.parse(await at.status(true));

    expect(kept.comesBack).toBe(false);
    expect(kept.problems.join()).toContain("does not lead to");
  });

  it("does not call it moved where its file was changed", async () => {
    const { at } = await keptThroughLink();
    appendFileSync(at.unit(), "# changed\n");

    const off = at.watch(["off"]);

    expect(await off.done).toBe(0);
    expect(off.said.out).toContain(`${at.unit()} is left alone`);
    expect(off.said.out).not.toContain("moved or copied");
  });

  it("is this home to `off`, which takes its service away", async () => {
    const { at } = await keptThroughLink();
    const unit = at.unit();
    const link = at.wants();

    const off = at.watch(["off"]);

    expect(await off.done, off.said.out).toBe(0);
    expect(off.said.out).toContain(`removed ${unit}`);
    expect([there(unit), there(link)]).toEqual([false, false]);
    expect(at.kept()).toBeUndefined();
  });
});

describe("a refusal that comes while the engine is asked", { timeout: 60_000 }, () => {
  it("is not answered with a --keep that says it shares", async () => {
    const at = await rig();
    let first = true;
    aroundItsQuestion(async (ask) => {
      const response = await ask();
      const text = await response.text();
      if (first && (JSON.parse(text) as { sharing?: unknown }).sharing !== undefined) {
        first = false;
        // The relay says no to the next send, before the answer is back with the command.
        at.relay.reply((): Reply => ({ status: 401 }));
        await at.engine.project("lantern-shoal", "Lantern Shoal");
        await at.manager.service?.done;
      }
      return new Response(text, { status: response.status });
    });

    const command = at.keep();

    expect(await command.done, command.said.out).toBe(5);
    expect(command.said.err).toContain("The relay refused this computer's key");
    expect(at.kept()).toBeUndefined();
    expect(at.unitNames()).toEqual([]);
  });
});
