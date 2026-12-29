// `taskville watch` (M12.05), against a real engine and a little relay: it shows what it would
// send before it sends it, says what it does, and ends when told to. Everything is invented and
// lives in a temporary home.

import { spawn } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mode as modeOf } from "../../../engine/test/access.ts";
import type { WatchIo } from "../../src/commands/watch.ts";
import { run } from "../../src/main.ts";
import {
  lockHolder,
  readRecord,
  sharing,
  WATCH_LOCK_FILE,
  WATCH_STATE_FILE,
  type WatchRecord,
  writeRecord,
} from "../../src/watch/state.ts";
import { tempDir } from "../helpers.ts";
import {
  between,
  machinePass,
  olderHealth,
  permissionHook,
  putKey,
  type Reply,
  rigKey,
  testEngine,
  testRelay,
} from "./helpers.ts";

const cleanup: (() => unknown)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

const WAIT = { timeout: 20_000, interval: 50 };
const quiet = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function rig({ key = true } = {}) {
  const engine = await testEngine();
  cleanup.push(() => engine.remove());
  const root = await engine.project("kite-fen", "Kite Fen");
  const relay = await testRelay();
  cleanup.push(() => relay.close());
  const rigsKey = rigKey();
  if (key) putKey(engine.home, rigsKey);

  /** `taskville watch ...` in process, with what it has said so far readable while it runs. */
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
      env: {},
      cwd: engine.home,
      signal: abort.signal,
      ...io,
    } as WatchIo);
    const stop = async () => {
      abort.abort();
      return done;
    };
    cleanup.push(stop);
    return { said, done, stop };
  }
  const on = (io: Partial<WatchIo> = {}, more: string[] = []) =>
    watch(["on", "--relay", relay.url, ...more], {
      confirm: async () => true,
      stdoutIsTTY: true,
      ...io,
    });
  const firstState = () => vi.waitFor(() => expect(relay.states().length).toBeGreaterThan(0), WAIT);
  const isOn = () => vi.waitFor(() => expect(sharing(engine.home)).toBeDefined(), WAIT);
  const has = (file: string) => existsSync(join(engine.home, file));
  const goodbyes = () => relay.received.filter((r) => r.method === "DELETE").length;
  return { engine, root, relay, key: rigsKey, watch, on, firstState, isOn, has, goodbyes };
}

describe("watch on", { timeout: 60_000 }, () => {
  it("shows where to and the exact bytes, then asks, then sends those bytes", async () => {
    const at = await rig();
    await at.engine.permission(permissionHook(at.root));
    let before: { said: string; question: string; received: number; on: boolean } | undefined;
    const command = at.on({
      confirm: async (question) => {
        await quiet(600);
        before = {
          question,
          said: command.said.out,
          received: at.relay.received.length,
          on: sharing(at.engine.home) !== undefined || at.has(WATCH_LOCK_FILE),
        };
        return true;
      },
    });
    await at.firstState();
    expect(before).toMatchObject({ received: 0, on: false });
    expect(before?.question).toContain(at.relay.url);
    expect(before?.said).toContain(at.relay.url);
    expect(before?.said.split("\n")).toContain(at.relay.states()[0]);
    expect(await command.stop()).toBe(0);
    expect(at.goodbyes()).toBe(1);
    expect(sharing(at.engine.home)).toBeUndefined();
    expect(at.has(WATCH_LOCK_FILE)).toBe(false);
    expect(at.has(WATCH_STATE_FILE)).toBe(false);
  });

  it("says for each project what the others will see, and whether it was chosen", async () => {
    const at = await rig();
    await at.engine.project("lantern-shoal", "Lantern Shoal");
    expect(await at.watch(["name", "--project", "kite-fen", "--name", "Paper Tern"]).done).toBe(0);
    const { said, done } = at.on({ confirm: async () => false });
    await done;
    expect(said.out).toMatch(/"Paper Tern".*Kite Fen.*chosen/);
    expect(said.out).toMatch(/"Project [12]".*Lantern Shoal.*--project lantern-shoal/);
    expect(said.out).toMatch(/sessions are shown as "Session"/i);
  });

  it("sends nothing and keeps nothing without a yes", async () => {
    const at = await rig({ key: false });
    const readSecret = vi.fn(async () => rigKey());
    const { said, done } = at.on({ confirm: async () => false, readSecret });
    expect(await done).toBe(1);
    expect(said.err).toMatch(/nothing was sent/);
    await quiet(600);
    expect(at.relay.received).toEqual([]);
    expect(readSecret).not.toHaveBeenCalled();
    expect(at.has("watch-key")).toBe(false);
    expect(at.has(WATCH_LOCK_FILE)).toBe(false);
    expect(at.has(WATCH_STATE_FILE)).toBe(false);
  });

  it("does nothing without a terminal, unless --yes, which `install` has too", async () => {
    const at = await rig();
    const refused = at.on({ confirm: undefined });
    expect(await refused.done).toBe(1);
    expect(refused.said.err).toMatch(/--yes/);
    await quiet(600);
    expect(at.relay.received).toEqual([]);
    at.on({ confirm: undefined }, ["--yes"]);
    await at.firstState();
  });

  it.each([
    ["no terminal to ask on", { confirm: undefined }],
    ["its output goes to a file", { stdoutIsTTY: false }],
  ])("refuses without --yes where %s", async (_, io) => {
    const at = await rig();
    const confirm = vi.fn(async () => true);
    const { said, done } = at.on({ confirm, ...io });
    expect(await done).toBe(1);
    expect(said.err).toMatch(/nothing was sent.*--yes/);
    expect(confirm).not.toHaveBeenCalled();
    expect(at.relay.received).toEqual([]);
  });

  const interrupt = () => Promise.reject(new DOMException("synthetic", "AbortError"));
  const nothingShared = async (
    at: Awaited<ReturnType<typeof rig>>,
    command: ReturnType<Awaited<ReturnType<typeof rig>>["on"]>,
  ) => {
    expect(await command.done).toBe(130);
    expect(command.said.err).toBe("Nothing is shared.\n");
    await quiet(600);
    expect(at.relay.received).toEqual([]);
    expect(at.has(WATCH_LOCK_FILE)).toBe(false);
    expect(at.has(WATCH_STATE_FILE)).toBe(false);
    expect(at.has("watch-key")).toBe(false);
  };

  it.each([
    ["the question", { confirm: interrupt }],
    ["the key", { readSecret: interrupt }],
  ])("says that nothing is shared where Ctrl-C comes at %s", async (_, io) => {
    const at = await rig({ key: false });
    await nothingShared(at, at.on({ readSecret: async () => at.key, ...io }));
  });

  it.each(["confirm", "readSecret"] as const)(
    "shares and keeps nothing where it was told to stop at %s, whatever was answered",
    async (question) => {
      const at = await rig({ key: false });
      let given: AbortSignal | undefined;
      const io = { confirm: async () => true, readSecret: async () => at.key };
      const command = at.on({
        ...io,
        [question]: async (_: string, signal: AbortSignal) => {
          given = signal;
          // Not waited for: the command waits for this question.
          void command.stop();
          return io[question]();
        },
      });
      await nothingShared(at, command);
      // The question gets the signal, so that it ends with it.
      expect(given?.aborted).toBe(true);
    },
  );

  it("says that nothing is shared where it is told to stop before it asks", async () => {
    const at = await rig();
    const confirm = vi.fn(async () => true);
    const command = at.on({ confirm });
    void command.stop();
    await nothingShared({ ...at, has: (f: string) => f !== "watch-key" && at.has(f) }, command);
    expect(confirm).not.toHaveBeenCalled();
  });

  it("asks for the rig key only where there is none, stores it and never repeats it", async () => {
    const at = await rig({ key: false });
    const readSecret = vi.fn(async (_question: string) => at.key);
    const first = at.on({ readSecret });
    await at.firstState();
    expect(readSecret).toHaveBeenCalledTimes(1);
    expect(at.relay.received[0]?.headers.authorization).toBe(`Bearer ${at.key}`);
    expect(modeOf(join(at.engine.home, "watch-key"))).toBe(0o600);
    expect(readFileSync(join(at.engine.home, "watch-key"), "utf8")).toBe(
      `${at.key}\n${at.relay.url}\n`,
    );
    // The question says which relay the key will be for.
    expect(readSecret.mock.calls[0]?.[0]).toContain(at.relay.url);
    await first.stop();
    const second = at.on({ readSecret });
    await at.isOn();
    await second.stop();
    expect(readSecret).toHaveBeenCalledTimes(1);
    const everything = [first, second].map((c) => c.said.out + c.said.err).join("");
    expect(everything).not.toContain(at.key);
  });

  it.each([undefined, "", "not-a-key-synthetic"])(
    "stores nothing where the key that came is %j",
    async (typed) => {
      const at = await rig({ key: false });
      const { said, done } = at.on({ readSecret: async () => typed });
      expect(await done).toBe(5);
      expect(said.err).toMatch(/rig key/i);
      expect(said.out + said.err).not.toContain("not-a-key-synthetic");
      expect(at.has("watch-key")).toBe(false);
      expect(at.has(WATCH_LOCK_FILE)).toBe(false);
    },
  );

  it("says that one is running, and since when, instead of starting a second", async () => {
    const at = await rig();
    at.on();
    await at.isOn();
    const since = sharing(at.engine.home)?.since as string;
    const confirm = vi.fn(async () => true);
    const second = at.on({ confirm });
    expect(await second.done).toBe(1);
    expect(second.said.err).toContain(`already on since ${since}`);
    expect(confirm).not.toHaveBeenCalled();
    expect(sharing(at.engine.home)?.since).toBe(since);
  });

  it("lets only one of two that were both asked start", async () => {
    const at = await rig();
    const answers: ((yes: boolean) => void)[] = [];
    const confirm = () => new Promise<boolean>((resolve) => answers.push(resolve));
    const both = [at.on({ confirm }), at.on({ confirm })];
    await vi.waitFor(() => expect(answers.length).toBe(2), WAIT);
    for (const answer of answers) answer(true);
    const lost = await Promise.race(both.map((c) => c.done.then((code) => ({ c, code }))));
    expect(lost.code).toBe(1);
    expect(lost.c.said.err).toMatch(/already on since|another `taskville watch on`/i);
    await at.isOn();
  });

  it("says that the engine is needed where none runs", async () => {
    const at = await rig();
    await at.engine.stop();
    const { said, done } = at.on();
    expect(await done).toBe(3);
    expect(said.err).toMatch(/taskville start/);
    expect(at.relay.received).toEqual([]);
  });

  it("ends by itself where the relay refuses the key, and status says why", async () => {
    const at = await rig();
    at.relay.reply(() => ({ status: 401 }));
    const { said, done } = at.on();
    expect(await done).toBe(5);
    expect(said.err).toMatch(/relay refused this computer's key/);
    expect(sharing(at.engine.home)).toBeUndefined();
    const status = at.watch(["status"]);
    expect(await status.done).toBe(0);
    expect(status.said.out).toMatch(/Sharing is off/);
    expect(status.said.out).toMatch(/relay refused this computer's key/);
  });
});

describe("never shared without the mark", { timeout: 60_000 }, () => {
  /** A rig whose publisher reaches the engine through a proxy that the test can change. */
  async function proxied() {
    const at = await rig();
    const proxy = await between(at.engine);
    cleanup.push(() => proxy.close());
    const rename = async (name: string) =>
      expect(await at.watch(["name", "--project", "kite-fen", "--name", name]).done).toBe(0);
    const sharingSays = (code: string) =>
      vi.waitFor(() => expect(sharing(at.engine.home)?.problems).toContain(code), WAIT);
    const sent = (name: string) =>
      vi.waitFor(() => expect(at.relay.states().at(-1)).toContain(name), WAIT);
    return { ...at, proxy, rename, sharingSays, sent };
  }
  const otherRun = (path: string) =>
    path === "/health"
      ? {
          status: 200,
          body: JSON.stringify({
            sharing: {
              since: new Date().toISOString(),
              run: "00000000-0000-4000-8000-000000000000",
            },
          }),
        }
      : undefined;

  it.each([
    ["is replaced by an older one, which says nothing of sharing", olderHealth],
    ["says another publisher's sharing", otherRun],
  ])("holds where the engine %s, and goes on once it says its own again", async (_, answer) => {
    const at = await proxied();
    at.on();
    await at.firstState();
    at.proxy.change.answer = answer;
    await at.sharingSays("not_shown");
    const held = at.relay.states().length;
    await at.rename("Tin Heron");
    await quiet(1_500);
    expect(at.relay.states().length).toBe(held);
    const status = at.watch(["status"]);
    await status.done;
    expect(status.said.out).toMatch(/does not say that its page shows this sharing/);
    at.proxy.change.answer = undefined;
    await at.sent("Tin Heron");
  });

  it("asks anew after the engine's stream was lost, before anything more is sent", async () => {
    const at = await proxied();
    at.on();
    await at.firstState();
    at.proxy.change.answer = (path) => (path === "/health" ? "never" : undefined);
    at.proxy.drop();
    await at.rename("Tin Heron");
    const held = at.relay.states().length;
    await quiet(2_500);
    expect(at.relay.states().length).toBe(held);
    at.proxy.change.answer = undefined;
    await at.sent("Tin Heron");
  });

  it("holds soon where only that question hangs, with the stream still open", async () => {
    const at = await proxied();
    at.on();
    await at.firstState();
    at.proxy.change.answer = (path) => (path === "/health" ? "never" : undefined);
    await quiet(3_000);
    // Said while it holds, not only once the question has been given up.
    await vi.waitFor(() => expect(sharing(at.engine.home)?.problems).toContain("not_shown"), {
      timeout: 1_500,
    });
    const held = at.relay.states().length;
    await at.rename("Tin Heron");
    await quiet(1_200);
    expect(at.relay.states().length).toBe(held);
    at.proxy.change.answer = undefined;
    await at.sent("Tin Heron");
  });

  it("starts by the answer about the stream it reads, not by an older one that hangs", async () => {
    const at = await proxied();
    let asked = 0;
    at.proxy.change.answer = (path) => (path === "/health" && ++asked === 1 ? "never" : undefined);
    const running = at.on();
    await vi.waitFor(() => expect(running.said.out).toContain("Sharing is on since"), {
      timeout: 4_000,
    });
    await quiet(5_500);
    expect(sharing(at.engine.home)).toBeDefined();
    expect(running.said.err).toBe("");
  });

  it("takes a 503 that has its body as it takes a 200", async () => {
    const at = await proxied();
    at.proxy.change.healthStatus = 503;
    at.on();
    await at.firstState();
    expect(sharing(at.engine.home)?.problems).not.toContain("not_shown");
  });

  it("sends nothing at all where the engine could not show that it is shared", async () => {
    const at = await proxied();
    at.proxy.change.answer = olderHealth;
    const { said, done } = at.on();
    expect(await done).toBe(1);
    expect(said.err).toMatch(/older.*taskville start/);
    expect(said.err).not.toMatch(/Error:| at /);
    await quiet(600);
    // Not a goodbye either: it would be the key, sent by a command that never shared.
    expect(at.relay.received).toEqual([]);
    expect(at.has(WATCH_LOCK_FILE)).toBe(false);
    expect(at.has(WATCH_STATE_FILE)).toBe(false);
  });

  it("waits about 5 s for the engine's answer at the start, and no longer", async () => {
    const at = await proxied();
    at.proxy.change.answer = (path) => (path === "/health" ? "never" : undefined);
    const asked = performance.now();
    const { done } = at.on();
    expect(await done).toBe(1);
    expect(performance.now() - asked).toBeGreaterThan(4_500);
    expect(performance.now() - asked).toBeLessThan(12_000);
    expect(at.relay.received).toEqual([]);
    expect(at.has(WATCH_LOCK_FILE)).toBe(false);
  });

  it("waits no longer where the engine's stream is lost again and again meanwhile", async () => {
    const at = await proxied();
    at.proxy.change.answer = (path) => (path === "/health" ? "never" : undefined);
    const again = setInterval(() => at.proxy.drop(), 1_500);
    cleanup.push(() => clearInterval(again));
    const asked = performance.now();
    expect(await at.on().done).toBe(1);
    expect(performance.now() - asked).toBeLessThan(8_000);
    expect(at.relay.received).toEqual([]);
  });

  it.each(["off", "a signal"])("stops waiting for that answer on %s", async (how) => {
    const at = await proxied();
    at.proxy.change.answer = (path) => (path === "/health" ? "never" : undefined);
    const running = at.on();
    await vi.waitFor(() => expect(at.proxy.asked.map((a) => a.path)).toContain("/health"), WAIT);
    const asked = performance.now();
    if (how === "off") expect(await at.watch(["off"]).done).toBe(0);
    else void running.stop();
    expect(await running.done).toBe(0);
    expect(performance.now() - asked).toBeLessThan(3_000);
    expect(running.said.out).not.toContain("Sharing is on since");
    expect(at.relay.received).toEqual([]);
    expect(at.has(WATCH_LOCK_FILE)).toBe(false);
    expect(at.has(WATCH_STATE_FILE)).toBe(false);
  });

  it("sends nothing from a copy of the home, whose engine shows the other's sharing", async () => {
    const at = await rig();
    const copy = join(at.engine.home, "..", "copy");
    cpSync(at.engine.home, copy, { recursive: true });
    const other = await testRelay();
    cleanup.push(() => other.close());
    at.on();
    await at.firstState();
    const fromCopy = () => at.watch(["on", "--relay", other.url, "--yes"], {}, copy).done;
    expect(await fromCopy()).toBe(1);
    expect(await at.watch(["off"]).done).toBe(0);
    expect(await fromCopy()).toBe(1);
    expect(other.received).toEqual([]);
  });
});

describe("watch off", { timeout: 60_000 }, () => {
  it("ends the one that runs, and says so again without complaint", async () => {
    const at = await rig();
    const running = at.on();
    await at.firstState();
    const off = at.watch(["off"]);
    expect(await off.done).toBe(0);
    expect(off.said.out).toBe("Sharing is off.\n");
    expect(sharing(at.engine.home)).toBeUndefined();
    expect(await running.done).toBe(0);
    expect(at.goodbyes()).toBe(1);
    const again = at.watch(["off"]);
    expect(await again.done).toBe(0);
    expect(again.said.out).toBe("Sharing is already off.\n");
  });

  it("ends by itself when the path it was given leads to another folder", async () => {
    const at = await rig();
    const dir = tempDir("taskville-way-");
    cleanup.push(() => dir.remove());
    const link = join(dir.path, "link");
    symlinkSync(dirname(at.engine.home), link, "junction");
    const io = { confirm: async () => true, stdoutIsTTY: true };
    const running = at.watch(["on", "--relay", at.relay.url], io, join(link, "home"));
    await at.firstState();

    // As a link pointed elsewhere, at a folder that holds the same lock.
    const copy = join(dir.path, "copy");
    mkdirSync(join(copy, "home"), { recursive: true });
    cpSync(join(at.engine.home, WATCH_LOCK_FILE), join(copy, "home", WATCH_LOCK_FILE));
    rmSync(link);
    symlinkSync(copy, link, "junction");

    await vi.waitFor(() => expect(running.said.out).toContain("Sharing is off."), WAIT);
    expect(running.said.err).toContain("no longer leads to");
    expect(await running.done).toBe(0);
    expect(at.has(WATCH_LOCK_FILE)).toBe(false);
  });

  it("ends it within a few seconds where the relay does not answer", async () => {
    const at = await rig();
    at.relay.reply(() => undefined);
    const running = at.on();
    await at.firstState();
    const asked = performance.now();
    expect(await at.watch(["off"]).done).toBe(0);
    expect(await running.done).toBe(0);
    expect(performance.now() - asked).toBeLessThan(6_000);
    expect(sharing(at.engine.home)).toBeUndefined();
  });

  it("stops every send at once, also before the publisher has noticed", async () => {
    const at = await rig();
    const running = at.on();
    await at.firstState();
    const sent = at.relay.states().length;
    const off = at.watch(["off"]);
    await at.engine.project("lantern-shoal", "Lantern Shoal");
    await off.done;
    await running.done;
    expect(at.relay.states().length).toBe(sent);
  });
});

describe("what is left of an earlier one", { timeout: 60_000 }, () => {
  /** A live process that is no publisher. */
  function sleeper(): number {
    const child = spawn("sleep", ["60"]);
    cleanup.push(() => child.kill("SIGKILL"));
    return child.pid as number;
  }
  const RUN = "00000000-0000-4000-8000-000000000009";
  function leave(home: string, pid: number, more: Partial<WatchRecord> = {}) {
    writeRecord(home, {
      pid,
      run: RUN,
      since: "2026-12-27T10:00:00.000Z",
      relay: "http://127.0.0.1:4790",
      engine: "following",
      problems: [],
      ...more,
    });
  }
  const lock = (home: string, pid: number) =>
    writeFileSync(join(home, WATCH_LOCK_FILE), `${pid}`, { mode: 0o600 });
  const stale = (home: string) =>
    utimesSync(join(home, WATCH_STATE_FILE), new Date(0), new Date(0));

  it("waits for one that was turned off to end, lest its goodbye comes last", async () => {
    const at = await rig();
    leave(at.engine.home, sleeper());
    at.on();
    await quiet(2_000);
    expect(at.relay.received).toEqual([]);
    rmSync(join(at.engine.home, WATCH_STATE_FILE));
    await at.firstState();
  });

  it("says that it is still ending where it does not end", async () => {
    const at = await rig();
    const pid = sleeper();
    leave(at.engine.home, pid);
    const { said, done } = at.on();
    expect(await done).toBe(1);
    expect(said.err).toContain(`process ${pid}) is still ending`);
    expect(at.relay.received).toEqual([]);
    expect(readRecord(at.engine.home)?.run).toBe(RUN);
  });

  it("takes over from a live process whose state is no longer renewed", async () => {
    const at = await rig();
    const pid = sleeper();
    leave(at.engine.home, pid);
    stale(at.engine.home);
    lock(at.engine.home, pid);
    at.on();
    await at.firstState();
    expect(sharing(at.engine.home)?.pid).toBe(process.pid);
  });

  it("does not take a lock for free because another process's state is old", async () => {
    const at = await rig();
    leave(at.engine.home, sleeper());
    stale(at.engine.home);
    const holder = sleeper();
    lock(at.engine.home, holder);
    const { said, done } = at.on();
    expect(await done).toBe(1);
    expect(said.err).toMatch(/another `taskville watch on`/i);
    expect(lockHolder(at.engine.home)).toBe(holder);
    expect(at.relay.received).toEqual([]);
  });

  it("removes on `off` only what the process it stopped left", async () => {
    const at = await rig();
    const pid = sleeper();
    leave(at.engine.home, pid);
    lock(at.engine.home, pid);
    const off = at.watch(["off"]);
    await quiet(500);
    const next = "00000000-0000-4000-8000-00000000000a";
    leave(at.engine.home, sleeper(), { run: next });
    expect(await off.done).toBe(0);
    expect(readRecord(at.engine.home)?.run).toBe(next);
  });

  it.each([
    ["which has been suspended itself, at the same relay", true],
    ["at another relay", false],
  ])("says goodbye for its own state alone: a successor %s", async (_, same) => {
    const at = await rig();
    const running = at.on();
    await at.firstState();
    const successor = sleeper();
    lock(at.engine.home, successor);
    leave(at.engine.home, successor, same ? { relay: at.relay.url } : {});
    if (same) stale(at.engine.home);
    expect(await running.done).toBe(0);
    expect(at.goodbyes()).toBe(same ? 0 : 1);
  });

  it("leaves a successor's state when it ends", async () => {
    const at = await rig();
    const running = at.on();
    await at.firstState();
    const successor = sleeper();
    lock(at.engine.home, successor);
    leave(at.engine.home, successor);
    expect(await running.done).toBe(0);
    expect(readRecord(at.engine.home)?.run).toBe(RUN);
    expect(lockHolder(at.engine.home)).toBe(successor);
  });

  it("asks only one of two for a key, and keeps the first", async () => {
    const at = await rig({ key: false });
    let type: (key: string) => void = () => {};
    const first = at.on({ readSecret: () => new Promise<string>((resolve) => (type = resolve)) });
    await vi.waitFor(() => expect(at.has(WATCH_LOCK_FILE)).toBe(true), WAIT);
    const readSecret = vi.fn(async () => rigKey());
    const second = at.on({ readSecret });
    expect(await second.done).toBe(1);
    expect(second.said.err).toMatch(/another `taskville watch on`/i);
    expect(readSecret).not.toHaveBeenCalled();
    type(at.key);
    await at.firstState();
    expect(readFileSync(join(at.engine.home, "watch-key"), "utf8")).toBe(
      `${at.key}\n${at.relay.url}\n`,
    );
    await first.stop();
  });

  it("keeps no key that is typed after it was turned off", async () => {
    const at = await rig({ key: false });
    let type: (key: string) => void = () => {};
    const asking = at.on({ readSecret: () => new Promise<string>((resolve) => (type = resolve)) });
    await vi.waitFor(() => expect(at.has(WATCH_LOCK_FILE)).toBe(true), WAIT);
    expect(await at.watch(["off"]).done).toBe(0);
    type(at.key);
    expect(await asking.done).toBe(130);
    expect(asking.said.err).toContain("Nothing is shared.");
    expect(at.has("watch-key")).toBe(false);
    expect(at.relay.received).toEqual([]);
  });

  it("loses no name where two are set at once", async () => {
    const at = await rig();
    const file = join(at.engine.home, "watch-names.json");
    // As another `watch name` holds it, halfway through.
    writeFileSync(join(at.engine.home, "watch-names.lock"), `${process.pid}`, { mode: 0o600 });
    const { done } = at.watch(["name", "--sessions", "--name", "Watchers"]);
    await quiet(500);
    expect(existsSync(file)).toBe(false);
    writeFileSync(file, '{"projects":{"kite-fen":"Paper Tern"}}', { mode: 0o600 });
    rmSync(join(at.engine.home, "watch-names.lock"));
    expect(await done).toBe(0);
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({
      session: "Watchers",
      projects: { "kite-fen": "Paper Tern" },
    });
  });

  // Root writes anywhere, and a mode takes no right to write away on Windows, where
  // windows-watch-off.test.ts holds `off` to a lock it cannot remove.
  it.skipIf(process.getuid?.() === 0 || process.platform === "win32")(
    "says that sharing is still on where `off` cannot write",
    async () => {
      const at = await rig();
      at.on();
      await at.firstState();
      await vi.waitFor(() => expect(sharing(at.engine.home)?.sent).toBeDefined(), WAIT);
      chmodSync(at.engine.home, 0o500);
      try {
        const { said, done } = at.watch(["off"]);
        expect(await done).toBe(1);
        expect(said.err).toMatch(/Sharing is still on.*watch\.lock.*EACCES/);
        expect(said.err).not.toMatch(/ at /);
        expect(sharing(at.engine.home)).toBeDefined();
      } finally {
        chmodSync(at.engine.home, 0o700);
      }
    },
  );

  it.each([["on"], ["off"], ["status"], ["name"]])(
    "says no trace for `%s` in a home that never was",
    async (command) => {
      const at = await rig();
      const nowhere = join(at.engine.home, "..", "never");
      const { said, done } = at.watch([command], {}, nowhere);
      expect(await done).toBe(command === "off" || command === "status" ? 0 : 3);
      expect(said.err).not.toMatch(/ENOENT| at /);
      if (said.err !== "") expect(said.err).toMatch(/taskville start/);
      expect(existsSync(nowhere)).toBe(false);
    },
  );
});

describe("watch status", { timeout: 60_000 }, () => {
  it("shows nothing raw of a state file that another hand wrote", async () => {
    const at = await rig();
    writeRecord(at.engine.home, {
      pid: process.pid,
      run: "00000000-0000-4000-8000-000000000009",
      since: "2026-12-27T10:00:00.000Z",
      relay: at.relay.url,
      engine: "following",
      sent: { at: "2026-12-27T10:00:01.000Z", body: "\u001b]0;synthetic\u0007\u202e" },
      problems: [],
    });
    for (const args of [["status"], ["status", "--json"]]) {
      const { said, done } = at.watch(args);
      expect(await done).toBe(0);
      expect(said.out).toContain("synthetic");
      for (const raw of ["\u001b", "\u0007", "\u202e"]) expect(said.out).not.toContain(raw);
    }
  });

  it("says on since when, where to, that the relay takes it and what was sent", async () => {
    const at = await rig();
    const off = at.watch(["status"]);
    expect(await off.done).toBe(0);
    expect(off.said.out).toBe("Sharing is off.\n");
    at.on();
    await at.firstState();
    await vi.waitFor(() => expect(sharing(at.engine.home)?.sent).toBeDefined(), WAIT);
    const since = sharing(at.engine.home)?.since;
    const status = at.watch(["status"]);
    expect(await status.done).toBe(0);
    expect(status.said.out).toContain(`Sharing is on since ${since}, to ${at.relay.url}.`);
    expect(status.said.out).toContain("The relay takes it.");
    expect(status.said.out).toMatch(/Last sent and confirmed at 20\d\d-/);
    expect(status.said.out.split("\n")).toContain(at.relay.states().at(-1));
    const json = at.watch(["status", "--json"]);
    await json.done;
    expect(JSON.parse(json.said.out)).toMatchObject({
      sharing: true,
      since,
      relay: at.relay.url,
      sent: { body: at.relay.states().at(-1) },
      problems: [],
    });
  });

  it("works while the engine is down, and says what is wrong and what to do", async () => {
    const at = await rig();
    at.relay.reply(() => ({ status: 500 }));
    const running = at.on();
    await at.firstState();
    await at.engine.stop();
    await vi.waitFor(
      () => expect(sharing(at.engine.home)?.problems.length).toBeGreaterThan(1),
      WAIT,
    );
    const status = at.watch(["status"]);
    expect(await status.done).toBe(0);
    expect(status.said.out).toMatch(/Sharing is on/);
    expect(status.said.out).toMatch(/The engine cannot be read.*taskville start/);
    expect(status.said.out).toMatch(/The relay does not take what is sent/);
    expect(status.said.out).toMatch(/The relay has confirmed nothing/);
    // Each problem was also said by the command that runs, once.
    expect(running.said.err.match(/The engine cannot be read/g)).toHaveLength(1);
  });
});

describe("a send whose answer is lost", { timeout: 60_000 }, () => {
  it("is called unconfirmed by the command and by `status`", async () => {
    const at = await rig();
    // The relay takes the state and never answers.
    at.relay.reply(() => undefined);
    const running = at.on();
    await at.firstState();
    await vi.waitFor(
      () => expect(sharing(at.engine.home)?.problems).toContain("relay_unconfirmed"),
      WAIT,
    );
    const status = at.watch(["status"]);
    expect(await status.done).toBe(0);
    expect(status.said.out).toContain("The relay did not confirm the last send.");
    expect(status.said.out).toMatch(/could not be confirmed/);
    expect(status.said.out).toContain("The relay has confirmed nothing from it.");
    expect(running.said.err).toMatch(/could not be confirmed/);
    expect(status.said.out + running.said.err).not.toMatch(/nothing is sent|answered 0/);
  });
});

describe("watch name", { timeout: 60_000 }, () => {
  it("lists the names in use and sets one for a project or for the main sessions", async () => {
    const at = await rig();
    expect(await at.watch(["name", "--sessions", "--name", "Watchers"]).done).toBe(0);
    expect(await at.watch(["name", "--project", "kite-fen", "--name", "Paper Tern"]).done).toBe(0);
    const list = at.watch(["name"]);
    expect(await list.done).toBe(0);
    expect(list.said.out).toContain('Main sessions: "Watchers"');
    expect(list.said.out).toMatch(/kite-fen\s+Kite Fen\s+"Paper Tern"/);
    expect(list.said.out).toMatch(/unsorted\s+Unsorted\s+not chosen/);
    expect(at.relay.received).toEqual([]);
  });

  it("refuses a name that may not be sent, and a project that is not there", async () => {
    const at = await rig();
    const bad = at.watch(["name", "--project", "kite-fen", "--name", "synthetic\u202ename"]);
    expect(await bad.done).toBe(1);
    expect(bad.said.err).toMatch(/24 characters/);
    expect(await at.watch(["name", "--project", "nowhere", "--name", "Tin Heron"]).done).toBe(2);
    expect(await at.watch(["name", "--project", "kite-fen"]).done).toBe(1);
    expect(await at.watch(["name", "--name", "Tin Heron"]).done).toBe(1);
    expect(at.has("watch-names.json")).toBe(false);
  });

  it("is taken by a running publisher by itself, which never says goodbye for it", async () => {
    const at = await rig();
    at.on();
    await at.firstState();
    await at.watch(["name", "--project", "kite-fen", "--name", "Tin Heron"]).done;
    await vi.waitFor(() => expect(at.relay.states().at(-1)).toContain("Tin Heron"), WAIT);
    expect(at.goodbyes()).toBe(0);
  });
});

describe("the engine", { timeout: 60_000 }, () => {
  it("says on /health since when something is shared, only while it is", async () => {
    const at = await rig();
    const session = await at.engine.pair();
    const ask = async (headers: Record<string, string>) => {
      const response = await fetch(`${at.engine.url()}/health`, { headers });
      return ((await response.json()) as { sharing?: unknown }).sharing;
    };
    const token = readFileSync(join(at.engine.home, "token"), "utf8").trim();
    const asked = () =>
      Promise.all([
        ask({ Authorization: `Bearer ${token}` }),
        ask({ "X-Taskville-Session": session }),
      ]);
    expect(await asked()).toEqual([undefined, undefined]);
    at.on();
    await at.isOn();
    const since = sharing(at.engine.home)?.since;
    const run = sharing(at.engine.home)?.run;
    expect(run).toMatch(/^[0-9a-f-]{36}$/);
    expect(await asked()).toEqual([
      { since, run },
      { since, run },
    ]);
    await at.watch(["off"]).done;
    expect(await asked()).toEqual([undefined, undefined]);
  });
});

describe("text from the engine's address", { timeout: 60_000 }, () => {
  /** A rig whose engine's list of projects is what `reply` says. */
  async function listing(reply: Reply) {
    const at = await rig();
    const proxy = await between(at.engine, {
      answer: (path) => (path === "/v1/projects" ? reply : undefined),
    });
    cleanup.push(() => proxy.close());
    return at;
  }
  /** What acts on a terminal. */
  const ACTS = ["\u001b", "\u0007", "\u202e"];
  const evil = "\u001b]0;synthetic\u0007\u202e";
  const commands = [
    ["on", "--yes"],
    ["name"],
    ["name", "--project", "kite-fen", "--name", "Tin Heron"],
  ];

  it.each([
    ["an error", { status: 500, body: JSON.stringify({ error: { code: "x", message: evil } }) }],
    ["a refusal", { status: 401, body: JSON.stringify({ error: { code: evil, message: evil } }) }],
    ["no JSON", { status: 200, body: `${evil} {` }],
    ["no list", { status: 200, body: JSON.stringify({ projects: evil }) }],
    ["no projects", { status: 200, body: JSON.stringify({ projects: [{ id: 1, name: evil }] }) }],
  ])("is not repeated where it gives %s", async (_, reply) => {
    const at = await listing(reply);
    for (const args of commands) {
      const { said, done } = at.watch(args);
      expect(await done).toBeGreaterThan(0);
      expect(said.err).toContain("gave no usable answer");
      expect(said.err).not.toContain("synthetic");
      expect(said.err).not.toMatch(/\n\s+at |Error:/);
      for (const raw of ACTS) expect(said.out + said.err).not.toContain(raw);
    }
  });

  it("is made harmless where it is a project's name", async () => {
    const projects = [{ id: "kite-fen", name: evil }];
    const at = await listing({ status: 200, body: JSON.stringify({ projects }) });
    for (const args of commands) {
      // \"on\" is turned down at its question, after it showed the names.
      const { said, done } = at.watch(args[0] === "on" ? ["on"] : args, {
        confirm: async () => false,
        stdoutIsTTY: true,
      });
      await done;
      expect(said.out).toContain("synthetic");
      for (const raw of ACTS) expect(said.out + said.err).not.toContain(raw);
    }
  });
});

describe("what it says of the page", { timeout: 60_000 }, () => {
  it.each([
    [200, "Reload a Taskville page that is already open.", "no web client"],
    [404, "The running engine has no web client, so no page shows it.", "Reload"],
  ])("goes by whether the engine serves one (%i)", async (status, said_, not) => {
    const at = await rig();
    const proxy = await between(at.engine, {
      answer: (path) => (path === "/" ? { status, body: "" } : undefined),
    });
    cleanup.push(() => proxy.close());
    const { said, done, stop } = at.on();
    await vi.waitFor(() => expect(said.out).toContain("Sharing is on since"), WAIT);
    await vi.waitFor(() => expect(said.out).toContain(said_), WAIT);
    expect(said.out).not.toContain(not);
    await stop();
    await done;
  });
});

describe("what it never says", { timeout: 60_000 }, () => {
  it("puts the key and the ID secret nowhere, and real names only where they are listed", async () => {
    const at = await rig({ key: false });
    await at.engine.project("canary-project", "Canaryname Harbor");
    await at.engine.permission(
      permissionHook(at.root, {
        tool_input: { command: "echo canarycommand", description: "canaryprompt" },
      }),
    );
    const running = at.on({ readSecret: async () => at.key });
    await at.firstState();
    const list = at.watch(["name"]);
    await list.done;
    const status = at.watch(["status"]);
    await status.done;
    const state = readFileSync(join(at.engine.home, WATCH_STATE_FILE), "utf8");
    expect(modeOf(join(at.engine.home, WATCH_STATE_FILE))).toBe(0o600);
    const off = at.watch(["off"]);
    await off.done;
    await running.done;
    const secret = readFileSync(join(at.engine.home, "watch-id-secret"), "utf8").trim();
    const all = [running, list, status, off].map((c) => c.said.out + c.said.err);
    const log = existsSync(join(at.engine.home, "logs", "engine.log"))
      ? readFileSync(join(at.engine.home, "logs", "engine.log"), "utf8")
      : "";
    for (const text of [...all, state, log, at.engine.output()]) {
      expect(text).not.toContain(at.key);
      expect(text).not.toContain(secret);
    }
    const listed = [running.said.out, list.said.out];
    for (const text of listed) expect(text).toContain("Canaryname Harbor");
    for (const text of [running.said.err, status.said.out, off.said.out, state]) {
      expect(text).not.toMatch(/canary|Kite Fen/i);
    }
    for (const text of all) {
      expect(text).not.toMatch(/canarycommand|canaryprompt|\/synthetic\/|roots/);
      expect(text).not.toContain(at.root);
    }
    for (const body of at.relay.states()) expect(body).not.toMatch(/canary|Kite/i);
  });

  it("says a broken names file rather than send other names than were chosen", async () => {
    const at = await rig();
    writeFileSync(join(at.engine.home, "watch-names.json"), "{", { mode: 0o600 });
    const { said, done } = at.on();
    expect(await done).toBe(1);
    expect(said.err).toContain("watch-names.json");
    expect(at.relay.received).toEqual([]);
  });
});

// M12.08 (#733): a relay elsewhere. No test here lets anything be sent to one: the name resolves
// nowhere, and the command is stopped before the first send, which is 2 s after the start.
describe("a relay that is not on this computer", { timeout: 60_000 }, () => {
  const AWAY = "https://relay.taskville.test";

  it("is named as such by `on`, lowered, before anything is asked or sent", async () => {
    const at = await rig();
    let question = "";
    const { said, done } = at.watch(["on", "--relay", "HTTPS://Relay.Taskville.TEST"], {
      confirm: async (asked: string) => {
        question = asked;
        return false;
      },
      stdoutIsTTY: true,
    });
    expect(await done).toBe(1);
    expect(said.out).toContain(`This leaves your computer: each state goes over TLS to ${AWAY}.`);
    expect(question).toContain(AWAY);
    expect(said.out + question).not.toContain("Relay.Taskville");
  });

  it("says nothing of that for a relay on this computer", async () => {
    const at = await rig();
    const { said, done } = at.on({ confirm: async () => false });
    await done;
    expect(said.out).not.toContain("leaves your computer");
  });

  it.each([
    "https://127.0.0.1:4790",
    "https://localhost",
    "http://relay.taskville.test",
    "https://relay.taskville.test/",
    "https://synthetic-user@relay.taskville.test",
  ])("is refused as %s in one plain sentence", async (address) => {
    const at = await rig();
    const { said, done } = at.watch(["on", "--relay", address, "--yes"]);
    expect(await done).toBe(1);
    expect(said.err).toMatch(/^taskville: The relay must be https:\/\/<name>.*\n$/);
    expect(said.err).not.toContain("synthetic-user");
    expect(said.out).toBe("");
  });

  it("stores the whole line with its pass, and says it nowhere", async () => {
    const at = await rig({ key: false });
    const pass = machinePass();
    const line = `${at.key},${pass.id},${pass.secret}`;
    const command = at.watch(["on", "--relay", AWAY, "--yes"], {
      readSecret: async () => ` ${line} `,
    });
    await at.isOn();
    expect(readFileSync(join(at.engine.home, "watch-key"), "utf8")).toBe(`${line}\n${AWAY}\n`);
    const status = at.watch(["status"]);
    await status.done;
    expect(status.said.out).toContain(`This leaves your computer: it is sent to ${AWAY}.`);
    const json = at.watch(["status", "--json"]);
    await json.done;
    const state = readFileSync(join(at.engine.home, WATCH_STATE_FILE), "utf8");
    expect(await command.stop()).toBe(0);
    const everything = [command, status, json].map((c) => c.said.out + c.said.err).join("") + state;
    for (const secret of [at.key, pass.secret, pass.id]) expect(everything).not.toContain(secret);
  });

  const keyFile = (at: { engine: { home: string } }) =>
    readFileSync(join(at.engine.home, "watch-key"), "utf8");
  const why = /The stored rig key .*, so it is not sent to .*\n/g;

  it("asks again for another relay, says why, and sends the old key nowhere", async () => {
    const at = await rig({ key: false });
    const first = at.on({ readSecret: async () => at.key });
    await at.firstState();
    await first.stop();
    const before = at.relay.received.length;
    const other = await testRelay();
    cleanup.push(() => other.close());
    const next = rigKey();
    const readSecret = vi.fn(async (_question: string) => next);
    const second = at.watch(["on", "--relay", other.url, "--yes"], { readSecret });
    await vi.waitFor(() => expect(other.states().length).toBeGreaterThan(0), WAIT);
    expect(readSecret).toHaveBeenCalledTimes(1);
    expect(readSecret.mock.calls[0]?.[0]).toContain(other.url);
    expect(second.said.err.match(why)).toHaveLength(1);
    expect(second.said.err).toContain(`given for ${at.relay.url}`);
    expect(other.received.map((r) => r.headers.authorization)).not.toContain(`Bearer ${at.key}`);
    expect(at.relay.received).toHaveLength(before);
    expect(keyFile(at)).toBe(`${next}\n${other.url}\n`);
    expect(await at.watch(["off"]).done).toBe(0);
    await second.done;
    // `off` leaves the key and the relay it is for.
    expect(keyFile(at)).toBe(`${next}\n${other.url}\n`);
  });

  it.each([
    ["an older file without an address", undefined, AWAY],
    ["one given for another name", "https://other.taskville.test", AWAY],
    // The relay forgotten: without `--relay` the default is this computer, in plain http.
    ["one given for a relay elsewhere", AWAY, undefined],
  ])("sends %s to no other relay, and keeps it until a new one comes", async (_, given, to) => {
    const at = await rig({ key: false });
    // At the default port where it is free, to see that nothing comes there.
    const usual = await testRelay({ port: 4790 }).catch(() => undefined);
    cleanup.push(() => usual?.close());
    const pass = machinePass();
    const line = given === undefined ? at.key : `${at.key},${pass.id},${pass.secret}`;
    putKey(at.engine.home, line, given);
    const stored = keyFile(at);
    const readSecret = vi.fn(async () => undefined);
    const relay = to === undefined ? [] : ["--relay", to];
    const { said, done } = at.watch(["on", ...relay, "--yes"], { readSecret });
    expect(await done).toBe(5);
    expect(readSecret).toHaveBeenCalledTimes(1);
    expect(said.err.match(why)).toHaveLength(1);
    expect(said.err).toContain(`not sent to ${to ?? "http://127.0.0.1:4790"}`);
    expect(said.out + said.err).not.toContain(at.key);
    expect(said.out + said.err).not.toContain(pass.secret);
    expect(keyFile(at)).toBe(stored);
    expect(usual?.received ?? []).toEqual([]);
  });

  it("does not take a second line that cannot be read for none", async () => {
    const at = await rig({ key: false });
    putKey(at.engine.home, at.key, "http://relay.taskville.test:80");
    const readSecret = vi.fn(async () => rigKey());
    const { said, done } = at.on({ readSecret }, ["--yes"]);
    expect(await done).toBe(5);
    expect(said.err).toMatch(/does not say which relay/);
    expect(readSecret).not.toHaveBeenCalled();
    expect(at.relay.received).toEqual([]);
  });

  it("does not ask again where the port 443 is only said or not said", async () => {
    const at = await rig({ key: false });
    putKey(at.engine.home, at.key, AWAY);
    const readSecret = vi.fn(async () => rigKey());
    const command = at.watch(["on", "--relay", `${AWAY}:443`, "--yes"], { readSecret });
    await at.isOn();
    // Stopped before the first send, which is some seconds off.
    expect(await command.stop()).toBe(0);
    expect(readSecret).not.toHaveBeenCalled();
    expect(sharing(at.engine.home)).toBeUndefined();
  });

  it("stores no line with a pass for a relay on this computer, and says why", async () => {
    const at = await rig({ key: false });
    const pass = machinePass();
    const { said, done } = at.on({ readSecret: async () => `${at.key},${pass.id},${pass.secret}` });
    expect(await done).toBe(5);
    expect(said.err).toMatch(/pass for machines.*only.*https/);
    expect(said.out + said.err).not.toContain(pass.secret);
    expect(said.out + said.err).not.toContain(at.key);
    expect(at.has("watch-key")).toBe(false);
    expect(at.has(WATCH_LOCK_FILE)).toBe(false);
    expect(at.relay.received).toEqual([]);
  });

  it("stores nothing of a line that is wrong, and repeats none of it", async () => {
    const at = await rig({ key: false });
    const pass = machinePass();
    const { said, done } = at.watch(["on", "--relay", AWAY, "--yes"], {
      readSecret: async () => `${at.key},${pass.id},${pass.secret.slice(2)}`,
    });
    expect(await done).toBe(5);
    expect(said.err).toMatch(/Not a rig key/);
    expect(said.out + said.err).not.toContain(pass.secret.slice(2));
    expect(said.out + said.err).not.toContain(at.key);
    expect(at.has("watch-key")).toBe(false);
  });
});
