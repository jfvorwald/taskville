// `taskville watch` as its own process (M12.05): the key comes on standard input and is seen
// nowhere, a signal ends it with a goodbye, and after `kill -9` nothing says that it still runs.

import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import { askHidden, firstLine } from "../../src/commands/watch.ts";
import { sharing, WATCH_LOCK_FILE } from "../../src/watch/state.ts";
import { cli } from "../helpers.ts";
import { rigKey, testEngine, testRelay } from "./helpers.ts";

const cleanup: (() => unknown)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

const WAIT = { timeout: 30_000, interval: 50 };
const MAIN = join(import.meta.dirname, "..", "..", "src", "main.ts");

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
    const listed = execFileSync("ps", ["-ww", "-o", "args=", "-p", `${running.child.pid}`], {
      encoding: "utf8",
    });
    expect(listed).toContain("watch on");
    expect(listed).not.toContain(at.key);
    expect(running.said()).not.toContain(at.key);
  });

  it.each(["SIGINT", "SIGTERM", "SIGHUP"] as const)("says goodbye on %s", async (signal) => {
    const at = await rig();
    const running = at.on();
    await at.state();
    running.child.kill(signal);
    expect(await running.ended).toBe(0);
    expect(at.goodbyes()).toBe(1);
    expect(sharing(at.engine.home)).toBeUndefined();
    expect(running.said()).toContain("Sharing is off.");
  });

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

  it("is ended by `watch off` from elsewhere", async () => {
    const at = await rig();
    const running = at.on();
    await at.state();
    const off = await cli(["watch", "off", "--home", at.engine.home]);
    expect(off).toMatchObject({ code: 0, stdout: "Sharing is off.\n" });
    expect(await running.ended).toBe(0);
    expect(at.goodbyes()).toBe(1);
  });

  it("can be turned off while it is stopped, and sends nothing when it goes on", async () => {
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
  });
});

/** A terminal's input, as far as readline asks. */
function terminal() {
  const raw: boolean[] = [];
  const input = Object.assign(new PassThrough(), {
    isTTY: true,
    setRawMode: (on: boolean) => {
      raw.push(on);
    },
  });
  let shown = "";
  return { input, raw, output: { write: (text: string) => (shown += text) }, shown: () => shown };
}

describe("asking for the key", () => {
  it("shows the question and nothing of what is typed, and leaves the terminal as it was", async () => {
    const at = terminal();
    const answer = askHidden("Rig key: ", at.input, at.output);
    at.input.write("tvw_syntheticX\u007f\r");
    await expect(answer).resolves.toBe("tvw_synthetic");
    expect(at.shown()).toBe("Rig key: \n");
    expect(at.raw).toEqual([true, false]);
  });

  it.each([
    ["Ctrl-C", "tvw_half\u0003"],
    ["Ctrl-D", "\u0004"],
    ["nothing", "\r"],
  ])("gives nothing on %s", async (_, typed) => {
    const at = terminal();
    const answer = askHidden("Rig key: ", at.input, at.output);
    at.input.write(typed);
    await expect(answer).resolves.toBeUndefined();
    expect(at.shown()).not.toContain("half");
  });

  it.each([
    ["one line, without waiting for the end", "tvw_synthetic\nmore\n", false, "tvw_synthetic"],
    ["a last line with no break", "tvw_synthetic", true, "tvw_synthetic"],
    ["nothing", "", true, undefined],
    ["more than a key can be", "x".repeat(2_000), false, undefined],
  ])("takes from standard input %s", async (_, text, ends, expected) => {
    const input = new PassThrough();
    const line = firstLine(input);
    input.write(text);
    if (ends) input.end();
    await expect(line).resolves.toBe(expected);
  });
});
