// The process that draws a window dies (M13.16): Chromium ends it, or the system does for want of
// memory. The real app, with that process killed at each moment that matters.
import { existsSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { homeStore } from "../src/rules/record.ts";
import {
  alive,
  cleanUp,
  folder,
  freePort,
  html,
  impostor,
  pairings,
  record,
  startApp,
  suspend,
  until,
  writeRecord,
} from "./harness.ts";

/** Servers that a test left open because it failed. */
const servers: Server[] = [];
afterAll(async () => {
  for (const server of servers) server.close();
  await cleanUp();
});

type App = Awaited<ReturnType<typeof startApp>>;

/** Kills the process behind the window that a person sees. */
const kill = (app: App) =>
  app.app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()
      .find((window) => window.isVisible())
      ?.webContents.forcefullyCrashRenderer();
  });

/** From now on kills the process of a window that `event` tells of an address with `part`. */
const killAt = (
  app: App,
  event: "did-start-navigation" | "did-navigate" | "did-finish-load",
  part: string,
  most: number,
) =>
  app.app.evaluate(
    ({ app: electron, BrowserWindow }, asked) => {
      const kills = { left: asked.most, done: 0 };
      Object.assign(globalThis, { kills });
      const watch = (contents: Electron.WebContents) => {
        const look = (at: string) => {
          if (!at.includes(asked.part) || kills.left <= 0) return;
          kills.left--;
          kills.done++;
          contents.forcefullyCrashRenderer();
        };
        if (asked.event === "did-finish-load") {
          contents.on("did-finish-load", () => look(contents.getURL()));
        } else if (asked.event === "did-navigate") {
          contents.on("did-navigate", (_event, address) => look(address));
        } else contents.on("did-start-navigation", (details) => look(details.url));
      };
      electron.on("web-contents-created", (_event, contents) => watch(contents));
      for (const window of BrowserWindow.getAllWindows()) watch(window.webContents);
    },
    { event, part, most },
  );
type Kills = { kills: { left: number; done: number } };
const kills = (app: App) => app.app.evaluate(() => (globalThis as never as Kills).kills.done);
const noMore = (app: App) =>
  app.app.evaluate(() => {
    (globalThis as never as Kills).kills.left = 0;
  });

/** The system's boxes are stood in for: without a screen there are none. */
const noBoxes = (app: App) =>
  app.app.evaluate(({ dialog }) => {
    const boxes: string[] = [];
    Object.assign(globalThis, { boxes });
    dialog.showMessageBox = (async (box: Electron.MessageBoxOptions) => {
      boxes.push(box.message);
      return { response: 0, checkboxChecked: false };
    }) as typeof dialog.showMessageBox;
  });
const boxes = (app: App) =>
  app.app.evaluate(() => (globalThis as never as { boxes: string[] }).boxes);

/** An app whose engine cannot start, since something else has its port. */
async function failedApp() {
  const other = createServer((_request, response) => response.end("something else"));
  servers.push(other);
  const port = await freePort();
  await new Promise<void>((done) => other.listen(port, "127.0.0.1", done));
  const app = await startApp({ home: folder("home"), port, profile: folder("profile") });
  const page = await app.ownPage("failed");
  const free = () => new Promise((done) => other.close(done));
  return { app, page, port, free };
}

/** An app with the city of an engine of its own. */
async function cityApp() {
  const home = folder("home");
  const port = await freePort();
  const app = await startApp({ home, port, profile: folder("profile") });
  const origin = `http://127.0.0.1:${port}`;
  return { app, home, origin, page: await app.city(origin) };
}

describe("the process behind a window dies", () => {
  it("the app's own page comes back, says the same, and its button works", async () => {
    const { app, page, port, free } = await failedApp();
    const said = await page.locator("#body").textContent();
    await kill(app);
    const again = await until("the page to come back", async () => {
      const now = await app.ownPage("failed");
      return now === page ? undefined : now;
    });
    expect(await again.locator("#body").textContent()).toBe(said);
    await free();
    await again.getByRole("button", { name: "Try to start it again" }).click();
    await app.city(`http://127.0.0.1:${port}`);
    await app.close();
  });

  it("the app's own page, each time it comes back: a box says so, once", async () => {
    const { app, free } = await failedApp();
    await noBoxes(app);
    await killAt(app, "did-navigate", "state=failed", 1000);
    await kill(app);
    await until("the box", async () => (await boxes(app)).length > 0);
    await new Promise((done) => setTimeout(done, 1000));
    expect(await boxes(app)).toEqual([
      "Taskville's window stopped working several times in a row.",
    ]);
    // The person's page and three more. Some die by themselves on GitHub's Intel Macs, and count too.
    expect((await app.seen()).died).toBe(4);
    await app.close();
    await free();
  });

  // As it was seen on GitHub's Macs: the app stood at "Starting Taskville" for good.
  it("while the app's next page is loading: that page comes all the same", async () => {
    const { app, page, free } = await failedApp();
    await killAt(app, "did-start-navigation", "state=failed", 1);
    await page.getByRole("button", { name: "Try to start it again" }).click();
    await until("the process to be killed", async () => (await kills(app)) === 1);
    await until("the page to say why", async () => {
      const said = await (await app.ownPage("failed")).locator("#body").textContent();
      return said?.includes("already in use");
    });
    await app.close();
    await free();
  });

  it("the city comes back with its pairing, and the engine never stops", async () => {
    const { app, home, origin, page } = await cityApp();
    const engine = record(home)?.pid;
    const paired = pairings(home);
    await kill(app);
    await until("the city to come back", async () => {
      const now = await app.city(origin);
      return now === page ? undefined : now;
    });
    expect(record(home)?.pid).toBe(engine);
    expect(pairings(home)).toBe(paired);
    await app.close();
  });

  it("while the app pairs with its engine: it pairs all the same", async () => {
    const home = folder("home");
    const port = await freePort();
    const app = await startApp({ home, port, profile: folder("profile") });
    await killAt(app, "did-navigate", "#pair=", 1);
    await app.city(`http://127.0.0.1:${port}`);
    expect(await kills(app)).toBe(1);
    await app.close();
  });

  // Each page without the link says that it holds no session; each one with it dies.
  it("each time the link is given: that ends too, and counts with the rest", async () => {
    const port = await freePort();
    const app = await startApp({ home: folder("home"), port, profile: folder("profile") });
    await killAt(app, "did-navigate", "#pair=", 1000);
    const failed = await app.ownPage("failed");
    expect(await failed.locator("#body").textContent()).toMatch(/stopped working/);
    // The first, and one of the three loads that followed by themselves: the others had no link.
    expect(await kills(app)).toBe(2);
    await noMore(app);
    await failed.getByRole("button", { name: "Try to start it again" }).click();
    await app.city(`http://127.0.0.1:${port}`);
    await app.close();
  });

  // Agents wait at an engine that is only slow to answer.
  it("while the engine gives no answer: the engine is not stopped for that", async () => {
    const { app, home, origin } = await cityApp();
    const engine = record(home)?.pid as number;
    const noAnswer = async () => {
      const goOn = suspend(engine);
      await kill(app);
      const problem = await app.ownPage("problem");
      expect(await problem.locator("#body").textContent()).toMatch(/left running/);
      expect(alive(engine)).toBe(true);
      return { goOn, problem };
    };
    const first = await noAnswer();
    first.goOn();
    await first.problem.getByRole("button", { name: "Try again" }).click();
    await app.city(origin);
    expect(record(home)?.pid).toBe(engine);

    // It ends while its city is away: that is said, as it is of a city in front.
    await noAnswer();
    process.kill(engine, "SIGKILL");
    await app.ownPage("stopped");
    await app.close();
  });

  it("and its store cannot be cleared: nothing is loaded, and the engine stays", async () => {
    const { app, home, origin } = await cityApp();
    const engine = record(home)?.pid;
    const store = homeStore(home);
    await app.app.evaluate(({ session }, name) => {
      const of = session.fromPartition(name) as { clearStorageData?: unknown };
      of.clearStorageData = () => Promise.reject(new Error("broken"));
    }, store);
    await kill(app);
    const problem = await app.ownPage("problem");
    expect(await problem.locator("#body").textContent()).toContain("Nothing was loaded");
    await app.app.evaluate(({ session }, name) => {
      delete (session.fromPartition(name) as { clearStorageData?: unknown }).clearStorageData;
    }, store);
    await problem.getByRole("button", { name: "Try again" }).click();
    await app.city(origin);
    expect(record(home)?.pid).toBe(engine);
    await app.close();
  });

  it("some while it loads and some later: they count together", async () => {
    const { app, origin } = await cityApp();
    await killAt(app, "did-finish-load", origin, 2);
    await kill(app);
    // The third load is left alone.
    await until("both loads to be killed", async () => (await kills(app)) === 2);
    await app.city(origin);
    await kill(app);
    const problem = await app.ownPage("problem");
    expect(await problem.locator("#body").textContent()).toMatch(/^The page stopped working/);
    await app.close();
  });

  // Another program's engine: where its city does not come back, an engine is chosen again.
  it("and the engine then has no answer either: no way round leads to one more load", async () => {
    let mark = "paired";
    const other = await impostor(
      (_request, response) => {
        response.writeHead(200, { "content-type": "text/html" });
        response.end(html(mark, '<link rel="icon" href="data:,">'));
      },
      0,
      true,
    );
    const home = folder("home");
    writeRecord(home, other.origin);
    const app = await startApp({ home, port: other.port, profile: folder("profile") });
    await app.city(other.origin);
    const loads = () => other.asked.filter((path) => path === "/").length;
    expect(loads()).toBe(1);
    await killAt(app, "did-finish-load", other.origin, 2);
    mark = "network";
    await kill(app);
    const problem = await app.ownPage("problem");
    expect(loads()).toBe(4);
    mark = "paired";
    await problem.getByRole("button", { name: "Try again" }).click();
    await app.city(other.origin);
    await app.close();
    await other.close();
  });

  // The home comes to record the address of a link: its page goes before anything else is shown.
  it("of every page in place of a link's city: the home's city is shown all the same", async () => {
    const home = folder("home");
    const paired = html("paired", '<link rel="icon" href="data:,">');
    const other = await impostor(
      (_request, response) => {
        response.writeHead(200, { "content-type": "text/html" });
        response.end(paired);
      },
      0,
      true,
    );
    const app = await startApp({ home, port: other.port, profile: folder("profile") });
    const ask = await app.ownPage("ask");
    await ask.getByLabel("Pairing link").fill(`${other.origin}/#pair=abc`);
    await ask.getByLabel("Pairing link").press("Enter");
    const page = await app.city(other.origin);
    expect(await app.storeOf()).not.toMatch(/^home-/);
    await noBoxes(app);
    // Electron tells of a load's end first and of the process after it, and promises neither order.
    await app.app.evaluate(({ BrowserWindow }) => {
      const { loadFile } = BrowserWindow.prototype;
      BrowserWindow.prototype.loadFile = function (...given) {
        const late = () => new Promise<void>((done) => setTimeout(done, 300));
        return loadFile.apply(this, given).finally(late);
      };
    });
    await killAt(app, "did-navigate", "state=looking", 1000);
    writeRecord(home, other.origin);
    await page.evaluate(() => void fetch("/after").catch(() => {}));
    await until("the city from the home's store", async () =>
      /^home-/.test((await app.storeOf()) ?? ""),
    );
    // How many were tried by then is the machine's affair: the city ends the tries.
    expect(await kills(app)).toBeGreaterThan(0);
    await app.close();
    await other.close();
  });

  it("again and again: the city is not loaded without end, and the app says so", async () => {
    const { app, home, origin } = await cityApp();
    const engine = record(home)?.pid;
    await killAt(app, "did-finish-load", origin, 1000);
    await kill(app);
    const problem = await app.ownPage("problem");
    expect(await problem.locator("#body").textContent()).toMatch(/^The page stopped working/);
    expect(await kills(app)).toBe(3);
    await new Promise((done) => setTimeout(done, 1500));
    expect(await kills(app)).toBe(3);
    await noMore(app);
    await problem.getByRole("button", { name: "Try again" }).click();
    await app.city(origin);
    expect(record(home)?.pid).toBe(engine);
    await app.close();
  });

  it("of the window that connects a project: it closes, writes nothing, and opens again", async () => {
    const { app, home } = await cityApp();
    const windows = () =>
      app.app.evaluate(
        ({ BrowserWindow }) =>
          BrowserWindow.getAllWindows().filter((one) =>
            one.webContents.getURL().endsWith("/connect.html"),
          ).length,
      );
    const open = () =>
      app.app.evaluate(({ Menu }) => {
        Menu.getApplicationMenu()?.getMenuItemById("connect")?.click();
      });
    await open();
    await until("the window", async () => (await windows()) === 1);
    await app.app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()
        .find((one) => one.webContents.getURL().endsWith("/connect.html"))
        ?.webContents.forcefullyCrashRenderer();
    });
    await until("the window to close", async () => (await windows()) === 0);
    expect(existsSync(join(home, "hooks"))).toBe(false);
    await open();
    await until("the window again", async () => (await windows()) === 1);
    await app.close();
  });
});
