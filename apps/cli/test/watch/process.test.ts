// `taskville watch` as its own process (M12.05): the key comes on standard input and is seen
// nowhere, a signal ends it with a goodbye, and after `kill -9` nothing says that it still runs.

import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { sharing, WATCH_LOCK_FILE } from "../../src/watch/state.ts";
import { cli } from "../helpers.ts";
import { machinePass, putKey, rigKey, spellings, testEngine, testRelay } from "./helpers.ts";
import { tlsRelay } from "./tls-helpers.ts";

const cleanup: (() => unknown)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

const WAIT = { timeout: 30_000, interval: 50 };
/** Windows has no signals to send: `kill()` ends the process at once, whatever it is given. */
const NO_SIGNALS = process.platform === "win32";

/** The command line a process was started with, as this system lists it. */
const commandLine = (pid: number) =>
  process.platform === "win32"
    ? execFileSync(
        "powershell.exe",
        [
          "-NoProfile",
          "-Command",
          `(Get-CimInstance Win32_Process -Filter 'ProcessId=${pid}').CommandLine`,
        ],
        { encoding: "utf8" },
      )
    : execFileSync("ps", ["-ww", "-o", "args=", "-p", `${pid}`], { encoding: "utf8" });
const MAIN = join(import.meta.dirname, "..", "..", "src", "main.ts");

/** Ends a `watch on` as a person can on this system, so that it ends by itself with its code. */
async function end(child: ChildProcess, home: string): Promise<void> {
  if (NO_SIGNALS) await cli(["watch", "off", "--home", home]);
  else child.kill("SIGTERM");
}

async function rig() {
  const engine = await testEngine();
  cleanup.push(() => engine.remove());
  await engine.project("kite-fen", "Kite Fen");
  const relay = await testRelay();
  cleanup.push(() => relay.close());
  const key = rigKey();

  /** `watch on --yes` with the key on standard input, which is left open. */
  function on() {
    const args = [MAIN, "watch", "on", "--yes", "--relay", relay.url, "--home", engine.home];
    const child: ChildProcess = spawn(process.execPath, args, {
      env: { PATH: process.env.PATH },
      stdio: ["pipe", "pipe", "pipe"],
    });
    let said = "";
    for (const out of [child.stdout, child.stderr]) out?.on("data", (chunk) => (said += chunk));
    child.stdin?.on("error", () => {});
    child.stdin?.write(`${key}\n`);
    const ended = new Promise<number | null>((resolve) => child.once("exit", resolve));
    cleanup.push(() => child.kill("SIGKILL"));
    return { child, ended, said: () => said };
  }
  const state = (count = 1) =>
    vi.waitFor(() => expect(relay.states().length).toBeGreaterThanOrEqual(count), WAIT);
  const goodbyes = () => relay.received.filter((r) => r.method === "DELETE").length;
  return { engine, relay, key, on, state, goodbyes };
}

describe("watch on as a process", { timeout: 90_000 }, () => {
  it("takes the key from standard input and shows it in no output and no argument", async () => {
    const at = await rig();
    const running = at.on();
    await at.state();
    expect(at.relay.received[0]?.headers.authorization).toBe(`Bearer ${at.key}`);
    const listed = commandLine(running.child.pid as number);
    expect(listed).toContain("watch on");
    expect(listed).not.toContain(at.key);
    expect(running.said()).not.toContain(at.key);
  });

  it.skipIf(NO_SIGNALS).each(["SIGINT", "SIGTERM", "SIGHUP"] as const)(
    "says goodbye on %s",
    async (signal) => {
      const at = await rig();
      const running = at.on();
      await at.state();
      running.child.kill(signal);
      expect(await running.ended).toBe(0);
      expect(at.goodbyes()).toBe(1);
      expect(sharing(at.engine.home)).toBeUndefined();
      expect(running.said()).toContain("Sharing is off.");
    },
  );

  it("is off at once after kill -9, and can be turned on again", async () => {
    const at = await rig();
    const first = at.on();
    await at.state();
    expect(sharing(at.engine.home)).toBeDefined();
    first.child.kill("SIGKILL");
    await first.ended;
    expect(sharing(at.engine.home)).toBeUndefined();
    const status = await cli(["watch", "status", "--home", at.engine.home]);
    expect(status.stdout).toMatch(/Sharing is off\.\nIt last ran from /);
    const sent = at.relay.states().length;
    at.on();
    await at.state(sent + 1);
    expect(sharing(at.engine.home)).toBeDefined();
  });

  it.skipIf(NO_SIGNALS)(
    "ends at SIGTERM while it waits for the key on standard input",
    async () => {
      const at = await rig();
      const args = [
        MAIN,
        "watch",
        "on",
        "--yes",
        "--relay",
        at.relay.url,
        "--home",
        at.engine.home,
      ];
      const child = spawn(process.execPath, args, { env: { PATH: process.env.PATH } });
      cleanup.push(() => child.kill("SIGKILL"));
      let said = "";
      child.stderr.on("data", (chunk) => (said += chunk));
      const ended = new Promise<number | null>((resolve) => child.once("exit", resolve));
      // The lock is taken just before the key is asked for.
      await vi.waitFor(
        () => expect(existsSync(join(at.engine.home, WATCH_LOCK_FILE))).toBe(true),
        WAIT,
      );
      child.kill("SIGTERM");
      expect(await ended).toBe(130);
      expect(said).toBe("Nothing is shared.\n");
      expect(at.relay.received).toEqual([]);
      expect(existsSync(join(at.engine.home, WATCH_LOCK_FILE))).toBe(false);
      expect(existsSync(join(at.engine.home, "watch-key"))).toBe(false);
    },
  );

  it("is ended by `watch off` from elsewhere", async () => {
    const at = await rig();
    const running = at.on();
    await at.state();
    const off = await cli(["watch", "off", "--home", at.engine.home]);
    expect(off).toMatchObject({ code: 0, stdout: "Sharing is off.\n" });
    expect(await running.ended).toBe(0);
    expect(at.goodbyes()).toBe(1);
  });

  it.skipIf(NO_SIGNALS)(
    "can be turned off while it is stopped, and sends nothing when it goes on",
    async () => {
      const at = await rig();
      const running = at.on();
      await at.state();
      // As with Ctrl-Z.
      running.child.kill("SIGSTOP");
      const off = await cli(["watch", "off", "--home", at.engine.home]);
      expect(off.stdout).toContain("Sharing is off.\n");
      expect(off.stdout).toContain(`number ${running.child.pid}) has not ended yet`);
      expect(sharing(at.engine.home)).toBeUndefined();
      const sent = at.relay.states().length;
      await at.engine.project("lantern-shoal", "Lantern Shoal");
      running.child.kill("SIGCONT");
      expect(await running.ended).toBe(0);
      expect(at.relay.states().length).toBe(sent);
      expect(at.engine.home && sharing(at.engine.home)).toBeUndefined();
      await expect(cli(["watch", "status", "--home", at.engine.home])).resolves.toMatchObject({
        stdout: "Sharing is off.\n",
      });
      expect(() => execFileSync("test", ["-e", join(at.engine.home, WATCH_LOCK_FILE)])).toThrow();
    },
  );
});

// M12.08 (#733): Node's debug switch writes out what goes through a stream.
describe("watch on with NODE_DEBUG set", { timeout: 90_000 }, () => {
  function debugged(at: Awaited<ReturnType<typeof rig>>, value: string) {
    const args = [MAIN, "watch", "on", "--yes", "--relay", at.relay.url, "--home", at.engine.home];
    const child = spawn(process.execPath, args, {
      env: { PATH: process.env.PATH, NODE_DEBUG: value },
    });
    cleanup.push(() => child.kill("SIGKILL"));
    let said = "";
    for (const out of [child.stdout, child.stderr]) out.on("data", (chunk) => (said += chunk));
    child.stdin.on("error", () => {});
    child.stdin.write(`${at.key}\n`);
    const ended = new Promise<number | null>((resolve) => child.once("close", resolve));
    return { child, ended, said: () => said };
  }
  const shows = (said: string, key: string) =>
    spellings(key).filter((spelling) => said.includes(spelling));

  it.each(["stream", "http", "fs"])(
    "asks for no key from a pipe, with %s, and writes it out in no spelling",
    async (value) => {
      const at = await rig();
      const running = debugged(at, value);
      expect(await running.ended).toBe(5);
      expect(running.said()).toMatch(/NODE_DEBUG is set.*not asked for.*unset it/);
      expect(shows(running.said(), at.key)).toEqual([]);
      expect(at.relay.received).toEqual([]);
      expect(existsSync(join(at.engine.home, "watch-key"))).toBe(false);
    },
  );

  it("shares with a stored key, and writes it out in no spelling", async () => {
    const at = await rig();
    putKey(at.engine.home, at.key, at.relay.url);
    const running = debugged(at, "stream,http*,net,tls,https");
    await at.state();
    await end(running.child, at.engine.home);
    expect(await running.ended).toBe(0);
    // The switch was on.
    expect(running.said()).toMatch(/STREAM \d+:/);
    expect(shows(running.said(), at.key)).toEqual([]);
  });
});

// M12.08 (#733): the whole command against a front over TLS. The authority comes by Node's own
// variable, and the name by a preload of the test's.
describe("watch on to a relay elsewhere, as a process", { timeout: 90_000 }, () => {
  it("is turned away by the front, and `status` says since when", async () => {
    const at = await rig();
    const away = await tlsRelay();
    cleanup.push(() => away.close());
    away.reply(() => ({ status: 403 }));
    const authorityFile = join(at.engine.home, "..", "authority.pem");
    writeFileSync(authorityFile, away.trust.ca);
    const pass = machinePass();
    const preload = pathToFileURL(join(import.meta.dirname, "names-here.mjs")).href;
    const args = ["--import", preload, MAIN, "watch", "on", "--yes", "--relay", away.url];
    const child = spawn(process.execPath, [...args, "--home", at.engine.home], {
      env: { PATH: process.env.PATH, NODE_EXTRA_CA_CERTS: authorityFile },
    });
    cleanup.push(() => child.kill("SIGKILL"));
    let said = "";
    for (const out of [child.stdout, child.stderr]) out.on("data", (chunk) => (said += chunk));
    child.stdin.on("error", () => {});
    child.stdin.write(`${at.key},${pass.id},${pass.secret}\n`);
    const ended = new Promise<number | null>((resolve) => child.once("close", resolve));
    await vi.waitFor(() => expect(sharing(at.engine.home)?.refusedSince, said).toBeDefined(), WAIT);
    const since = sharing(at.engine.home)?.refusedSince;
    expect(away.received[0]?.headers["cf-access-client-secret"]).toBe(pass.secret);
    const status = await cli(["watch", "status", "--home", at.engine.home]);
    expect(status.stdout).toContain(`The relay's front has refused this computer since ${since}.`);
    const json = await cli(["watch", "status", "--json", "--home", at.engine.home]);
    expect(JSON.parse(json.stdout)).toMatchObject({ refusedSince: since, answer: 403 });
    await end(child, at.engine.home);
    expect(await ended).toBe(0);
    expect(said).toMatch(/front refused this computer/);
    for (const spelling of [at.key, pass.secret].flatMap(spellings)) {
      expect(said + status.stdout + json.stdout).not.toContain(spelling);
    }
  });
});
