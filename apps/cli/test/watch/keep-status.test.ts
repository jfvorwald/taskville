// `taskville watch status` where sharing is kept (M12.10), and what is said where the home moves, on
// Windows and where something stays.

import { subscribe, unsubscribe } from "node:diagnostics_channel";
import { chmodSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import type { IncomingMessage } from "node:http";
import { dirname, join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { acquireLock } from "../../src/commands/serve.ts";
import type { WatchIo } from "../../src/commands/watch.ts";
import { lockHolder, readRecord } from "../../src/watch/state.ts";
import { aroundItsQuestion, cleanup, posix, type Rig, rig, throughLink, WAIT } from "./keep-rig.ts";

posix("watch status, where sharing is kept", { timeout: 60_000 }, () => {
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

posix("where the home's path comes to lead elsewhere", { timeout: 60_000 }, () => {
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

describe("on Windows, where it is not ready", { timeout: 60_000 }, () => {
  it("says in one sentence that it is not ready on Windows", async () => {
    const at = await rig();
    const command = at.keep({ platform: "win32" } as Partial<WatchIo>);
    expect(await command.done).toBe(1);
    expect(command.said.err.trim()).toBe(
      "taskville: `--keep` is not ready on Windows yet, so nothing was written.",
    );
    at.nothingWritten();
  });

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
    // Written by hand: nothing on Windows writes one yet.
    const { node, script } = at;
    const file = join(at.units, "taskville-watch-0123abcd.service");
    const record = { home: at.engine.home, relay: at.relay.url, file, node, script };
    writeFileSync(join(at.engine.home, "watch-keep.json"), JSON.stringify(record), { mode: 0o600 });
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

posix("what --keep and off leave, and what they say of it", { timeout: 60_000 }, () => {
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
