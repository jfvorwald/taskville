import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, vi } from "vitest";
import { EngineClient } from "../../src/client.ts";
import type { ParentView } from "../../src/commands/install-files.ts";
import type { WatchIo } from "../../src/commands/watch.ts";
import { run } from "../../src/main.ts";
import { lockHolder, sharing } from "../../src/watch/state.ts";
import { tempDir } from "../helpers.ts";
import { putKey, rigKey, testEngine } from "./helpers.ts";
import { tlsRelay } from "./tls-helpers.ts";

export const cleanup: (() => unknown)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

export const WAIT = { timeout: 20_000, interval: 50 };
/** Also a link that points at nothing, which `existsSync` takes for gone. */
export const there = (path: string) => lstatSync(path, { throwIfNoEntry: false }) !== undefined;
export const quiet = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** What `--keep` writes on Linux and macOS, with those systems' owners and modes. */
export const posix = describe.skipIf(process.platform === "win32");

export type Rig = Awaited<ReturnType<typeof rig>>;

export async function rig({ key = true } = {}) {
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

/** A path to the engine's home through a link, and a way to point that link at another folder. */
export function throughLink(at: Rig) {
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

/** Puts `around` about the command's own question to the engine, whether the service shares. */
export function aroundItsQuestion(around: (ask: () => Promise<Response>) => Promise<Response>) {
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

export const GID = process.getgid?.() ?? 0;
export const UID = process.getuid?.() ?? 0;
export const account = (name: string, uid: number, gid: number) =>
  `${name}:x:${uid}:${gid}::/home/${name}:/bin/sh\n`;
export const group = (gid: number, members = "") => `g${gid}:x:${gid}:${members}\n`;
/** As Ubuntu makes an account: a group of its own, with nobody else in it. */
export const alone = () => ({
  group: group(0) + group(GID),
  passwd: account("root", 0, 0) + account("me", UID, GID) + account("you", UID + 1, GID + 1),
});
/** A checkout made under a umask of 002, and the user's folders for the service manager. */
export function openToGroup(at: Rig): void {
  mkdirSync(join(at.units, "default.target.wants"), { recursive: true });
  for (const path of [dirname(at.node), at.node, dirname(at.script)]) chmodSync(path, 0o775);
  chmodSync(at.script, 0o664);
  for (const path of [at.units, join(at.units, "default.target.wants"), at.user.path]) {
    chmodSync(path, 0o775);
  }
}

/** Kept, and the relay has heard from it. */
export async function keeping() {
  const at = await rig();
  expect(await at.keep().done).toBe(0);
  await vi.waitFor(() => expect(at.relay.states().length).toBeGreaterThan(0), WAIT);
  return at;
}
