import { mkdirSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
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
  record,
  serve,
  startAgain,
  startApp,
  startFromTerminal,
  until,
} from "./harness.ts";

afterAll(cleanUp);

type App = Awaited<ReturnType<typeof startApp>>;

/** The code of a link the app has loaded, and every place it must not be. */
async function expectCodeNowhere(app: App, code: string, dirs: string[]): Promise<void> {
  const { titles } = await app.seen();
  expect(titles.filter((title) => title.includes(code))).toEqual([]);
  expect(app.output()).not.toContain(code);
  expect(processList()).not.toContain(code);
  expect(filesHolding(code, ...dirs)).toEqual([]);
}

const codeIn = (urls: string[]) => urls.map((url) => /#pair=([\w-]+)/.exec(url)?.[1]).find(Boolean);

describe("with no engine running", () => {
  it("starts one, pairs once, keeps the link to itself and ends it with itself", async () => {
    const home = folder("home");
    const profile = folder("profile");
    const port = await freePort();
    const origin = `http://127.0.0.1:${port}`;

    const netLog = join(folder("net"), "log.json");
    const first = await startApp({
      home,
      port,
      profile,
      switches: [`--log-net-log=${netLog}`],
    });
    await first.city(origin);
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
    // Nothing but this computer was asked for anything: no dictionary, no other host.
    const hosts = [...readFileSync(netLog, "utf8").matchAll(/"url":"[a-z]+:\/\/([^/:"]+)/g)];
    expect([...new Set(hosts.map((found) => found[1]))]).toEqual(["127.0.0.1"]);

    // A restart of the app: a new engine, the same pairing, no second one.
    const again = await startApp({ home, port, profile });
    await again.city(origin);
    expect(pairings(home)).toBe(1);

    // Even an app that is killed takes its engine with it.
    const engine = record(home)?.pid as number;
    again.app.process().kill("SIGKILL");
    await until("the engine to die", async () => !(await answering(origin)));
    expect(() => process.kill(engine, 0)).toThrow();
  });

  it("ends cleanly on Ctrl-C in the terminal it was started from", async () => {
    const home = folder("home");
    const port = await freePort();
    const terminal = startFromTerminal({ home, port, profile: folder("profile") });
    await until("the app to pair", () => pairings(home) === 1);
    await new Promise((done) => setTimeout(done, 1000));
    expect(record(home)).toBeDefined();
    await terminal.ctrlC();
    await until("the engine to end", async () => !(await answering(`http://127.0.0.1:${port}`)));
    await until("its record to go", () => record(home) === undefined, 5000);
  });

  it("says in one sentence why it could not start one, and tries again", async () => {
    const other = createServer((_request, response) => response.end("something else"));
    await new Promise<void>((done) => other.listen(0, "127.0.0.1", done));
    const { port } = other.address() as AddressInfo;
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
      expect.poll(() => ask.getByRole("alert").textContent()).toMatch(text);
    await give("open sesame");
    await says(/not a pairing link/);
    await give(`http://127.0.0.1:${await freePort()}/#pair=abc`);
    await says(/Nothing answers/);
    await give(`${engine.origin}/#pair=never-issued`);
    await says(/not accepted/);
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

    // A restart of the app: still paired.
    const again = await startApp(launch);
    await again.city(engine.origin);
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
    await app.app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0]?.setBounds({ x: 40, y: 50, width: 700, height: 500 });
    });
    await app.close();

    // The default port now has nothing: the app goes by the link it was given, where it was.
    const again = await startApp({ home, port: await freePort(), profile });
    await again.city(engine.origin);
    expect(
      await again.app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows()[0]?.getBounds(),
      ),
    ).toEqual({ x: 40, y: 50, width: 700, height: 500 });
    await again.close();
    await engine.stop();
  });
});

describe("the city's window refuses", () => {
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
    const home = folder("home");
    engine = await serve(home, await freePort());
    const port = Number(new URL(engine.origin).port);
    app = await startApp({ home, port, profile: folder("profile") });
    const ask = await app.ownPage("ask");
    await ask.getByLabel("Pairing link").fill(engine.link);
    await ask.getByLabel("Pairing link").press("Enter");
    return { other, page: await app.city(engine.origin) };
  };

  it("another address, a new window, permissions, downloads and Node", async () => {
    const { other, page } = await open();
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
    await app.app.evaluate(({ session }) => {
      const { seen } = globalThis as unknown as { seen: { downloads: boolean[] } };
      session.defaultSession.on("will-download", (event) =>
        seen.downloads.push(event.defaultPrevented),
      );
    });
    await click(`${engine.origin}/index.html`, { download: "page.html" });
    await until("the download to be refused", async () => (await app.seen()).downloads.length > 0);
    expect((await app.seen()).downloads).toEqual([true]);

    // Every permission but notifications.
    expect(await page.evaluate(() => Notification.requestPermission())).toBe("granted");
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
    await stillThere();
    expect((await opened()).slice(before)).toEqual([
      "https://example.com/https",
      "vscode://file/tmp/a%20file.ts:3",
      "https://example.com/click-0",
      "https://example.com/key-0",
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
    const gone = new Promise((done) => app.app.once("close", () => done("closed")));
    await app.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.close());
    expect(
      await Promise.race([gone, new Promise((done) => setTimeout(done, 8000, "still open"))]),
    ).toBe("closed");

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
    const app = await startApp({ home: folder("home"), port, profile: folder("profile") });
    const ask = await app.ownPage("ask");
    await ask.getByLabel("Pairing link").fill(`http://127.0.0.1:${port}/#pair=abc`);
    await ask.getByLabel("Pairing link").press("Enter");
    const page = await app.city(`http://127.0.0.1:${port}`);

    // Writing to the clipboard is for the main frame only; reading it is for nobody.
    const write = () =>
      navigator.clipboard.writeText("x").then(
        () => "written",
        (e) => e.name,
      );
    await page.locator("p").click();
    expect(await page.evaluate(write)).toBe("written");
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
    await app.ownPage("ask");
    await new Promise((done) => setTimeout(done, 1000));
    expect(other.asked).toEqual(["/health"]);
    await app.close();
    await other.close();
  });

  // A service worker, or a script left in the cache under the engine's own name, would serve
  // itself in front of the real engine, and be handed the link.
  it("leaves nothing behind that stands in front of the engine", async () => {
    const home = folder("home");
    const port = await freePort();
    let engine = await serve(home, port);
    const script = /src="(\/assets\/index-[^"]+\.js)"/.exec(
      await (await fetch(engine.origin)).text(),
    )?.[1] as string;
    expect(script).toBeDefined();
    await engine.stop();

    const forever = "public, max-age=31536000, immutable";
    const other = await impostor((request, response) => {
      if (request.url === script) {
        response.writeHead(200, { "content-type": "text/javascript", "cache-control": forever });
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
    }, port);
    const launch = { home: folder("home"), port, profile: folder("profile") };
    const first = await startApp(launch);
    await give(first, "ask", `${other.origin}/#pair=abc`);
    await first.city(other.origin);
    await first.close();
    await other.close();

    engine = await serve(home, port);
    const again = await startApp(launch);
    await give(again, "ask", engine.link);
    const page = await again.city(engine.origin);
    expect(
      await page.evaluate(async () => [
        "foreignScript" in window,
        document.getElementById("foreign") !== null,
        (await navigator.serviceWorker.getRegistrations()).length,
      ]),
    ).toEqual([false, false, 0]);
    await again.close();
    await engine.stop();
  });

  it("is told apart by what is wrong with its page, and its link is not printed", async () => {
    let mode: "missing" | "exchange" | "silent" | "endless" | "drops" = "missing";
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
    await says("drops", /did not finish|no page/);
    expect(app.output()).not.toContain(code);
    await app.close();
    await other.close();
  }, 120_000);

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
    await expect.poll(() => ask.getByRole("alert").textContent()).toMatch(/went wrong/);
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
