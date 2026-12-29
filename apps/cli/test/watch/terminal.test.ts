// `taskville watch on` on a real terminal (M12.05), which util-linux `script` provides: how
// `main.ts` asks is seen only there. What was typed early answers nothing, the key is not echoed,
// a signal ends a question, and input from elsewhere than a terminal is no yes.

import { execFileSync, spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { rigKey, testEngine, testRelay } from "./helpers.ts";

const cleanup: (() => unknown)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

const WAIT = { timeout: 30_000, interval: 50 };
const MAIN = join(import.meta.dirname, "..", "..", "src", "main.ts");
const SCRIPT =
  process.platform === "linux" && spawnSync("script", ["--version"]).stdout?.includes("util-linux");

async function rig() {
  const engine = await testEngine();
  cleanup.push(() => engine.remove());
  await engine.project("kite-fen", "Kite Fen");
  const relay = await testRelay();
  cleanup.push(() => relay.close());

  /** `watch on` with a terminal for its output, and for its input unless `from` names another. */
  function on(from = "", env: Record<string, string> = {}) {
    const command = [process.execPath, MAIN, "watch", "on", "--relay", relay.url];
    const quoted = [...command, "--home", engine.home].map((word) => `'${word}'`).join(" ");
    const child = spawn("script", ["-qfec", `exec ${quoted}${from}`, "/dev/null"], {
      env: { PATH: process.env.PATH, SHELL: "/bin/sh", ...env },
      stdio: ["pipe", "pipe", "pipe"],
    });
    cleanup.push(() => child.kill("SIGKILL"));
    let shown = "";
    child.stdout.on("data", (chunk) => (shown += chunk));
    child.stdin.on("error", () => {});
    const ended = new Promise<number | null>((resolve) => child.once("exit", resolve));
    const until = (text: string) => vi.waitFor(() => expect(shown).toContain(text), WAIT);
    /** The number of the `watch on` process itself. */
    const pid = () =>
      Number(execFileSync("ps", ["-o", "pid=", "--ppid", `${child.pid}`], { encoding: "utf8" }));
    return {
      type: (text: string) => child.stdin.write(text),
      ended,
      until,
      pid,
      shown: () => shown,
    };
  }
  return { engine, relay, on };
}

describe.runIf(SCRIPT)("watch on at a terminal", { timeout: 90_000 }, () => {
  it("takes no answer that was typed before the question", async () => {
    const at = await rig();
    const running = at.on();
    // While the preview still loads.
    running.type("y\r");
    await running.until("[y/N]");
    running.type("\r");
    expect(await running.ended).toBe(1);
    expect(running.shown()).toContain("not confirmed; nothing was sent");
    expect(at.relay.received).toEqual([]);
  });

  it("shows nothing of the key, typed the moment it is asked for", async () => {
    const at = await rig();
    const key = rigKey();
    const running = at.on();
    await running.until("[y/N]");
    running.type("y\r");
    await running.until("Rig key");
    running.type(`${key}\r`);
    await running.until("Sharing is on since");
    expect(running.shown()).not.toContain(key.slice(4, 20));
    process.kill(running.pid(), "SIGTERM");
    expect(await running.ended).toBe(0);
  });

  it("asks nothing at all where NODE_DEBUG is set and a key would be needed", async () => {
    const at = await rig();
    const running = at.on("", { NODE_DEBUG: "stream" });
    expect(await running.ended).toBe(5);
    expect(running.shown()).toContain("NODE_DEBUG is set");
    // Not the yes or no question either: nothing is read from the terminal.
    expect(running.shown()).not.toMatch(/\[y\/N\]|Rig key for/);
    expect(at.relay.received).toEqual([]);
  });

  it.each(["yes or no", "the key"])("ends at SIGTERM while it asks for %s", async (question) => {
    const at = await rig();
    const running = at.on();
    await running.until("[y/N]");
    if (question === "the key") {
      running.type("y\r");
      await running.until("Rig key");
    }
    process.kill(running.pid(), "SIGTERM");
    expect(await running.ended).toBe(130);
    expect(running.shown()).toContain("Nothing is shared.");
    expect(running.shown()).not.toMatch(/AbortError| at /);
    expect(at.relay.received).toEqual([]);
    expect(existsSync(join(at.engine.home, "watch-key"))).toBe(false);
  });

  it("ends at Ctrl-C with one line", async () => {
    const at = await rig();
    const running = at.on();
    await running.until("[y/N]");
    running.type("\u0003");
    expect(await running.ended).toBe(130);
    expect(running.shown()).toContain("Nothing is shared.");
    expect(running.shown()).not.toMatch(/AbortError| at /);
  });

  it("takes input that is no terminal for no yes", async () => {
    const at = await rig();
    const running = at.on(" < /dev/null");
    expect(await running.ended).toBe(1);
    expect(running.shown()).toContain("rerun with --yes");
    expect(at.relay.received).toEqual([]);
  });
});
