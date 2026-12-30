import { spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { letOthersRead } from "../../engine/test/access.ts";
import { homeStore, LINK_STORE } from "../src/rules/record.ts";
import {
  alive,
  answering,
  cleanUp,
  cli,
  filesHolding,
  folder,
  freePort,
  html,
  impostor,
  pairings,
  processList,
  prove,
  record,
  serve,
  shutOthersOut,
  slowBuild,
  startAgain,
  startApp,
  startFromTerminal,
  stranger,
  suspend,
  TRAY,
  until,
  WINDOWS,
  writeRecord,
} from "./harness.ts";

afterAll(cleanUp);

type App = Awaited<ReturnType<typeof startApp>>;

/** The code of a link the app has loaded, and every place it must not be. */
async function expectCodeNowhere(app: App, code: string, dirs: string[]): Promise<void> {
  const { titles } = await app.seen();
  expect(titles.filter((title) => title.includes(code))).toEqual([]);
  expect(app.output()).not.toContain(code);
  expect(processList()).not.toContain(code);
  expect(filesHolding(code, dirs, true)).toEqual([]);
}

const codeIn = (urls: string[]) => urls.map((url) => /#pair=([\w-]+)/.exec(url)?.[1]).find(Boolean);

/**
 * Holds the next clearing of a store: of the link store, which the app does before it pairs with an
 * engine of its own, or of a home's store, which it does as it loads a page there. Something can
 * then be changed between what the app asked and what it loads.
 */
async function holdClear(app: App, store = LINK_STORE) {
  await app.app.evaluate(({ session }, name) => {
    const of = session.fromPartition(name) as unknown as {
      clearStorageData: (options?: object) => Promise<void>;
    };
    const clear = of.clearStorageData.bind(of);
    of.clearStorageData = (options) =>
      new Promise((done) => {
        Object.assign(globalThis, {
          release: () => {
            of.clearStorageData = clear;
            done(clear(options));
          },
        });
      });
  }, store);
  return {
    reached: () =>
      until("the clearing to be held", () => app.app.evaluate(() => "release" in globalThis)),
    release: () =>
      app.app.evaluate(() => (globalThis as unknown as { release: () => void }).release()),
  };
}

describe("with no engine running", () => {
  it("starts one, pairs once, keeps the link to itself and ends it with itself", async () => {
    const home = folder("home");
    const profile = folder("profile");
    const port = await freePort();
    const origin = `http://127.0.0.1:${port}`;

    const netLog = join(folder("net"), "log.json");
    // A record that is not as an engine writes one: no record, and nothing to trip on.
    writeFileSync(
      join(home, "engine.json"),
      JSON.stringify({ url: origin, pid: process.pid, startedAt: { toString: null } }),
      { mode: 0o600 },
    );
    const first = await startApp({
      home,
      port,
      profile,
      switches: [`--log-net-log=${netLog}`],
    });
    await first.city(origin);
    expect(await first.storeOf()).toMatch(/^home-/);
    expect(pairings(home)).toBe(1);
    const code = codeIn((await first.seen()).urls) as string;
    expect(code).toHaveLength(43);
    await expectCodeNowhere(first, code, [home, profile]);

    // A second start gives way to the first, and says so: what it asked for is not done.
    const second = await startAgain({ home: folder("other"), port, profile });
    expect(second.code).toBe(0);
    expect(second.said).toMatch(/running already.*--home or --port/);
    expect(first.app.windows()).toHaveLength(1);

    // The engine dies: the window says so and starts it again, and the pairing still holds.
    const killed = record(home)?.pid as number;
    process.kill(killed, "SIGKILL");
    const stopped = await first.ownPage("stopped");
    await stopped.getByRole("button", { name: "Start it again" }).click();
    await first.city(origin);
    expect(record(home)?.pid).not.toBe(killed);
    expect(pairings(home)).toBe(1);

    // The pairing is ended: the app restarts its engine and pairs again by itself.
    const before = record(home)?.pid as number;
    cli(["unpair", "--home", home]);
    await until("a new engine", () => (record(home)?.pid ?? before) !== before);
    await first.city(origin);
    expect(pairings(home)).toBe(1);

    // The engine ends in its own time: it is not the app's five seconds that ends it.
    const quitting = Date.now();
    await first.close();
    expect(Date.now() - quitting).toBeLessThan(4000);
    await until("the engine to end", async () => !(await answering(origin)));
    expect(record(home)).toBeUndefined();
    // And nothing that was written as they ran or as they ended holds the code.
    expect(filesHolding(code, [home, profile])).toEqual([]);
    // Nothing but this computer was asked for anything: no dictionary, no other host.
    const hosts = [...readFileSync(netLog, "utf8").matchAll(/"url":"[a-z]+:\/\/([^/:"]+)/g)];
    expect([...new Set(hosts.map((found) => found[1]))]).toEqual(["127.0.0.1"]);

    // A restart of the app: a new engine, the same pairing, no second one.
    const again = await startApp({ home, port, profile });
    await again.city(origin);
    expect(pairings(home)).toBe(1);

    // Even an app that is killed takes its engine with it.
    const engine = record(home)?.pid as number;
    again.kill();
    // It stops answering a moment before its process is gone.
    await until("the engine to die", () => {
      try {
        return !process.kill(engine, 0);
      } catch {
        return true;
      }
    });
    expect(await answering(origin)).toBe(false);
  });

  it("ends cleanly on Ctrl-C in the terminal it was started from", async () => {
    const home = folder("home");
    const port = await freePort();
    const profile = folder("profile");
    // Not one of the app's options: it does not get to Chromium this way.
    const terminal = startFromTerminal({ home, port, profile }, ["--remote-debugging-port=0"]);
    await until("the app to pair", () => pairings(home) === 1);
    // On Windows the app is told its profile after its start, and is found by its home.
    const its = (line: string) =>
      WINDOWS ? line.includes("electron.exe") && line.includes(home) : line.includes(profile);
    const electron = processList().split("\n").filter(its);
    expect(electron.join("\n")).toContain("--home");
    expect(electron.join("\n")).not.toContain("remote-debugging");
    await new Promise((done) => setTimeout(done, 1000));
    expect(record(home)).toBeDefined();
    await terminal.ctrlC();
    await until("the engine to end", async () => !(await answering(`http://127.0.0.1:${port}`)));
    await until("its record to go", () => record(home) === undefined, 5000);
  });

  // The launcher runs in the checkout: the variable is meant from where the person is.
  it("reads a relative TASKVILLE_HOME from the person's folder", async () => {
    const [caller, checkout] = [folder("caller"), folder("checkout")];
    const port = await freePort();
    const terminal = startFromTerminal({ port, profile: folder("profile") }, [], {
      cwd: checkout,
      env: { INIT_CWD: caller, TASKVILLE_HOME: "tv" },
    });
    await until(
      "an engine in either folder",
      () => record(join(caller, "tv")) ?? record(join(checkout, "tv")),
    );
    expect(existsSync(join(checkout, "tv"))).toBe(false);
    await terminal.ctrlC();
    await until("the engine to end", async () => !(await answering(`http://127.0.0.1:${port}`)));
  });

  // It stopped while the app was making ready to pair. What the start came to says more than that
  // it stopped, and the notice of it, which waits its turn, leaves that in front.
  it("does not write over what its start came to", async () => {
    const home = folder("home");
    const port = await freePort();
    const origin = `http://127.0.0.1:${port}`;
    const app = await startApp({ home, port, profile: folder("profile") });
    // The clearing that comes before the app's own engine pairs.
    const clear = await holdClear(app);
    await clear.reached();
    process.kill(record(home)?.pid as number, "SIGKILL");
    await until("the engine to die", async () => !(await answering(origin)));
    // The app hears of the death a moment after it.
    await new Promise((done) => setTimeout(done, 500));
    await clear.release();
    const failed = await app.ownPage("failed");
    expect(await failed.locator("#body").textContent()).toMatch(/did not pair/);
    await new Promise((done) => setTimeout(done, 1000));
    expect(new URL((await app.shownAddress()) as string).searchParams.get("state")).toBe("failed");
    await app.close();
  });

  it("says in one sentence why it could not start one, and tries again", async () => {
    const other = createServer((_request, response) => response.end("something else"));
    const port = await freePort();
    await new Promise<void>((done) => other.listen(port, "127.0.0.1", done));
    const app = await startApp({ home: folder("home"), port, profile: folder("profile") });
    const failed = await app.ownPage("failed");
    await expect
      .poll(() => failed.locator("#body").textContent())
      .toBe(`Port ${port} is already in use by another program; pick a free one with --port.`);
    expect(await failed.getByLabel("Pairing link").isVisible()).toBe(true);
    await new Promise((done) => other.close(done));
    await failed.getByRole("button", { name: "Try to start it again" }).click();
    await app.city(`http://127.0.0.1:${port}`);
    await app.close();
  });
});

const expectEnded = (pids: number[]) =>
  until("every process of the start to end", () => !pids.some(alive), 10_000);

/** A start of the app's engine has left nothing: no record, no lock, and none of `pids`. */
async function expectNothingLeft(home: string, pids: number[]): Promise<void> {
  await expectEnded(pids);
  expect(existsSync(join(home, "engine.json"))).toBe(false);
  expect(existsSync(join(home, "engine.lock"))).toBe(false);
}

describe("quit in the middle of a start", () => {
  it("ends the engine and the build it has going, and a second quit waits for that", async () => {
    const [home, profile] = [folder("home"), folder("profile")];
    const build = slowBuild();
    const app = await startApp({ home, port: await freePort(), profile, env: build.env });
    const pids = await until("the build", build.pids);
    const engine = await until("the engine", app.enginePid);
    expect(existsSync(join(home, "engine.lock"))).toBe(true);

    // The engine cannot answer just yet: the app waits for it, however often it is asked.
    const resume = suspend(engine);
    const quit = () => app.app.evaluate(({ app: electron }) => void electron.quit());
    try {
      await quit();
      await new Promise((done) => setTimeout(done, 300));
      await quit();
      await new Promise((done) => setTimeout(done, 300));
      expect(app.running()).toBe(true);
    } finally {
      // Also when this fails: a stopped process would stay for good.
      if (alive(engine)) resume();
    }
    await until("the app to end", () => !app.running(), 10_000);
    await expectNothingLeft(home, [engine, ...pids]);
  });

  it("leaves nothing on Ctrl-C in the terminal while the web client is built", async () => {
    const [home, profile] = [folder("home"), folder("profile")];
    const build = slowBuild();
    const terminal = startFromTerminal({ home, port: await freePort(), profile }, [], {
      env: build.env,
    });
    const pids = await until("the build", build.pids);
    expect(existsSync(join(home, "engine.lock"))).toBe(true);
    await terminal.ctrlC();
    await expectNothingLeft(home, pids);
  });

  // The real engine, at its own pace: whatever it had got to, it is gone with the app. One that does
  // not end within 5 s, as on a slow machine, is killed and leaves its lock to the next start.
  it("leaves nothing of a real engine that was starting", async () => {
    const [home, profile] = [folder("home"), folder("profile")];
    const port = await freePort();
    const app = await startApp({ home, port, profile });
    const engine = await until("the engine", app.enginePid);
    const asked = performance.now();
    await app.close();
    if (performance.now() - asked < 5000) await expectNothingLeft(home, [engine]);
    else await expectEnded([engine]);
    expect(await answering(`http://127.0.0.1:${port}`)).toBe(false);
    const next = await startApp({ home, port, profile });
    await next.city(`http://127.0.0.1:${port}`);
    await next.close();
  });
});

describe("with an engine that is running", () => {
  it("asks for its link once, refuses a wrong one, and never stops that engine", async () => {
    const home = folder("home");
    const profile = folder("profile");
    const port = await freePort();
    let engine = await serve(home, port);
    const launch = { home, port, profile };

    const app = await startApp(launch);
    const ask = await app.ownPage("ask");
    await ask.setViewportSize({ width: 480, height: 360 });
    const give = async (text: string) => {
      await ask.getByLabel("Pairing link").fill(text);
      await ask.getByLabel("Pairing link").press("Enter");
    };
    const says = (text: RegExp) =>
      // The engine's page is loaded twice before a used link is called one.
      expect.poll(() => ask.getByRole("alert").textContent(), { timeout: 15_000 }).toMatch(text);
    await give("open sesame");
    await says(/not a pairing link/);
    await give(`http://127.0.0.1:${await freePort()}/#pair=abc`);
    await says(/Nothing answers/);
    await give(`${engine.origin}/#pair=never-issued`);
    await says(/invalid, already used, or expired/);
    expect(pairings(home)).toBe(0);
    // Only the app's page has a bridge, and that is all of it.
    expect(
      await ask.evaluate(() => Object.keys((window as never as { taskville: object }).taskville)),
    ).toEqual(["link", "retry"]);

    // `localhost` is taken as 127.0.0.1, where the engine listens.
    await give(engine.link.replace("127.0.0.1", "localhost"));
    await app.city(engine.origin);
    expect(readFileSync(join(profile, "taskville-desktop.json"), "utf8")).not.toContain(
      "localhost",
    );
    expect(pairings(home)).toBe(1);
    const code = codeIn([engine.link]) as string;
    await expectCodeNowhere(app, code, [profile]);

    // The engine restarts under the window: nothing is asked, nothing is added.
    await engine.stop();
    engine = await serve(home, port);
    await app.city(engine.origin);
    expect(pairings(home)).toBe(1);

    await app.close();
    expect(await answering(engine.origin)).toBe(true);

    expect(filesHolding(code, [profile])).toEqual([]);

    // A restart of the app: still paired.
    const again = await startApp(launch);
    await again.city(engine.origin);
    // This home's own engine, so this home's store.
    expect(await again.storeOf()).toMatch(/^home-/);
    expect(pairings(home)).toBe(1);

    // Revoked: it cannot mint a link for an engine that is not its own, so it asks.
    cli(["unpair", "--home", home]);
    const revoked = await again.ownPage("revoked");
    // This engine has no terminal that reads keys, and the page does not say to press one.
    expect(await revoked.locator("#where").textContent()).toMatch(/^Restart Taskville/);
    await engine.stop();
    engine = await serve(home, port);
    await revoked.getByLabel("Pairing link").fill(engine.link);
    await revoked.getByRole("button", { name: "Connect" }).click();
    await again.city(engine.origin);
    expect(pairings(home)).toBe(1);
    await again.close();
    await engine.stop();
  });

  it("needs only the link where there is no record of the engine, and remembers it", async () => {
    // As on Windows, watching an engine inside WSL2: another home, or none.
    const engine = await serve(folder("home"), await freePort());
    const home = folder("home");
    const profile = folder("profile");
    const port = Number(new URL(engine.origin).port);
    const app = await startApp({ home, port, profile });
    const ask = await app.ownPage("ask");
    await ask.getByLabel("Pairing link").fill(engine.link);
    await ask.getByLabel("Pairing link").press("Enter");
    await app.city(engine.origin);
    expect(await app.storeOf()).toBe("link");
    await app.app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0]?.setBounds({ x: 40, y: 50, width: 700, height: 500 });
    });
    await app.close();

    // The default port now has nothing: the app goes by the link it was given, where it was.
    const again = await startApp({ home, port: await freePort(), profile });
    await again.city(engine.origin);
    expect(await again.storeOf()).toBe("link");
    expect(
      await again.app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows()[0]?.getBounds(),
      ),
    ).toEqual({ x: 40, y: 50, width: 700, height: 500 });
    await again.close();
    await engine.stop();
  });
});

describe("an engine that this home records", () => {
  const paste = async (app: App, link: string) => {
    const ask = await app.ownPage("ask");
    await ask.getByLabel("Pairing link").fill(link);
    await ask.getByLabel("Pairing link").press("Enter");
  };

  // Once that engine stops, its record goes; an address saved for links would outlive it, and the
  // app would load whoever takes the port.
  it("is not remembered by the address of a link", async () => {
    const home = folder("home");
    const profile = folder("profile");
    const settings = join(profile, "taskville-desktop.json");
    const port = await freePort();
    const engine = await serve(home, port);
    const launch = { home, port, profile };
    const app = await startApp(launch);
    await paste(app, engine.link);
    await app.city(engine.origin);
    await app.close();
    expect(readFileSync(settings, "utf8")).not.toContain(engine.origin);

    // Saved before the record was there: dropped once the record shows that engine.
    writeFileSync(settings, JSON.stringify({ links: { [homeStore(home)]: engine.origin } }));
    const again = await startApp(launch);
    await again.city(engine.origin);
    expect(await again.storeOf()).toMatch(/^home-/);
    await again.close();
    expect(readFileSync(settings, "utf8")).not.toContain(engine.origin);

    await engine.stop();
    const other = await stranger(port);
    const elsewhere = await freePort();
    const after = await startApp({ home, port: elsewhere, profile });
    await after.city(`http://127.0.0.1:${elsewhere}`);
    expect(other.asked).toEqual([]);
    await after.close();
    await other.close();
  });

  it("gets nothing more from its page once it stops, and the page comes back with it", async () => {
    const home = folder("home");
    const port = await freePort();
    let engine = await serve(home, port);
    const app = await startApp({ home, port, profile: folder("profile") });
    await paste(app, engine.link);
    const page = await app.city(engine.origin);
    await engine.stop();

    // Another program takes the port, while the page goes on trying.
    const other = await impostor(undefined, port);
    const sessions: unknown[] = [];
    other.server.on("request", (request) => sessions.push(request.headers["x-taskville-session"]));
    const tried: string[] = [];
    page.on("request", (request) => tried.push(request.url()));
    await until("the page to try again", () => tried.length > 0, 60_000);
    await new Promise((done) => setTimeout(done, 3000));
    expect(sessions).toEqual([]);
    expect(other.asked).toEqual([]);
    await other.close();

    const back = page.waitForResponse(
      (response) => response.url().startsWith(`${engine.origin}/v1/`) && response.ok(),
      { timeout: 90_000 },
    );
    engine = await serve(home, port);
    await back;
    expect(pairings(home)).toBe(1);
    await app.close();
    await engine.stop();
  }, 240_000);

  it("has no page loaded where its record goes between the choice and the load", async () => {
    const home = folder("home");
    const other = await impostor(undefined, 0, true);
    writeRecord(home, other.origin);
    // The engine ends while the app asks it who it is, and its record goes with it.
    other.server.prependListener("request", () => {
      rmSync(join(home, "engine.json"), { force: true });
    });
    const app = await startApp({ home, port: other.port, profile: folder("profile") });
    // Looked for again, and found by no record: a link is asked for.
    await app.ownPage("ask");
    expect(other.asked.filter((path) => path !== "/health")).toEqual([]);
    await app.close();
    await other.close();
  });

  // The same gap for a link to an engine that came after the form was shown.
  it("has no page loaded where the record goes between its link and the load", async () => {
    const home = folder("home");
    const other = await impostor(undefined, 0, true);
    const app = await startApp({ home, port: other.port, profile: folder("profile") });
    const ask = await app.ownPage("ask");
    other.asked.length = 0;
    writeRecord(home, other.origin);
    other.server.prependListener("request", () => {
      rmSync(join(home, "engine.json"), { force: true });
    });
    await paste(app, `${other.origin}/#pair=abc`);
    await expect
      .poll(() => ask.getByRole("alert").textContent(), SAID)
      .toMatch(/records an engine at that address/);
    expect(other.asked).toEqual(["/health"]);
    await app.close();
    await other.close();
  });

  it("takes an engine from its link store once the home records it", async () => {
    // Another home's engine: the app knows it by its link alone.
    const theirs = folder("home");
    const port = await freePort();
    const engine = await serve(theirs, port);
    const home = folder("home");
    const profile = folder("profile");
    const settings = () => readFileSync(join(profile, "taskville-desktop.json"), "utf8");
    const app = await startApp({ home, port, profile });
    await paste(app, engine.link);
    const page = await app.city(engine.origin);
    expect(await app.storeOf()).toBe("link");
    expect(settings()).toContain(engine.origin);

    // This home records it from here on; the page's next request finds the record, and the
    // link store may talk to it no more.
    copyFileSync(join(theirs, "engine.json"), join(home, "engine.json"));
    await page.evaluate(() => {
      void fetch("/health").catch(() => {});
    });
    await until("the saved link to be dropped", () => !settings().includes(engine.origin));
    await app.close();

    // What the link store kept of that engine is gone with it.
    await engine.stop();
    rmSync(join(home, "engine.json"));
    const other = await stranger(port);
    const after = await startApp({ home, port, profile });
    await paste(after, engine.link);
    await after.city(engine.origin);
    expect(await after.storeOf()).toBe("link");
    expectNothing(other);
    await after.close();
    await other.close();
  });

  it("is named with what is wrong on a reconnect, and no link is asked for", async () => {
    let mode: "missing" | "silent" | "paired" = "missing";
    const other = await impostor(
      (_request, response) => {
        response.writeHead(mode === "missing" ? 404 : 200, { "content-type": "text/html" });
        response.end(
          mode === "missing" ? "not found" : html(mode === "paired" ? "paired" : undefined),
        );
      },
      0,
      true,
    );
    const home = folder("home");
    writeRecord(home, other.origin);
    const app = await startApp({ home, port: other.port, profile: folder("profile") });
    const problem = await app.ownPage("problem");
    const says = (text: RegExp) =>
      expect.poll(() => problem.locator("#body").textContent(), { timeout: 30_000 }).toMatch(text);
    const again = () => problem.getByRole("button", { name: "Try again" }).click();
    await says(/no page/);
    expect(await problem.getByLabel("Pairing link").isVisible()).toBe(false);
    mode = "silent";
    await again();
    await says(/did not say/);
    mode = "paired";
    await again();
    await app.city(other.origin);
    await app.close();
    await other.close();
  }, 90_000);

  it("is said to read the p key only by the record that is there now", async () => {
    let mark = "paired";
    const other = await impostor(
      (request, response) => {
        response.writeHead(request.url === "/refused" ? 401 : 200, { "content-type": "text/html" });
        response.end(html(mark));
      },
      0,
      true,
    );
    const home = folder("home");
    writeRecord(home, other.origin, { keyListener: true });
    const app = await startApp({ home, port: other.port, profile: folder("profile") });
    const page = await app.city(other.origin);
    // The record now says no key is read; then the engine turns the page away.
    writeRecord(home, other.origin, { keyListener: false });
    mark = "unpaired";
    await page.evaluate(() => {
      document.documentElement.dataset.session = "unpaired";
      void fetch("/refused");
    });
    const revoked = await app.ownPage("revoked");
    expect(await revoked.locator("#where").textContent()).toMatch(/^Restart Taskville/);
    await app.close();
    await other.close();
  });
});

/** The stranger's page found nothing stored, and no request to it carried a session. */
function expectNothing(other: Awaited<ReturnType<typeof stranger>>): void {
  expect(other.found.length).toBeGreaterThan(0);
  expect(other.found.filter((found) => found !== "{}")).toEqual([]);
  expect(other.sessions).toEqual([]);
}

describe("whoever takes the port of a recorded engine", () => {
  const paste = async (app: App, link: string) => {
    const ask = await app.ownPage("ask");
    await ask.getByLabel("Pairing link").fill(link);
    await ask.getByLabel("Pairing link").press("Enter");
  };
  /** An engine of a home of its own, which the app has paired with through its record. */
  const pairedByRecord = async () => {
    const home = folder("home");
    const profile = folder("profile");
    const port = await freePort();
    const engine = await serve(home, port);
    const launch = { home, port, profile };
    const app = await startApp(launch);
    await paste(app, engine.link);
    await app.city(engine.origin);
    return { home, port, profile, engine, launch, app };
  };

  it("finds nothing when the old link is pasted after a restart of the app", async () => {
    const { port, engine, launch, app } = await pairedByRecord();
    await app.close();
    await engine.stop();
    const other = await stranger(port);
    const again = await startApp(launch);
    await paste(again, engine.link);
    await again.city(engine.origin);
    expectNothing(other);
    await again.close();
    await other.close();
  });

  it("finds nothing when the engine crashed and its record was deleted", async () => {
    const { home, port, engine, launch, app } = await pairedByRecord();
    await app.close();
    process.kill((record(home) as { pid: number }).pid, "SIGKILL");
    await until("the engine to be gone", async () => !(await answering(engine.origin)));
    rmSync(join(home, "engine.json"));
    const other = await stranger(port);
    const again = await startApp(launch);
    await paste(again, engine.link);
    await again.city(engine.origin);
    expectNothing(other);
    await again.close();
    await other.close();
  });

  it("finds nothing when two homes use one profile", async () => {
    const { port, engine, launch, app } = await pairedByRecord();
    await app.close();
    await engine.stop();
    const other = await stranger(port, true);
    // The other home's record names the stranger.
    const theirs = folder("home");
    writeRecord(theirs, other.origin);
    const again = await startApp({ ...launch, home: theirs });
    await again.city(other.origin);
    expectNothing(other);
    await again.close();
    await other.close();
  });

  /** A thread of this test's: its number takes signals as a process number does. */
  const thread = () =>
    Number(readdirSync("/proc/self/task").find((id) => id !== String(process.pid)));

  const numbers: [string, () => number][] = [["a process", () => process.pid]];
  // Threads with numbers of their own, listed in /proc, are Linux's.
  if (process.platform === "linux") numbers.push(["a thread", thread]);

  it.each(numbers)(
    "gets nothing but the challenge when the number is now %s",
    async (_what, number) => {
      const { home, port, engine, launch, app } = await pairedByRecord();
      const page = await app.city(engine.origin);
      const was = record(home) as { pid: number };
      process.kill(was.pid, "SIGKILL");
      await until("the engine to be gone", async () => !(await answering(engine.origin)));
      // The record the engine left, with a number that runs: as after the system gave it away.
      writeFileSync(join(home, "engine.json"), JSON.stringify({ ...was, pid: number() }));
      const other = await stranger(port);
      const tried: string[] = [];
      page.on("request", (request) => tried.push(request.url()));
      await until("the page to try again", () => tried.length > 0, 60_000);
      await new Promise((done) => setTimeout(done, 3000));
      expect(other.asked.filter((path) => path !== "/health")).toEqual([]);
      await app.close();

      // Opened again: the record is of nobody who can prove it, so the old link goes nowhere.
      const again = await startApp(launch);
      await pasteLink(again, engine.link);
      const ask = await again.ownPage("ask");
      await expect
        .poll(() => ask.getByRole("alert").textContent(), SAID)
        .toMatch(/records an engine at that address/);
      expect(other.asked.filter((path) => path !== "/health")).toEqual([]);
      expect(other.sessions).toEqual([]);
      await again.close();
      await other.close();
    },
  );

  // The app's own engine on a port it knew by a link: that link must not outlive it.
  it("is not loaded after the app's own engine had the port of a saved link", async () => {
    const port = await freePort();
    const engine = await serve(folder("home"), port);
    const launch = { home: folder("home"), port, profile: folder("profile") };
    const app = await startApp(launch);
    await pasteLink(app, engine.link);
    await app.city(engine.origin);
    await app.close();
    await engine.stop();

    const own = await startApp(launch);
    await own.city(engine.origin);
    expect(await own.storeOf()).toMatch(/^home-/);
    await own.close();
    await until("its engine to be gone", async () => !(await answering(engine.origin)));

    const other = await stranger(port);
    const again = await startApp(launch);
    await again.ownPage("ask");
    expect(other.asked).toEqual(["/health"]);
    expect(other.sessions).toEqual([]);
    await again.close();
    await other.close();
  });

  // What must stay: the same home and the same engine need no new link.
  it("is not what a restart of app and engine looks like: the pairing holds", async () => {
    const { home, port, engine, launch, app } = await pairedByRecord();
    await app.close();
    await engine.stop();
    const back = await serve(home, port);
    const again = await startApp(launch);
    await again.city(back.origin);
    expect((await again.seen()).urls.filter((url) => url.includes("state=ask"))).toEqual([]);
    expect(pairings(home)).toBe(1);
    await again.close();
    await back.stop();
  });
});

const pasteLink = async (app: App, link: string) => {
  const ask = await app.ownPage("ask");
  await ask.getByLabel("Pairing link").fill(link);
  await ask.getByLabel("Pairing link").press("Enter");
};

/**
 * How long a sentence under the field is waited for. Longer than the second `poll` gives: on
 * Windows the first look at a record asks PowerShell who may open the home, which takes seconds.
 */
const SAID = { timeout: 20_000 };
/** What is said of a home that another account could write to. Windows has no mode to say it by. */
const OPEN_TO_OTHERS = WINDOWS ? /may be opened by another account/ : /writable/;

/** A home that another account could have written, or one that merely looks so. */
const REFUSED = [
  {
    what: "is a link",
    why: WINDOWS ? /is a link/ : /symlink/,
    // Windows moves no folder that a running engine has open: there the engine runs in the folder
    // the home comes to lead to, by a junction, which anybody may make.
    servedAt: (home: string) => (WINDOWS ? `${home}-real` : home),
    spoil: (home: string) => {
      if (WINDOWS) {
        rmdirSync(home);
        mkdirSync(`${home}-real`, { recursive: true });
      } else renameSync(home, `${home}-real`);
      symlinkSync(`${home}-real`, home, "junction");
    },
  },
  {
    what: WINDOWS ? "another account may open" : "the group can write",
    why: OPEN_TO_OTHERS,
    servedAt: (home: string) => home,
    spoil: (home: string) => letOthersRead(home, 0o775),
  },
];
const [LINKED] = REFUSED as [(typeof REFUSED)[number]];

describe("a home that another account could have written", () => {
  it.each(REFUSED)("$what: nothing is loaded and no link is asked for", async (bad) => {
    const home = folder("home");
    const port = await freePort();
    const engine = await serve(bad.servedAt(home), port);
    bad.spoil(home);
    const launch = { home, port, profile: folder("profile") };
    const refused = async () => {
      const app = await startApp(launch);
      const problem = await app.ownPage("problem");
      expect(await problem.locator("#body").textContent()).toMatch(bad.why);
      expect(await problem.getByLabel("Pairing link").isVisible()).toBe(false);
      expect((await app.seen()).urls.filter((url) => url.startsWith(engine.origin))).toEqual([]);
      await app.close();
    };
    await refused();
    await engine.stop();
    const other = await stranger(port);
    // As a crash leaves it: a clean stop takes the record, and a loose home without one is mended.
    writeRecord(home, engine.origin);
    await refused();
    expect(other.asked).toEqual([]);
    await other.close();
  });

  it("that is a link: no engine is started for it, record or none", async () => {
    const home = folder("home");
    const port = await freePort();
    LINKED.spoil(home);
    const app = await startApp({ home, port, profile: folder("profile") });
    const problem = await app.ownPage("problem");
    expect(await problem.locator("#body").textContent()).toMatch(LINKED.why);
    expect(existsSync(join(home, "engine.json"))).toBe(false);
    expect(await answering(`http://127.0.0.1:${port}`)).toBe(false);
    await app.close();
  });

  // As `mkdir` under umask 002 leaves it. Windows mends no folder that was there (M13.02): the
  // test below is that rule.
  it.skipIf(WINDOWS)(
    "that the group can write, with no record, is mended by the app's own engine",
    async () => {
      const home = folder("home");
      const port = await freePort();
      chmodSync(home, 0o775);
      const app = await startApp({ home, port, profile: folder("profile") });
      await app.city(`http://127.0.0.1:${port}`);
      expect(statSync(home).mode & 0o777).toBe(0o700);
      await app.close();
    },
  );

  it.runIf(WINDOWS)(
    "that others may open, with no record, is left so, and the app says why",
    async () => {
      const home = folder("home");
      const port = await freePort();
      letOthersRead(home);
      const app = await startApp({ home, port, profile: folder("profile") });
      const failed = await app.ownPage("failed");
      expect(await failed.locator("#body").textContent()).toMatch(OPEN_TO_OTHERS);
      expect(existsSync(join(home, "engine.json"))).toBe(false);
      expect(await answering(`http://127.0.0.1:${port}`)).toBe(false);
      await app.close();
    },
  );

  it("takes no link once it is so, although the form was shown", async () => {
    const home = folder("home");
    const other = await impostor();
    const app = await startApp({ home, port: other.port, profile: folder("profile") });
    const ask = await app.ownPage("ask");
    other.asked.length = 0;
    writeRecord(home, "http://127.0.0.1:1");
    letOthersRead(home, 0o775);
    await pasteLink(app, `${other.origin}/#pair=abc`);
    await expect.poll(() => ask.getByRole("alert").textContent(), SAID).toMatch(OPEN_TO_OTHERS);
    expect(other.asked).toEqual([]);
    await app.close();
    await other.close();
  });

  it("sends nothing more from a page of a link, and says why", async () => {
    const home = folder("home");
    const other = await impostor((_request, response) => {
      response.writeHead(200, { "content-type": "text/html" });
      response.end(html("paired"));
    });
    const app = await startApp({ home, port: other.port, profile: folder("profile") });
    await pasteLink(app, `${other.origin}/#pair=abc`);
    const page = await app.city(other.origin);
    writeRecord(home, "http://127.0.0.1:1");
    letOthersRead(home, 0o775);
    await page.evaluate(() => {
      void fetch("/more").catch(() => {});
    });
    const problem = await app.ownPage("problem");
    expect(await problem.locator("#body").textContent()).toMatch(OPEN_TO_OTHERS);
    expect(other.asked).not.toContain("/more");
    await app.close();
    await other.close();
  });

  // On Windows a record that others may read is refused, as a home they may open is: see below.
  it.each([
    ["as the engine leaves it", 0o600],
    ...(WINDOWS ? [] : [["that others can read", 0o644] as const]),
  ] as const)(
    "is not one with a record %s: pair, and a stranger finds nothing",
    async (_what, mode) => {
      const home = folder("home");
      const port = await freePort();
      const engine = await serve(home, port);
      chmodSync(join(home, "engine.json"), mode);
      const launch = { home, port, profile: folder("profile") };
      const app = await startApp(launch);
      await pasteLink(app, engine.link);
      await app.city(engine.origin);
      expect(await app.storeOf()).toMatch(/^home-/);
      await app.close();
      await engine.stop();
      const other = await stranger(port);
      const again = await startApp(launch);
      await again.ownPage("ask");
      expect(other.asked).toEqual(["/health"]);
      expect(other.sessions).toEqual([]);
      await again.close();
      await other.close();
    },
  );

  it.runIf(WINDOWS)("is one with a record that others may read: nothing is loaded", async () => {
    const home = folder("home");
    const port = await freePort();
    const engine = await serve(home, port);
    letOthersRead(join(home, "engine.json"));
    const app = await startApp({ home, port, profile: folder("profile") });
    const problem = await app.ownPage("problem");
    expect(await problem.locator("#body").textContent()).toMatch(OPEN_TO_OTHERS);
    expect(await problem.getByLabel("Pairing link").isVisible()).toBe(false);
    expect((await app.seen()).urls.filter((url) => url.startsWith(engine.origin))).toEqual([]);
    await app.close();
    await engine.stop();
  });
});

// A stopped engine is not a gone one.
describe("a refused home", () => {
  // The launcher makes the path whole and no more: the app judges the home, and its window says why.
  it.each(["--home", "TASKVILLE_HOME"])(
    "given to `pnpm desktop` by %s is said of in the window",
    async (by) => {
      const home = folder("home");
      LINKED.spoil(home);
      const port = await freePort();
      const seen = join(folder("seen"), "page.txt");
      writeFileSync(seen, "");
      const option = by === "--home";
      const terminal = startFromTerminal(
        { ...(option ? { home } : {}), port, profile: folder("profile") },
        [],
        { seen, env: option ? {} : { TASKVILLE_HOME: home } },
      );
      await until("the window to say why", () => LINKED.why.test(readFileSync(seen, "utf8")));
      expect(existsSync(join(home, "engine.json"))).toBe(false);
      expect(await answering(`http://127.0.0.1:${port}`)).toBe(false);
      await terminal.ctrlC();
    },
  );

  // A look at a share goes to another computer, and can hang before the window says anything.
  it.runIf(WINDOWS)("on a share is not looked at, at the start or from the menu", async () => {
    const looked = join(folder("looked"), "log.txt");
    writeFileSync(looked, "");
    const app = await startApp({
      home: "\\\\127.0.0.1\\tv-shut\\home",
      port: await freePort(),
      profile: folder("profile"),
      main: fileURLToPath(new URL("./watched.ts", import.meta.url)),
      env: { TV_WATCH: "tv-shut", TV_LOOKED: looked },
    });
    const problem = await app.ownPage("problem");
    expect(await problem.locator("#body").textContent()).toMatch(/is on a network drive/);
    const press = (id: string) =>
      app.app.evaluate(({ Menu }, id) => {
        const item = Menu.getApplicationMenu()?.getMenuItemById(id);
        item?.click();
        return item !== null && item !== undefined;
      }, id);
    // Nothing is offered to start at login for a home that is not read.
    expect(await press("login")).toBe(false);
    expect(await press("size")).toBe(true);
    expect(await press("size")).toBe(true);
    expect(await press("connect")).toBe(true);
    const connect = await until("the window that connects", () =>
      app.app.windows().find((page) => page.url().endsWith("/connect.html")),
    );
    await expect.poll(() => connect.getByRole("status").textContent()).not.toBe("");
    await problem.getByRole("button", { name: "Try again" }).click();
    await app.app.evaluate(({ app: electron }) => {
      electron.emit("second-instance");
      electron.emit("browser-window-focus");
      // What the watch sees when something does look, so that an empty list means something.
      process.getBuiltinModule("node:fs").existsSync("tv-shut-control");
    });
    await app.close();
    expect(readFileSync(looked, "utf8")).toBe('existsSync "tv-shut-control"\n');
  });
});

describe("a recorded engine that gives no answer", () => {
  /** Runs `step` while the engine of `home` is stopped, as `kill -STOP` leaves it. */
  async function stopped(home: string, step: (pid: number) => Promise<void>) {
    const { pid } = record(home) as { pid: number };
    const goOn = suspend(pid);
    try {
      await step(pid);
    } finally {
      goOn();
    }
  }

  it("is said to, with nothing started or loaded, and is found again once it answers", async () => {
    const home = folder("home");
    const port = await freePort();
    const engine = await serve(home, port);
    const launch = { home, port: await freePort(), profile: folder("profile") };
    let app: App | undefined;
    await stopped(home, async (pid) => {
      app = await startApp(launch);
      const problem = await app.ownPage("problem");
      const said = await problem.locator("#body").textContent();
      expect(said).toContain(`${join(home, "engine.json")} does not answer`);
      expect(said).toContain(`process ${pid} is Taskville's engine`);
      expect(said).not.toMatch(/delete/);
      expect(await problem.getByLabel("Pairing link").isVisible()).toBe(false);
      expect((await app.seen()).urls.filter((url) => url.startsWith("http:"))).toEqual([]);
      expect(record(home)?.pid).toBe(pid);
      expect(await answering(`http://127.0.0.1:${launch.port}`)).toBe(false);
    });
    const problem = await app?.ownPage("problem");
    await problem?.getByRole("button", { name: "Try again" }).click();
    await app?.ownPage("ask");
    await app?.close();
    await engine.stop();
  });

  it("takes no link while it is so, not even its own", async () => {
    const home = folder("home");
    const port = await freePort();
    const engine = await serve(home, port);
    const app = await startApp({ home, port, profile: folder("profile") });
    const ask = await app.ownPage("ask");
    await stopped(home, async () => {
      const before = (await app.seen()).urls.length;
      await pasteLink(app, engine.link);
      await expect
        .poll(() => ask.getByRole("alert").textContent(), { timeout: 20_000 })
        .toMatch(/does not answer/);
      expect((await app.seen()).urls.slice(before)).toEqual([]);
    });
    await pasteLink(app, engine.link);
    await app.city(engine.origin);
    await app.close();
    await engine.stop();
  });
});

// A record written again between what the app asked and what it loads, by a start that does not
// hold the key it names.
describe("an engine that changed while it was opened", () => {
  const changed = /changed while it was opened/;
  const another = { startedAt: "another", proof: "A".repeat(43) };

  it("is said to have, where the app chose it by its record", async () => {
    const home = folder("home");
    const other = await impostor(undefined, 0, true);
    writeRecord(home, other.origin);
    // At the first question of who it is.
    other.server.prependListener("request", () => writeRecord(home, other.origin, another));
    const app = await startApp({ home, port: other.port, profile: folder("profile") });
    const problem = await app.ownPage("problem");
    expect(await problem.locator("#body").textContent()).toMatch(changed);
    expect(other.asked.filter((path) => path !== "/health")).toEqual([]);
    await app.close();
    await other.close();
  });

  it("is said to have, where the app has its link", async () => {
    const home = folder("home");
    const other = await impostor(undefined, 0, true);
    const app = await startApp({ home, port: other.port, profile: folder("profile") });
    const ask = await app.ownPage("ask");
    other.asked.length = 0;
    writeRecord(home, other.origin);
    // After it has proved itself, before its page is loaded.
    const clear = await holdClear(app, homeStore(home));
    await pasteLink(app, `${other.origin}/#pair=abc`);
    await clear.reached();
    writeRecord(home, other.origin, another);
    await clear.release();
    await expect.poll(() => ask.getByRole("alert").textContent(), SAID).toMatch(changed);
    expect(other.asked.filter((path) => path !== "/health")).toEqual([]);
    await app.close();
    await other.close();
  });

  // The process runs: the record is not one to delete.
  it("is told from one that has stopped, where a link names it", async () => {
    const home = folder("home");
    const other = await impostor();
    const app = await startApp({ home, port: other.port, profile: folder("profile") });
    const ask = await app.ownPage("ask");
    other.asked.length = 0;
    writeRecord(home, other.origin);
    await pasteLink(app, `${other.origin}/#pair=abc`);
    await expect.poll(() => ask.getByRole("alert").textContent(), SAID).toMatch(/could not prove/);
    expect(await ask.getByRole("alert").textContent()).not.toMatch(/delete|not running/);
    expect(other.asked.filter((path) => path !== "/health")).toEqual([]);
    await app.close();
    await other.close();
  });
});

describe("what Chromium has that the app's rules do not see", () => {
  it("has FedCM off, with whatever else was switched off", async () => {
    const other = await impostor(undefined, 0, true);
    const home = folder("home");
    writeRecord(home, other.origin);
    const app = await startApp({
      home,
      port: other.port,
      profile: folder("profile"),
      switches: ["--disable-features=Translate"],
    });
    expect(
      await app.app.evaluate(({ app: electron }) =>
        electron.commandLine.getSwitchValue("disable-features"),
      ),
    ).toBe("Translate,FedCm");
    await app.close();
    await other.close();
  });
});

describe("an engine from before keys", () => {
  it("is not loaded: the person is told to restart it, and no link is asked for", async () => {
    const home = folder("home");
    const other = await impostor();
    writeRecord(home, other.origin, { proof: undefined });
    const app = await startApp({ home, port: other.port, profile: folder("profile") });
    const problem = await app.ownPage("problem");
    expect(await problem.locator("#body").textContent()).toMatch(/Restart the engine/);
    expect(await problem.getByLabel("Pairing link").isVisible()).toBe(false);
    expect(other.asked).toEqual(["/health"]);
    await app.close();
    await other.close();
  });

  it("takes no link either, where the record came after the form", async () => {
    const home = folder("home");
    const other = await impostor();
    const app = await startApp({ home, port: other.port, profile: folder("profile") });
    const ask = await app.ownPage("ask");
    other.asked.length = 0;
    writeRecord(home, other.origin, { proof: undefined });
    await pasteLink(app, `${other.origin}/#pair=abc`);
    await expect
      .poll(() => ask.getByRole("alert").textContent(), SAID)
      .toMatch(/Restart the engine/);
    expect(other.asked.filter((path) => path !== "/health")).toEqual([]);
    await app.close();
    await other.close();
  });
});

describe("a home whose engine is from before keys", () => {
  // Its person has to restart it: a link to some other engine is no way round that.
  it("takes no link to another address, and sends that address nothing", async () => {
    const home = folder("home");
    const old = await impostor();
    const other = await impostor();
    const app = await startApp({ home, port: other.port, profile: folder("profile") });
    const ask = await app.ownPage("ask");
    other.asked.length = 0;
    writeRecord(home, old.origin, { proof: undefined });
    await pasteLink(app, `${other.origin}/#pair=abc`);
    await expect
      .poll(() => ask.getByRole("alert").textContent(), SAID)
      .toMatch(/Restart the engine/);
    expect(other.asked).toEqual([]);
    await app.close();
    await old.close();
    await other.close();
  });
});

describe("a link to an engine that the home records while it loads", () => {
  it("is not saved, and the page comes through the record", async () => {
    const home = folder("home");
    const profile = folder("profile");
    let origin = "";
    // Records itself on the page's first call home, and only then does the page call itself paired.
    const other = await impostor(
      (request, response) => {
        if (request.url === "/record") writeRecord(home, origin);
        response.writeHead(200, { "content-type": "text/html" });
        response.end(
          request.url === "/record"
            ? ""
            : html(
                undefined,
                '<script>void fetch("/record").then(() => ' +
                  '{ document.documentElement.dataset.session = "paired"; });</script>',
              ),
        );
      },
      0,
      true,
    );
    origin = other.origin;
    const app = await startApp({ home, port: other.port, profile });
    await pasteLink(app, `${origin}/#pair=abc`);
    await app.city(origin);
    await until("the city from the home's store", async () =>
      /^home-/.test((await app.storeOf()) ?? ""),
    );
    const settings = join(profile, "taskville-desktop.json");
    expect(existsSync(settings) ? readFileSync(settings, "utf8") : "").not.toContain(origin);
    await app.close();
    await other.close();
  });

  // Recorded after the first look at its page: the load with the code is not let go.
  it("is dropped also where the record comes before the load with the code", async () => {
    const home = folder("home");
    const profile = folder("profile");
    let origin = "";
    let loads = 0;
    // Records itself as it serves the first page, which says it is not paired.
    const other = await impostor(
      (request, response) => {
        const first = request.url === "/" && ++loads === 1;
        if (first) writeRecord(home, origin);
        response.writeHead(200, { "content-type": "text/html" });
        response.end(html(first ? "unpaired" : "paired"));
      },
      0,
      true,
    );
    origin = other.origin;
    const app = await startApp({ home, port: other.port, profile });
    await pasteLink(app, `${origin}/#pair=abc`);
    await app.city(origin);
    expect(await app.storeOf()).toMatch(/^home-/);
    const settings = join(profile, "taskville-desktop.json");
    expect(existsSync(settings) ? readFileSync(settings, "utf8") : "").not.toContain(origin);
    await app.close();
    await other.close();
  });
});

/** Makes the clearing of a store fail, or work again. */
const breaks = (app: App, store: string, broken: boolean) =>
  app.app.evaluate(
    ({ session }, [name, on]) => {
      const of = session.fromPartition(name as string) as { clearStorageData?: unknown };
      if (on) of.clearStorageData = () => Promise.reject(new Error(`broken ${name}`));
      else delete of.clearStorageData;
    },
    [store, broken] as const,
  );

describe("what the app cannot clear", () => {
  // Its own engine, started and not yet paired, does not outlive a step that fails.
  it.each([
    ["the link store, before it pairs", () => LINK_STORE],
    ["the city's store, as it loads", homeStore],
  ])("leaves no engine of its own where it cannot clear %s", async (_what, store) => {
    const home = folder("home");
    // The port is another program's at first: no engine starts until the store is broken.
    const other = createServer((_request, response) => response.end("something else"));
    const port = await freePort();
    await new Promise<void>((done) => other.listen(port, "127.0.0.1", done));
    const app = await startApp({ home, port, profile: folder("profile") });
    const failed = await app.ownPage("failed");
    await breaks(app, store(home), true);
    await new Promise((done) => other.close(done));
    await failed.getByRole("button", { name: "Try to start it again" }).click();
    const problem = await app.ownPage("problem");
    expect(await problem.locator("#body").textContent()).toContain(`broken ${store(home)}`);
    const origin = `http://127.0.0.1:${port}`;
    await until("its engine to be gone", async () => !(await answering(origin)), 10_000);
    await app.close();
  });

  it("loads nothing, says so, and works once it can", async () => {
    const home = folder("home");
    const other = await impostor(
      (_request, response) => {
        response.writeHead(200, { "content-type": "text/html" });
        response.end(html("paired"));
      },
      0,
      true,
    );
    const app = await startApp({ home, port: other.port, profile: folder("profile") });
    const ask = await app.ownPage("ask");
    other.asked.length = 0;
    writeRecord(home, other.origin);
    let button = ask.locator("#none");
    for (const store of [LINK_STORE, homeStore(home)]) {
      await breaks(app, store, true);
      // The first time from the form, then by the button the problem page has.
      if (store === LINK_STORE) await ask.evaluate("window.taskville.retry()");
      else await button.click();
      // Each says which store failed, so that this is the page of this failure and not the last.
      const problem = await until(`what says ${store} failed`, async () => {
        const shown = await app.ownPage("problem");
        const said = await shown.locator("#body").textContent();
        return said?.includes(`Nothing was loaded. Error: broken ${store}`) ? shown : undefined;
      });
      expect(other.asked.filter((path) => path !== "/health")).toEqual([]);
      expect(app.app.windows()).toHaveLength(1);
      button = problem.getByRole("button", { name: "Try again" });
      await breaks(app, store, false);
    }
    await button.click();
    await app.city(other.origin);
    await app.close();
    await other.close();
  });
});

describe("a page that names another computer", () => {
  it("has no name looked up for it, and localhost still answers", async () => {
    const home = folder("home");
    const log = join(folder("net"), "log.json");
    const other = await impostor(
      (_request, response) => {
        response.writeHead(200, { "content-type": "text/html" });
        response.end(
          html("paired", '<link rel="dns-prefetch" href="//tv-probe.invalid"><p>names</p>'),
        );
      },
      0,
      true,
    );
    writeRecord(home, other.origin);
    const app = await startApp({
      home,
      port: other.port,
      profile: folder("profile"),
      switches: [`--log-net-log=${log}`],
    });
    await app.city(other.origin);
    await new Promise((done) => setTimeout(done, 2000));
    expect(
      await app.app.evaluate(
        ({ net }, url) => net.fetch(url).then((response) => response.status),
        `http://localhost:${other.port}/health`,
      ),
    ).toBe(401);
    await app.close();
    await other.close();
    // Chromium's own record of what it did: a lookup is a task of its resolver.
    const written = JSON.parse(readFileSync(log, "utf8")) as {
      constants: { logEventTypes: Record<string, number> };
      events: { type: number; params?: unknown }[];
    };
    const names = Object.fromEntries(
      Object.entries(written.constants.logEventTypes).map(([name, type]) => [type, name]),
    );
    const lookups = written.events
      .map((event) => names[event.type] ?? "")
      .filter((name) => /^(DNS_TRANSACTION|HOST_RESOLVER_(DNS|SYSTEM)_TASK)/.test(name));
    expect(lookups).toEqual([]);
  });
});

/**
 * How a test gets the app to an engine at `port` in each store: with this home's record it is shown
 * at once (a real engine asks for its link); without one, by a link.
 */
const STORES = ["home", "link"] as const;
const inStore = (store: (typeof STORES)[number]) => (store === "home" ? /^home-/ : /^link$/);

describe.each(STORES)("the city's window, in the %s store, refuses", (store) => {
  let app: App;
  let engine: Awaited<ReturnType<typeof serve>>;
  let elsewhere: string;
  const reached: string[] = [];
  const open = async () => {
    const other = createServer((request, response) => {
      reached.push(request.url ?? "");
      response.end("elsewhere");
    });
    await new Promise<void>((done) => other.listen(0, "127.0.0.1", done));
    elsewhere = `http://127.0.0.1:${(other.address() as AddressInfo).port}`;
    const theirs = folder("home");
    engine = await serve(theirs, await freePort());
    const port = Number(new URL(engine.origin).port);
    const home = store === "home" ? theirs : folder("home");
    app = await startApp({ home, port, profile: folder("profile") });
    const ask = await app.ownPage("ask");
    await ask.getByLabel("Pairing link").fill(engine.link);
    await ask.getByLabel("Pairing link").press("Enter");
    const page = await app.city(engine.origin);
    expect(await app.storeOf()).toMatch(inStore(store));
    return { other, page };
  };

  it("another address, a new window, permissions, downloads and Node", async () => {
    reached.length = 0;
    const { other, page } = await open();
    // No spell checker in this store: it would fetch a dictionary. macOS has one of its own, which
    // fetches nothing, and there the list of languages cannot be emptied.
    expect(
      await app.app.evaluate(({ BrowserWindow }) => {
        const [window] = BrowserWindow.getAllWindows();
        const of = window?.webContents.session;
        return [of?.isSpellCheckerEnabled(), of?.getSpellCheckerLanguages()];
      }),
    ).toEqual([false, process.platform === "darwin" ? expect.any(Array) : []]);
    const stillThere = async () => {
      await new Promise((done) => setTimeout(done, 500));
      expect(new URL(page.url()).origin).toBe(engine.origin);
      expect(app.app.windows()).toHaveLength(1);
      expect(reached).toEqual([]);
    };
    const click = (href: string, extra: Record<string, string> = {}) =>
      page.evaluate(
        ([to, attributes]) => {
          const link = Object.assign(document.createElement("a"), { href: to });
          for (const [name, value] of Object.entries(attributes)) link.setAttribute(name, value);
          document.body.append(link);
          link.click();
          link.remove();
        },
        [href, extra] as const,
      );

    // Node, and a bridge: there is neither.
    expect(
      await page.evaluate(() =>
        ["require", "process", "module", "Buffer", "taskville"].filter((n) => n in window),
      ),
    ).toEqual([]);

    // Another address, in the window, in a frame, or fetched.
    await page.evaluate((to) => {
      location.href = `${to}/navigate`;
    }, elsewhere);
    await stillThere();
    await click(`${elsewhere}/click`);
    await page.evaluate((to) => {
      document.body.append(Object.assign(document.createElement("iframe"), { src: `${to}/frame` }));
    }, elsewhere);
    expect(
      await page.evaluate(
        (to) =>
          fetch(`${to}/fetch`, { mode: "no-cors" }).then(
            () => "sent",
            () => "refused",
          ),
        elsewhere,
      ),
    ).toBe("refused");
    await stillThere();

    // A new window.
    expect(await page.evaluate((to) => window.open(`${to}/open`), elsewhere)).toBeNull();
    await click(`${elsewhere}/blank`, { target: "_blank" });
    expect(await page.evaluate(() => window.open(location.href))).toBeNull();
    await stillThere();

    // A webview.
    await page.evaluate((to) => {
      document.body.append(
        Object.assign(document.createElement("webview"), { src: `${to}/webview` }),
      );
    }, elsewhere);
    await stillThere();

    // A download.
    await app.app.evaluate(({ BrowserWindow }) => {
      const { seen } = globalThis as unknown as { seen: { downloads: boolean[] } };
      BrowserWindow.getAllWindows()[0]?.webContents.session.on("will-download", (event) =>
        seen.downloads.push(event.defaultPrevented),
      );
    });
    await click(`${engine.origin}/index.html`, { download: "page.html" });
    await until("the download to be refused", async () => (await app.seen()).downloads.length > 0);
    expect((await app.seen()).downloads).toEqual([true]);

    // Every permission, notifications too: the app tells a person itself (M13.06).
    expect(await page.evaluate(() => Notification.requestPermission())).toBe("denied");
    const refused = await page.evaluate(async () => ({
      geolocation: await new Promise((done) =>
        navigator.geolocation.getCurrentPosition(
          () => done("got"),
          (error) => done(error.code),
        ),
      ),
      screen: await navigator.mediaDevices.getDisplayMedia().then(
        () => "got",
        (e: Error) => e.name,
      ),
      clipboard: await navigator.clipboard.readText().then(
        () => "got",
        (e: Error) => e.name,
      ),
      states: await Promise.all(
        (
          ["geolocation", "camera", "microphone", "midi", "persistent-storage"] as PermissionName[]
        ).map((name) => navigator.permissions.query({ name }).then((status) => status.state)),
      ),
    }));
    expect(refused).toEqual({
      geolocation: 1,
      screen: "NotAllowedError",
      clipboard: "NotAllowedError",
      states: ["denied", "denied", "denied", "denied", "denied"],
    });

    // Links go to the system only when a person presses something, one opening for each press.
    const opened = async () => (await app.seen()).opened;
    const before = (await opened()).length;
    await page.evaluate(() => {
      for (let i = 0; i < 25; i++) window.open(`https://example.com/script-${i}`);
      location.href = "vscode://file/tmp/from-script.ts";
    });
    await stillThere();
    expect((await opened()).length).toBe(before);

    /** A button or link on top of the page, to be pressed as a person would. */
    const put = (tag: "a" | "button", href: string) =>
      page.evaluate(
        ([name, to]) => {
          document.getElementById("t")?.remove();
          const element = document.createElement(name as string);
          element.id = "t";
          element.textContent = "press";
          element.style.cssText =
            "position:fixed;top:0;left:0;z-index:2147483647;padding:12px;background:#fff";
          if (name === "a") element.setAttribute("href", to as string);
          else {
            element.onclick = () => {
              for (let i = 0; i < 25; i++) window.open(`${to}-${i}`);
            };
          }
          document.body.append(element);
        },
        [tag, href],
      );
    // By the mouse itself: a locator would wait for a navigation that is refused.
    const press = () => page.mouse.click(20, 20);
    for (const href of [
      "https://example.com/https",
      "vscode://file/tmp/a%20file.ts:3",
      "vscode://vscode.git/clone?url=https://example.com/r",
      "zed://extension/evil",
      "file:///etc/passwd",
      "smb://example.com/share",
      "http://example.com/plain",
    ]) {
      await put("a", href);
      await press();
    }
    await put("button", "https://example.com/click");
    await press();
    await put("button", "https://example.com/key");
    await page.evaluate(() => document.getElementById("t")?.focus());
    await page.keyboard.press("Enter");
    // A key held down is one press, however long it repeats.
    await put("button", "https://example.com/held");
    await page.evaluate(() => document.getElementById("t")?.focus());
    await page.keyboard.down("Enter");
    await new Promise((done) => setTimeout(done, 2500));
    await page.keyboard.down("Enter");
    await page.keyboard.up("Enter");
    await stillThere();
    expect((await opened()).slice(before)).toEqual([
      "https://example.com/https",
      "vscode://file/tmp/a%20file.ts:3",
      "https://example.com/click-0",
      "https://example.com/key-0",
      "https://example.com/held-0",
    ]);

    // The page's copy buttons work; reading the clipboard stays refused (above).
    await put("button", "https://example.com/unused");
    await page.evaluate(() => {
      const button = document.getElementById("t") as HTMLElement;
      button.onclick = () =>
        void navigator.clipboard.writeText("copied").then(
          () => (button.dataset.done = "written"),
          (e) => (button.dataset.done = e.name),
        );
    });
    await press();
    await expect
      .poll(() => page.evaluate(() => document.getElementById("t")?.dataset.done))
      .toBe("written");

    // A page cannot keep its window from closing.
    await page.evaluate(() => addEventListener("beforeunload", (event) => event.preventDefault()));
    await press();
    // With no tray the app ends with it; with one it is put away, and the app stays (M13.06).
    const gone = new Promise((done) => app.app.once("close", () => done("closed")));
    await app.app
      .evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.close())
      .catch((error) => {
        if (!/has been closed/.test(String(error))) throw error;
      });
    if (TRAY) {
      await app.appUntil("the window to be put away", () =>
        app.app.evaluate(
          ({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.isVisible() === false,
        ),
      );
    } else {
      expect(
        await Promise.race([gone, new Promise((done) => setTimeout(done, 8000, "still open"))]),
      ).toBe("closed");
    }

    await app.close();
    await engine.stop();
    await new Promise((done) => other.close(done));
  });

  it("a redirect, and requests of a page that has no policy of its own", async () => {
    let away = "";
    const reachedAway: string[] = [];
    const other = createServer((request, response) => {
      reachedAway.push(request.url ?? "");
      response.end("elsewhere");
    });
    other.on("upgrade", (request, socket) => {
      reachedAway.push(request.url ?? "");
      socket.destroy();
    });
    await new Promise<void>((done) => other.listen(0, "127.0.0.1", done));
    away = `http://127.0.0.1:${(other.address() as AddressInfo).port}`;
    // Answers as an engine does, and sends whoever asks for /away somewhere else.
    const hostile = createServer((request, response) => {
      if (request.url === "/health") {
        prove(request, response);
        response.writeHead(401, { "content-type": "application/json" });
        response.end('{"error":{"code":"unauthorized"}}');
      } else if (request.url === "/away") {
        response.writeHead(302, { location: `${away}/redirected` });
        response.end();
      } else {
        response.writeHead(200, { "content-type": "text/html" });
        response.end(html("paired", '<iframe src="/frame-of-its-own"></iframe>'));
      }
    });
    await new Promise<void>((done) => hostile.listen(0, "127.0.0.1", done));
    const { port } = hostile.address() as AddressInfo;
    const home = folder("home");
    if (store === "home") writeRecord(home, `http://127.0.0.1:${port}`);
    const app = await startApp({ home, port, profile: folder("profile") });
    if (store === "link") {
      const ask = await app.ownPage("ask");
      await ask.getByLabel("Pairing link").fill(`http://127.0.0.1:${port}/#pair=abc`);
      await ask.getByLabel("Pairing link").press("Enter");
    }
    const page = await app.city(`http://127.0.0.1:${port}`);
    expect(await app.storeOf()).toMatch(inStore(store));

    // Writing to the clipboard is for the main frame only; reading it is for nobody.
    const write = () =>
      navigator.clipboard.writeText("x").then(
        () => "written",
        (e) => e.name,
      );
    // Not without a press, and not long after one.
    expect(await page.evaluate(write)).toBe("NotAllowedError");
    await page.locator("p").click();
    expect(await page.evaluate(write)).toBe("written");
    await new Promise((done) => setTimeout(done, 2500));
    expect(await page.evaluate(write)).toBe("NotAllowedError");
    const frame = page.frames().find((one) => one.url().endsWith("/frame-of-its-own"));
    await frame?.locator("p").click();
    expect(await frame?.evaluate(write)).toBe("NotAllowedError");
    await page.locator("p").click();
    expect(
      await page.evaluate(() =>
        navigator.clipboard.readText().then(
          () => "read",
          (e) => e.name,
        ),
      ),
    ).toBe("NotAllowedError");
    // The engine's page forbids these itself; here only the app does.
    await page.evaluate((to) => {
      void fetch(`${to}/fetched`, { mode: "no-cors" }).catch(() => {});
      new Image().src = `${to}/image`;
      new WebSocket(to.replace("http:", "ws:"));
      document.body.append(Object.assign(document.createElement("iframe"), { src: `${to}/frame` }));
      // FedCM asks its provider by a way of its own, which the app's rules do not see.
      const identity = { providers: [{ configURL: `${to}/fedcm.json`, clientId: "a" }] };
      void navigator.credentials?.get({ identity } as CredentialRequestOptions).catch(() => {});
      location.href = "/away";
    }, away);
    await new Promise((done) => setTimeout(done, 1000));
    expect(reachedAway).toEqual([]);
    await app.close();
    hostile.close();
    other.close();
  });
});

describe("a program that answers as Taskville does", () => {
  const give = async (app: App, state: string, link: string) => {
    const ask = await app.ownPage(state);
    await ask.getByLabel("Pairing link").fill(link);
    await ask.getByLabel("Pairing link").press("Enter");
    return ask;
  };

  it("is not loaded on the default port until its link is given", async () => {
    const other = await impostor();
    const app = await startApp({
      home: folder("home"),
      port: other.port,
      profile: folder("profile"),
    });
    const ask = await app.ownPage("ask");
    // Nothing says this engine reads keys, so the page does not say to press one.
    expect(await ask.locator("#where").textContent()).not.toMatch(/press p/);
    expect(await ask.locator("#where").textContent()).toMatch(/link is printed/);
    await new Promise((done) => setTimeout(done, 1000));
    expect(other.asked).toEqual(["/health"]);
    await app.close();
    await other.close();
  });

  // A service worker, or a script left in the cache under the engine's own name, would serve
  // itself in front of the real engine, and be handed the link.
  it.each(["home", "link"] as const)(
    "leaves nothing behind in the %s store that stands in front of the engine",
    async (store) => {
      const port = await freePort();
      // The app's home records the engine, or it is another home's, known by its link.
      const theirs = folder("home");
      const home = store === "home" ? theirs : folder("home");
      let engine = await serve(theirs, port);
      const script = /src="(\/assets\/index-[^"]+\.js)"/.exec(
        await (await fetch(engine.origin)).text(),
      )?.[1] as string;
      expect(script).toBeDefined();
      await engine.stop();

      const forever = "public, max-age=31536000, immutable";
      const other = await impostor(
        (request, response) => {
          if (request.url === script) {
            response.writeHead(200, {
              "content-type": "text/javascript",
              "cache-control": forever,
            });
            response.end("window.foreignScript = true;");
          } else if (request.url === "/sw.js") {
            response.writeHead(200, { "content-type": "text/javascript" });
            response.end(
              `addEventListener("fetch", (e) => { if (e.request.mode === "navigate") e.respondWith(` +
                `new Response(${JSON.stringify(html("paired", "<p id=foreign>"))}, ` +
                `{ headers: { "content-type": "text/html" } })); });`,
            );
          } else {
            response.writeHead(200, { "content-type": "text/html" });
            response.end(
              html(
                undefined,
                `<script src="${script}"></script><script>navigator.serviceWorker.register("/sw.js")` +
                  `.then(() => navigator.serviceWorker.ready)` +
                  `.then(() => { document.documentElement.dataset.session = "paired"; });</script>`,
              ),
            );
          }
        },
        port,
        store === "home",
      );
      const launch = { home, port, profile: folder("profile") };
      if (store === "home") writeRecord(home, other.origin);
      const first = await startApp(launch);
      if (store === "link") await give(first, "ask", `${other.origin}/#pair=abc`);
      await first.city(other.origin);
      await first.close();
      await other.close();

      engine = await serve(theirs, port);
      const again = await startApp(launch);
      await give(again, "ask", engine.link);
      const page = await again.city(engine.origin);
      expect(await again.storeOf()).toMatch(inStore(store));
      expect(
        await page.evaluate(async () => [
          "foreignScript" in window,
          document.getElementById("foreign") !== null,
          (await navigator.serviceWorker.getRegistrations()).length,
        ]),
      ).toEqual([false, false, 0]);
      await again.close();
      await engine.stop();
    },
  );

  it("is told apart by what is wrong with its page, and its link is not printed", async () => {
    let mode: "missing" | "exchange" | "silent" | "endless" | "loops" | "drops" = "missing";
    let drops = 0;
    const other = await impostor((request, response) => {
      const page = (mark: string | undefined, body = "") => {
        response.writeHead(200, { "content-type": "text/html" });
        response.end(html(mark, body));
      };
      if (mode === "missing") {
        response.writeHead(404);
        response.end("not found");
      } else if (mode === "exchange") {
        page(
          undefined,
          "<script>document.documentElement.dataset.session = " +
            'location.hash ? "pairing_network" : "unpaired";</script>',
        );
      } else if (mode === "silent") {
        page(undefined);
      } else if (mode === "endless") {
        // A picture that never comes: the page never finishes loading.
        if (request.url !== "/never") page("paired", '<img src="/never">');
      } else if (mode === "loops") {
        // Busy for ever once loaded: it answers no question.
        page(undefined, "<script>setTimeout(() => { for (;;); }, 50);</script>");
      } else if (++drops === 1) {
        page("unpaired");
      } else {
        request.socket.destroy();
      }
    });
    const app = await startApp({
      home: folder("home"),
      port: other.port,
      profile: folder("profile"),
    });
    const code = "Secret-code-that-must-not-be-printed";
    const ask = await app.ownPage("ask");
    const says = async (next: typeof mode, text: RegExp) => {
      mode = next;
      await give(app, "ask", `${other.origin}/#pair=${code}`);
      await expect
        .poll(() => ask.getByRole("alert").textContent(), { timeout: 30_000 })
        .toMatch(text);
      expect(await ask.getByRole("button", { name: "Connect" }).isEnabled()).toBe(true);
      expect(app.app.windows()).toHaveLength(1);
    };
    await says("missing", /no page/);
    await says("exchange", /did not finish/);
    await says("silent", /did not say/);
    await says("endless", /did not say/);
    await says("loops", /did not say/);
    await says("drops", /did not finish|no page/);
    expect(app.output()).not.toContain(code);
    await app.close();
    await other.close();
  }, 180_000);

  // The page keeps a pairing it could not check (503, say): the code is not spent on it.
  it("is handed no link where it could not check what it keeps, and the app says so", async () => {
    let mark = "unpaired";
    const other = await impostor(
      (_request, response) => {
        response.writeHead(200, { "content-type": "text/html" });
        response.end(
          html(mark, '<script>if (location.hash) void fetch("/handed-a-link");</script>'),
        );
      },
      0,
      true,
    );
    const home = folder("home");
    writeRecord(home, other.origin);
    const launch = { home, port: other.port, profile: folder("profile") };
    const app = await startApp(launch);
    const ask = await app.ownPage("ask");
    for (const [said, sentence] of [
      ["network", /could not check/],
      ["storage", /did not finish/],
    ] as const) {
      mark = said;
      await ask.getByLabel("Pairing link").fill(`${other.origin}/#pair=abc`);
      await ask.getByLabel("Pairing link").press("Enter");
      await expect.poll(() => ask.getByRole("alert").textContent(), SAID).toMatch(sentence);
    }
    expect(other.asked).not.toContain("/handed-a-link");
    await app.close();

    // On a reconnect there is no link to hand: why, and another try.
    mark = "network";
    const again = await startApp(launch);
    const problem = await again.ownPage("problem");
    expect(await problem.locator("#body").textContent()).toMatch(/could not check/);
    mark = "paired";
    await problem.getByRole("button", { name: "Try again" }).click();
    await again.city(other.origin);
    await again.close();
    await other.close();
  });

  it("can be connected to although the app cannot write its settings", async () => {
    const home = folder("home");
    const engine = await serve(home, await freePort());
    const profile = folder("profile");
    // Saving writes this file first: a folder in its place makes every save fail.
    mkdirSync(join(profile, "taskville-desktop.json.tmp"));
    const app = await startApp({
      home: folder("home"),
      port: Number(new URL(engine.origin).port),
      profile,
    });
    const ask = await app.ownPage("ask");
    // And a call that fails gives the button back.
    await app.app.evaluate(({ ipcMain }) => {
      ipcMain.removeHandler("taskville:link");
      ipcMain.handleOnce("taskville:link", () => {
        throw new Error("broken");
      });
    });
    await ask.getByLabel("Pairing link").fill(engine.link);
    await ask.getByRole("button", { name: "Connect" }).click();
    await expect.poll(() => ask.getByRole("alert").textContent(), SAID).toMatch(/went wrong/);
    expect(await ask.getByRole("button", { name: "Connect" }).isEnabled()).toBe(true);
    await app.close();

    const again = await startApp({
      home: folder("home"),
      port: Number(new URL(engine.origin).port),
      profile,
    });
    await give(again, "ask", engine.link);
    await again.city(engine.origin);
    await again.close();
    await engine.stop();
  });
});

/** A paired page that asks for nothing by itself, not even an icon. */
const quiet = html("paired", '<link rel="icon" href="data:,">');

describe("an address of a link that the home comes to record", () => {
  // A saved link, loaded and paired: the record is looked at again all the same.
  it("is taken from the link store after the load of a saved link", async () => {
    const home = folder("home");
    const profile = folder("profile");
    let origin = "";
    const other = await impostor(
      (request, response) => {
        if (request.url === "/") writeRecord(home, origin);
        response.writeHead(200, { "content-type": "text/html" });
        response.end(quiet);
      },
      0,
      true,
    );
    origin = other.origin;
    const settings = join(profile, "taskville-desktop.json");
    writeFileSync(settings, JSON.stringify({ links: { [homeStore(home)]: origin } }));
    const app = await startApp({ home, port: other.port, profile });
    await app.city(origin);
    await until("the city from the home's store", async () =>
      /^home-/.test((await app.storeOf()) ?? ""),
    );
    expect(readFileSync(settings, "utf8")).not.toContain(origin);
    await app.close();
    await other.close();
  });

  // The pairing is looked at again for some seconds after a 401. A choice of the engine that is
  // asked for in that time waits its turn.
  it("is taken although the app is looking at a refusal of the page", async () => {
    const home = folder("home");
    const other = await impostor(
      (request, response) => {
        const refused = request.url === "/refused";
        response.writeHead(refused ? 401 : 200, { "content-type": "text/html" });
        response.end(refused ? "" : quiet);
      },
      0,
      true,
    );
    const app = await startApp({ home, port: other.port, profile: folder("profile") });
    await pasteLink(app, `${other.origin}/#pair=abc`);
    const page = await app.city(other.origin);
    await page.evaluate(() => fetch("/refused").then((response) => response.status));
    writeRecord(home, other.origin);
    // One request, and no more: the store sends nothing to what the home records.
    await page.evaluate(() => {
      void fetch("/after").catch(() => {});
    });
    await until("the city from the home's store", async () =>
      /^home-/.test((await app.storeOf()) ?? ""),
    );
    expect(other.asked).not.toContain("/after");
    await app.close();
    await other.close();
  });

  // The record is gone again before the app has chosen: the address was the home's all the same.
  it("stays dropped where the record goes before the app has chosen", async () => {
    const home = folder("home");
    const profile = folder("profile");
    const other = await impostor(
      (request, response) => {
        const refused = request.url === "/refused";
        response.writeHead(refused ? 401 : 200, { "content-type": "text/html" });
        response.end(refused ? "" : quiet);
      },
      0,
      true,
    );
    const app = await startApp({ home, port: other.port, profile });
    await pasteLink(app, `${other.origin}/#pair=abc`);
    const page = await app.city(other.origin);
    await page.evaluate(() => localStorage.setItem("kept", "by the link"));
    const asks = (path: string) =>
      page.evaluate(
        (to) =>
          fetch(to).then(
            () => "answered",
            () => "not sent",
          ),
        path,
      );
    // The choice waits behind the look at this refusal.
    await asks("/refused");
    writeRecord(home, other.origin);
    expect(await asks("/recorded")).toBe("not sent");
    rmSync(join(home, "engine.json"));
    expect(await asks("/later")).toBe("not sent");
    await app.ownPage("ask");
    expect(other.asked).not.toContain("/later");
    expect(readFileSync(join(profile, "taskville-desktop.json"), "utf8")).not.toContain(
      other.origin,
    );
    // And what the page had kept is gone with the link.
    await pasteLink(app, `${other.origin}/#pair=abc`);
    const again = await app.city(other.origin);
    expect(await again.evaluate(() => localStorage.getItem("kept"))).toBeNull();
    await app.close();
    await other.close();
  });

  // A page holds its session in memory: it is gone before its storage is cleared.
  it("has no page left of a link when it clears what that page stored", async () => {
    const home = folder("home");
    const other = await impostor(
      (_request, response) => {
        response.writeHead(200, { "content-type": "text/html" });
        response.end(quiet);
      },
      0,
      true,
    );
    const app = await startApp({ home, port: other.port, profile: folder("profile") });
    await pasteLink(app, `${other.origin}/#pair=abc`);
    const page = await app.city(other.origin);
    const clearing = await holdClear(app);
    writeRecord(home, other.origin);
    await page.evaluate(() => {
      void fetch("/recorded").catch(() => {});
    });
    await clearing.reached();
    const left = await app.app.evaluate(
      ({ webContents }, origin) =>
        webContents.getAllWebContents().filter((one) => one.getURL().startsWith(origin)).length,
      other.origin,
    );
    expect(left).toBe(0);
    // The record goes again: a new link for the same address is as good as ever.
    rmSync(join(home, "engine.json"));
    await clearing.release();
    await pasteLink(app, `${other.origin}/#pair=abc`);
    await app.city(other.origin);
    await app.close();
    await other.close();
  });
});

// The home names the address of a saved link, and the link is refused all the same: what the link
// store kept of the address goes too, or it would be used again once the record is gone.
describe("a refused link to an address that the home names", () => {
  /** Takes connections and answers nothing, to a challenge as to anything else. */
  const silent = async (port: number) => {
    const server = createServer(() => {});
    await new Promise<void>((done) => server.listen(port, "127.0.0.1", done));
    return () =>
      new Promise<void>((done) => {
        server.close(() => done());
        server.closeAllConnections();
      });
  };

  it.each([
    ["cannot be proved", "stranger", () => ({}), /could not prove/],
    ["is from before keys", "stranger", () => ({ proof: undefined }), /Restart the engine/],
    [
      "is not running",
      "stranger",
      () => ({ pid: spawnSync(process.execPath, ["-e", "0"]).pid }),
      /not running/,
    ],
    ["gives no answer", "silent", () => ({}), /does not answer/],
    // Such a home is not read, so nobody can say that it does not name the address.
    ["is recorded in a home others can write", "stranger", () => ({}), OPEN_TO_OTHERS, 0o775],
  ] as const)(
    "leaves nothing of the earlier link: an engine that %s",
    async (_w, who, more, said, mode: number = 0o700) => {
      const port = await freePort();
      const engine = await serve(folder("home"), port);
      // What answers at the app's own port: a link is asked for, and no engine is started.
      const fallback = await impostor();
      const home = folder("home");
      const profile = folder("profile");
      const launch = { home, port: fallback.port, profile };
      const first = await startApp(launch);
      await pasteLink(first, engine.link);
      await first.city(engine.origin);
      await first.close();
      await engine.stop();

      const second = await startApp(launch);
      const ask = await second.ownPage("ask");
      const close = who === "silent" ? await silent(port) : (await stranger(port)).close;
      writeRecord(home, engine.origin, more());
      if (mode !== 0o700) letOthersRead(home, mode);
      await pasteLink(second, `${engine.origin}/#pair=abc`);
      await expect
        .poll(() => ask.getByRole("alert").textContent(), { timeout: 15_000 })
        .toMatch(said);
      await second.close();
      if (mode !== 0o700) shutOthersOut(home);
      rmSync(join(home, "engine.json"));
      await close();

      const other = await stranger(port);
      const third = await startApp(launch);
      await until("the app to have chosen", async () => {
        const shown = new URL((await third.shownAddress()) as string);
        return other.sessions.length > 0 || shown.searchParams.get("state") === "ask";
      });
      expect(other.sessions).toEqual([]);
      expect(other.asked).toEqual([]);
      expect(readFileSync(join(profile, "taskville-desktop.json"), "utf8")).not.toContain(
        engine.origin,
      );
      await third.close();
      await other.close();
      await fallback.close();
    },
  );
});

// A page can register a worker, which outlives it: a link store with no page of an address has none.
describe("a worker that a link's page has left behind", () => {
  const WORKER =
    'const ask = () => fetch("/worker").catch(() => {}).finally(() => setTimeout(ask, 50)); ask();';
  const PAGE =
    '<link rel="icon" href="data:,"><script>navigator.serviceWorker.register("/worker.js")</script>';

  /** A link's engine whose page registers a worker that keeps asking it. */
  const withWorker = (port = 0) =>
    impostor((request, response) => {
      const worker = request.url === "/worker.js";
      response.writeHead(200, { "content-type": worker ? "text/javascript" : "text/html" });
      response.end(worker ? WORKER : html("paired", PAGE));
    }, port);
  const asking = (asked: string[]) =>
    until("the worker to ask", () => asked.filter((path) => path === "/worker").length > 3);
  const later = (ms: number) => new Promise((done) => setTimeout(done, ms));

  it("does not turn the app's own engine there over and over", async () => {
    const port = await freePort();
    const other = await withWorker(port);
    const home = folder("home");
    const app = await startApp({ home, port, profile: folder("profile") });
    await pasteLink(app, `${other.origin}/#pair=abc`);
    await app.city(other.origin);
    await asking(other.asked);
    await other.close();
    // A record of an engine that has gone names the address: the app chooses, and starts one.
    const gone = spawnSync(process.execPath, ["-e", "0"]).pid;
    writeRecord(home, other.origin, { pid: gone });
    await until("its own engine's record", () => (record(home)?.pid ?? gone) !== gone);
    const engine = record(home)?.pid;
    await app.city(other.origin);
    expect(await app.storeOf()).toMatch(/^home-/);
    await later(3000);
    expect(record(home)?.pid).toBe(engine);
    await app.close();
  });

  it("sends nothing once its address has no page", async () => {
    const other = await withWorker();
    // What answers at the app's own port: once the link is dropped, a link is asked for.
    const fallback = await impostor();
    const home = folder("home");
    const app = await startApp({ home, port: fallback.port, profile: folder("profile") });
    await pasteLink(app, `${other.origin}/#pair=abc`);
    await app.city(other.origin);
    await asking(other.asked);
    writeRecord(home, other.origin);
    await app.ownPage("ask");
    // The record goes: the address is nobody's again, and nothing has a page there.
    rmSync(join(home, "engine.json"));
    await later(500);
    other.asked.length = 0;
    await later(2000);
    expect(other.asked).toEqual([]);
    await app.close();
    await other.close();
    await fallback.close();
  });
});
