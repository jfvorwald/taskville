// M13.02: on Windows `start` starts the program chosen for web links on the redirect page, so
// that the page does not go to whatever opens `.html` files. The registry's answer is passed in.

import { EventEmitter } from "node:events";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { type Io, openUrl, run } from "../src/main.ts";
import { freePort, tempDir } from "./helpers.ts";

// The check of the home is another file's test; here it passes.
vi.mock("@taskville/engine/src/config/private-files.ts", async (original) => ({
  ...(await original<typeof import("@taskville/engine/src/config/private-files.ts")>()),
  openPrivateHome: () => undefined,
  privateHomeProblem: () => undefined,
}));

const PAGE = "file:///C:/Users/me/.taskville/run/a%20b.html";

/** A program that starts and keeps running: it never closes. */
function fakeSpawn() {
  const calls: { command: string; args: string[] }[] = [];
  const spawnFn = ((command: string, args: string[]) => {
    calls.push({ command, args });
    const child = Object.assign(new EventEmitter(), { unref: () => {} });
    setImmediate(() => child.emit("spawn"));
    return child;
  }) as never;
  return { calls, spawnFn };
}

describe("opening the pairing page on Windows", () => {
  it.each([
    [
      '"C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe" --single-argument %1',
      "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
      ["--single-argument", PAGE],
    ],
    [
      '"C:\\Program Files\\Mozilla Firefox\\firefox.exe" -osint -url "%1"',
      "C:\\Program Files\\Mozilla Firefox\\firefox.exe",
      ["-osint", "-url", PAGE],
    ],
    ["C:\\tools\\browser.exe -new-tab", "C:\\tools\\browser.exe", ["-new-tab", PAGE]],
  ])("starts the default browser of %s, without waiting for it to end", async (line, ...want) => {
    const { calls, spawnFn } = fakeSpawn();

    await openUrl(PAGE, "win32", spawnFn, () => line);

    expect(calls).toEqual([{ command: want[0], args: want[1] }]);
  });

  it.each([
    ["nothing", ""],
    ["no answer", undefined],
    ["a program on a share", '"\\\\server\\share\\browser.exe" %1'],
    ["a program found by a search", "rundll32.exe url.dll,FileProtocolHandler %1"],
    ["a script", '"C:\\tools\\browser.cmd" %1'],
  ])("starts nothing for %s", async (_what, line) => {
    const { calls, spawnFn } = fakeSpawn();

    await expect(openUrl(PAGE, "win32", spawnFn, () => line)).rejects.toThrow();

    expect(calls).toEqual([]);
  });

  it("says that no browser was started, and prints the link", async () => {
    const home = tempDir();
    const web = tempDir("taskville-web-");
    writeFileSync(join(web.path, "index.html"), "<!doctype html><title>Taskville</title>");
    const stop = new AbortController();
    let out = "";
    const exited = run(["start", "--home", home.path, "--port", String(await freePort())], {
      stdout: (text) => {
        out += text;
      },
      stderr: () => {},
      env: { TASKVILLE_WEB_DIR: web.path },
      cwd: home.path,
      signal: stop.signal,
      stdoutIsTTY: true,
      platform: "win32",
      openUrl: async () => {
        throw new Error("no default browser was found");
      },
    } as Io);
    try {
      await vi.waitFor(() => expect(out).toContain("#pair="), { timeout: 15_000 });
      expect(out).toContain("could not start your browser");
      expect(existsSync(join(home.path, "engine.json"))).toBe(true);
    } finally {
      stop.abort();
      await exited;
      home.remove();
      web.remove();
    }
  });
});
