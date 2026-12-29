// The small window, the tray and notifications (M13.06): the real app, real engines and requests
// that the engine really holds. Homes, profiles and the config folder are throwaway ones.
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { afterAll, describe, expect, it } from "vitest";
import {
  answering,
  cleanUp,
  cli,
  ENGINE_RUNS,
  folder,
  freePort,
  serve,
  settled,
  startAgain,
  startApp,
  TRAY,
  TRAY_RUNS,
  until,
} from "./harness.ts";

afterAll(cleanUp);

type App = Awaited<ReturnType<typeof startApp>>;

interface Spied {
  image: string;
  tooltip: string;
  title: string;
  notes: string[];
  boxes: string[];
  tray?: Electron.Tray;
  menu?: Electron.Menu;
  note?: Electron.Notification;
}

/** What the app says to the tray, to the system's notifications and in boxes, from here on. */
async function spy(app: App): Promise<void> {
  await app.app.evaluate(({ app: electron, BrowserWindow, Tray, Notification, dialog }) => {
    const spied: Spied = { image: "", tooltip: "", title: "", notes: [], boxes: [] };
    Object.assign(globalThis, { spied });
    for (const [method, key] of [
      ["setImage", "image"],
      ["setToolTip", "tooltip"],
      ["setTitle", "title"],
      ["setContextMenu", "menu"],
    ] as const) {
      const real = (Tray.prototype as never as Record<string, (value: unknown) => void>)[method];
      Object.assign(Tray.prototype, {
        [method](this: Electron.Tray, value: unknown) {
          Object.assign(spied, { tray: this, [key]: value });
          return real?.call(this, value);
        },
      });
    }
    // Whether the window is to stay on top, as the app asks it: the headless platform, and a
    // screen with no window manager, answer nothing of their own.
    const onTop = BrowserWindow.prototype.setAlwaysOnTop;
    BrowserWindow.prototype.setAlwaysOnTop = function (
      this: Electron.BrowserWindow,
      flag,
      ...more
    ) {
      Object.assign(this, { askedOnTop: flag });
      return onTop.call(this, flag, ...more);
    };
    // Where nothing on this computer takes notifications, the app sends none.
    Notification.isSupported = () => true;
    Notification.prototype.show = function (this: Electron.Notification) {
      spied.notes.push([this.title, this.body].filter(Boolean).join(" | "));
      spied.note = this;
    };
    dialog.showMessageBox = (async (...args: unknown[]) => {
      const said = args.at(-1) as Electron.MessageBoxOptions;
      spied.boxes.push(`${said.message} ${said.detail ?? ""}`);
      return { response: 0, checkboxChecked: false };
    }) as typeof dialog.showMessageBox;
    // The app builds its menus again when a window comes into focus: the tray's is seen then.
    electron.emit("browser-window-focus");
  });
}

const spied = (app: App) =>
  app.app.evaluate(() => {
    const { image, tooltip, title, notes, boxes, menu } = (
      globalThis as unknown as { spied: Spied }
    ).spied;
    const items = menu?.items.map((item) => item.label).filter((label) => label !== "") ?? [];
    return { image: image.split(/[\\/]/).pop(), tooltip, title, notes, boxes, items };
  });
const tooltip = (app: App, text: string) =>
  app.appUntil(`the tooltip "${text}"`, async () => (await spied(app)).tooltip === text);
/** What the icon shows for a number: a Mac writes it beside the icon, else it is drawn into it. */
const shows = (count: number) =>
  process.platform === "darwin"
    ? { title: count === 0 ? "" : String(count) }
    : { image: count === 0 ? "tray.png" : `tray-${count}.png`, title: "" };

/** Presses an entry of the tray's menu, or of the application's where `of` says so. */
const press = (app: App, id: string, of: "tray" | "app" = "tray") =>
  endsIt(
    app.app.evaluate(
      ({ Menu }, [id, of]) => {
        const menu =
          of === "app"
            ? Menu.getApplicationMenu()
            : (globalThis as unknown as { spied: Spied }).spied.menu;
        menu?.getMenuItemById(id as string)?.click();
      },
      [id, of],
    ),
  );
/** An entry of the application's menu, or nothing. */
const entry = (app: App, id: string) =>
  app.app.evaluate(({ Menu }, id) => {
    const item = Menu.getApplicationMenu()?.getMenuItemById(id);
    return item === null || item === undefined
      ? undefined
      : { label: item.label, checked: item.checked, key: item.accelerator };
  }, id);

/** The city's window: the first one there is. */
const windowState = (app: App) =>
  app.app.evaluate(({ BrowserWindow }) => {
    const [window] = BrowserWindow.getAllWindows();
    return window === undefined
      ? undefined
      : {
          visible: window.isVisible(),
          bounds: window.getBounds(),
          top: (window as { askedOnTop?: boolean }).askedOnTop === true,
        };
  });
const visible = (app: App, wanted: boolean) =>
  app.appUntil(
    `the window to be ${wanted ? "shown" : "put away"}`,
    async () => (await windowState(app))?.visible === wanted,
  );
/** Waits for the window to be so: a screen may move and size it a moment after it was asked. */
async function placed(app: App, wanted: { bounds: object; top?: boolean }): Promise<void> {
  let last: Awaited<ReturnType<typeof windowState>>;
  const want = { top: false, ...wanted };
  await app
    .appUntil(`the window as ${JSON.stringify(want)}`, async () => {
      last = await windowState(app);
      return isDeepStrictEqual({ bounds: last?.bounds, top: last?.top }, want);
    })
    .catch((error: Error) => {
      throw new Error(`${error.message}\nit was ${JSON.stringify(last)}`);
    });
}
/** An app that goes with its window may be gone before the call is reported as done. */
const endsIt = (done: Promise<unknown>) =>
  done.catch((error) => {
    if (!/has been closed/.test(String(error))) throw error;
  });
const closeWindow = (app: App) =>
  endsIt(app.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.close()));

/** A Claude Code session that asks for a permission, as its hook does: held until answered. */
function ask(home: string, origin: string, cwd: string, session: string) {
  const token = readFileSync(join(home, "bridge-token"), "utf8").trim();
  let settled = false;
  const answer = fetch(`${origin}/v1/bridge/claude-code/permission`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      session_id: session,
      cwd,
      hook_event_name: "PermissionRequest",
      tool_name: "Bash",
      tool_input: { command: `rm -r secret-folder-of-${session}` },
      permission_mode: "default",
    }),
  }).then(
    (response) => response.text(),
    () => "cut off",
  );
  void answer.then(() => {
    settled = true;
  });
  return { held: () => !settled, answer };
}

/** An engine with two projects, and the app showing its city from the home's store. */
async function twoProjects() {
  const home = folder("home");
  const profile = folder("profile");
  const port = await freePort();
  const engine = await serve(home, port);
  const [alpha, beta] = ["alpha", "beta"].map((name) => {
    const repo = join(folder("repos"), name);
    mkdirSync(repo);
    execFileSync("git", ["init", "-q"], { cwd: repo });
    cli(["project", "add", "--name", name, "--root", repo, "--home", home]);
    return realpathSync(repo);
  }) as [string, string];
  const app = await startApp({ home, port, profile, screen: true });
  await spy(app);
  const page = await app.ownPage("ask");
  await page.getByLabel("Pairing link").fill(engine.link);
  await page.getByLabel("Pairing link").press("Enter");
  const city = await app.city(engine.origin);
  // Its header shows before its stream is open, and only an open stream is held for.
  await app.appUntil("the city to list both projects", async () => {
    const listed = await city.locator('select[aria-label="Project"] option').allTextContents();
    return ["alpha", "beta"].every((name) => listed.includes(name));
  });
  return { home, profile, port, engine, alpha, beta, app };
}

/** A Node that is slow to start: what the app runs with it takes a while. */
function slowNode(): string {
  const node = join(folder("node"), "node");
  writeFileSync(node, `#!/bin/sh\nsleep 3\nexec '${process.execPath}' "$@"\n`, { mode: 0o700 });
  return node;
}

/**
 * Has the app see this checkout as one that no other account may write, however it was checked out:
 * with a umask of 002 its folders are its group's to write, and the app refuses to start those.
 */
const privateCheckout = (app: App, launcher: string) =>
  app.app.evaluate((_electron, launcher) => {
    const fs = process.getBuiltinModule("node:fs");
    const real = fs.lstatSync;
    fs.lstatSync = ((path: string, ...more: []) => {
      const found = real(path, ...more);
      if (found !== undefined && launcher.startsWith(String(path))) {
        found.mode = Number(found.mode) & ~0o022;
      }
      return found;
    }) as typeof fs.lstatSync;
    process.getBuiltinModule("node:module").syncBuiltinESMExports();
  }, launcher);

/** The app with an engine of its own, its city in front. */
async function ownCity(
  more: { tell?: boolean; screen?: boolean; offer?: boolean; env?: Record<string, string> } = {},
) {
  const launch = { home: folder("home"), port: await freePort(), profile: folder("profile") };
  const app = await startApp({ ...launch, ...more });
  const origin = `http://127.0.0.1:${launch.port}`;
  await app.city(origin);
  await spy(app);
  return { ...launch, origin, app };
}

describe.skipIf(!ENGINE_RUNS || !TRAY_RUNS)("the tray", () => {
  it("counts who needs me in every project, tells once for each rise, and keeps it over a restart", async () => {
    const { home, port, engine, alpha, beta, app } = await twoProjects();
    const { origin } = engine;
    // Put away: the page is hidden, and the engine holds what is asked all the same.
    await closeWindow(app);
    await visible(app, false);

    const first = ask(home, origin, alpha, "session-one");
    await tooltip(app, "1 needs you in Taskville");
    expect(await spied(app)).toMatchObject({
      ...shows(1),
      notes: ["Somebody needs you in Taskville"],
    });
    const second = ask(home, origin, beta, "session-two");
    await tooltip(app, "2 need you in Taskville");
    expect(await spied(app)).toMatchObject({
      ...shows(2),
      notes: ["Somebody needs you in Taskville", "2 need you in Taskville"],
    });
    expect(first.held() && second.held()).toBe(true);

    // A click on the notification shows the window and answers nothing.
    await app.app.evaluate(() => {
      (globalThis as unknown as { spied: Spied }).spied.note?.emit("click", {});
    });
    await visible(app, true);
    await new Promise((done) => setTimeout(done, 1000));
    expect(first.held() && second.held()).toBe(true);
    await closeWindow(app);
    await visible(app, false);

    await engine.stop();
    await tooltip(app, "Taskville: The engine does not answer");
    expect(await spied(app)).toMatchObject(shows(0));
    expect((await spied(app)).items[0]).toBe("The engine does not answer");

    // At its start an engine expires what was open: nothing of it can be answered any more.
    const again = await serve(home, port);
    await tooltip(app, "Taskville");
    expect((await spied(app)).notes).toHaveLength(2);
    // A number that is gone counts as gone after a moment (rules/tray.ts).
    await new Promise((done) => setTimeout(done, 1500));
    ask(home, origin, alpha, "session-three");
    await tooltip(app, "1 needs you in Taskville");
    expect((await spied(app)).notes).toHaveLength(3);
    await app.close();
    await again.stop();
  });

  it("keeps the app running when the window is closed, says so once, and ends it on Quit", async () => {
    const { home, port, profile, origin, app } = await ownCity({ tell: true, screen: true });
    await closeWindow(app);
    await visible(app, false);
    expect((await spied(app)).boxes).toEqual([
      expect.stringMatching(/keeps running.*Quit.*Starting Taskville again shows the window/s),
    ]);
    expect(await answering(origin)).toBe(true);
    expect((await spied(app)).items).toEqual([
      "Show Taskville",
      "Small window",
      "Connect a project...",
      "Quit",
    ]);

    await press(app, "show");
    await visible(app, true);
    await closeWindow(app);
    await visible(app, false);
    expect((await spied(app)).boxes).toHaveLength(1);
    // Started again, as by somebody whose desktop shows no tray.
    expect((await startAgain({ home, port, profile })).code).toBe(0);
    await visible(app, true);

    await closeWindow(app);
    await app.app.evaluate(() => {
      (globalThis as unknown as { spied: Spied }).spied.tray?.emit("click", {});
    });
    await visible(app, true);

    const gone = new Promise((done) => app.app.once("close", () => done("closed")));
    await press(app, "quit");
    expect(
      await Promise.race([gone, new Promise((done) => setTimeout(done, 15_000, "still open"))]),
    ).toBe("closed");
    await until("the app's engine to end", async () => !(await answering(origin)));
  });

  it("brings up no window of its own once it is put away", async () => {
    // The window is closed while the home is still asked.
    const env = { TASKVILLE_NODE: slowNode() };
    const { app } = await ownCity({ screen: true, offer: true, env });
    await closeWindow(app);
    await visible(app, false);
    await new Promise((done) => setTimeout(done, 8000));
    const windows = await app.app.evaluate(
      ({ BrowserWindow }) => BrowserWindow.getAllWindows().length,
    );
    expect(windows).toBe(1);
    await app.close();
  });

  it.each([
    ["is dropped, and offered again another time", false],
    ["comes up where it is asked for meanwhile", true],
  ])("an offered window that is put away before it shows %s", async (_what, asked) => {
    const env = { TASKVILLE_NODE: slowNode() };
    const { app, profile } = await ownCity({ screen: true, offer: true, env });
    // The offer is still a moment away: its page takes its time to load.
    await app.app.evaluate(({ BrowserWindow }) => {
      const real = BrowserWindow.prototype.loadFile;
      BrowserWindow.prototype.loadFile = async function (this: Electron.BrowserWindow, ...args) {
        BrowserWindow.prototype.loadFile = real;
        await new Promise((done) => setTimeout(done, 3000));
        return real.apply(this, args);
      };
    });
    const windows = () =>
      app.app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows().map((window) => ({
          city: window.webContents.getURL().startsWith("http"),
          visible: window.isVisible(),
        })),
      );
    await app.appUntil("the offered window", async () => (await windows()).length === 2);
    await app.app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()
        .find((window) => window.webContents.getURL().startsWith("http"))
        ?.close();
    });
    await app.appUntil("the city put away", async () =>
      (await windows()).some((window) => window.city && !window.visible),
    );
    if (asked) await press(app, "connect");
    await app.appUntil(`the offered window to be ${asked ? "shown" : "gone"}`, async () => {
      const other = (await windows()).find((window) => !window.city);
      return asked ? other?.visible === true : other === undefined;
    });
    const settings = readFileSync(join(profile, "taskville-desktop.json"), "utf8");
    expect(settings.includes("connectOffered")).toBe(asked);
    await app.close();
  });
});

// With no tray there is nothing to stay in. Only Linux has such a place: here, the headless one.
describe.skipIf(!ENGINE_RUNS || TRAY)("with no tray", () => {
  it("ends the app and its engine when the window is closed, and says nothing of staying", async () => {
    const { profile, origin, app } = await ownCity({ tell: true });
    const gone = new Promise((done) => app.app.once("close", () => done("closed")));
    await closeWindow(app);
    expect(
      await Promise.race([gone, new Promise((done) => setTimeout(done, 15_000, "still open"))]),
    ).toBe("closed");
    await until("the app's engine to end", async () => !(await answering(origin)));
    expect(readFileSync(join(profile, "taskville-desktop.json"), "utf8")).not.toContain(
      "toldAboutTray",
    );
  });
});

describe.skipIf(!ENGINE_RUNS || !TRAY_RUNS)("a window that is put away", () => {
  // Nothing is drawn where no frame is asked for: the city's drawing runs on the same frames.
  it("draws nothing while the window is closed into the tray", async () => {
    // The headless platform goes on drawing a hidden window: a screen is needed to see it stop.
    const main = fileURLToPath(new URL("./frames.ts", import.meta.url));
    const launch = { home: folder("home"), port: await freePort(), profile: folder("profile") };
    settled(launch);
    const { said } = await startAgain({ ...launch, main, screen: true });
    const frames = JSON.parse(/FRAMES (.+)/.exec(said)?.[1] ?? "null");
    console.info(`frames in one second: ${JSON.stringify(frames)}`);
    expect(frames.front).toBeGreaterThan(5);
    expect(frames.closed).toBeLessThanOrEqual(1);
    expect(frames.back).toBeGreaterThan(5);
  });
});

describe.skipIf(!ENGINE_RUNS)("the small window", () => {
  it("is the same window at 480 x 360 and on top, and gives back what it was", async () => {
    const { home, port, profile, origin, app } = await ownCity();
    const page = await app.city(origin);
    await page.evaluate(() => Object.assign(window, { loaded: "once" }));
    const full = { x: 40, y: 50, width: 900, height: 600 };
    await app.app.evaluate(({ BrowserWindow }, bounds) => {
      BrowserWindow.getAllWindows()[0]?.setBounds(bounds);
    }, full);
    await placed(app, { bounds: full });
    expect(await entry(app, "size")).toMatchObject({
      label: "Small window",
      key: "CmdOrCtrl+Shift+M",
    });

    await press(app, "size", "app");
    await app.appUntil("the small window", async () => {
      const state = await windowState(app);
      return state?.top === true && state.bounds.width === 480 && state.bounds.height === 360;
    });
    expect(await entry(app, "size")).toMatchObject({ label: "Full window" });
    // Nothing is loaded or paired again: it is the same page.
    expect(await page.evaluate(() => (window as never as { loaded: string }).loaded)).toBe("once");
    expect(app.app.windows()).toHaveLength(1);
    await app.app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0]?.setPosition(100, 120);
    });
    const small = { x: 100, y: 120, width: 480, height: 360 };
    await placed(app, { bounds: small, top: true });

    await press(app, "size", "app");
    await placed(app, { bounds: full });
    await press(app, "size", "app");
    await placed(app, { bounds: small, top: true });
    await app.close();

    // Each place is kept on its own, also over a quit from the small window.
    const again = await startApp({ home, port, profile });
    await again.city(origin);
    await spy(again);
    await placed(again, { bounds: full });
    await press(again, "size", "app");
    await placed(again, { bounds: small, top: true });
    await again.close();
  });
});

describe.skipIf(!ENGINE_RUNS || process.platform !== "linux")("open at login", () => {
  const launcher = fileURLToPath(new URL("../scripts/desktop.ts", import.meta.url));

  it("writes one file of its own when chosen, and leaves nothing when turned off", async () => {
    const xdg = folder("xdg");
    const env = { XDG_CONFIG_HOME: xdg, TASKVILLE_NODE: process.execPath };
    const { home, port, app } = await ownCity({ env });
    await privateCheckout(app, launcher);
    const file = join(xdg, "autostart", "taskville.desktop");
    expect(await entry(app, "login")).toMatchObject({ label: "Open at login", checked: false });
    expect(existsSync(file)).toBe(false);

    await press(app, "login", "app");
    expect(readFileSync(file, "utf8")).toContain(
      `\nExec="${process.execPath}" "${launcher}" "--home" "${home}" "--port" "${port}"\n`,
    );
    expect(await entry(app, "login")).toMatchObject({ checked: true });
    writeFileSync(join(xdg, "autostart", "other.desktop"), "theirs\n");

    await press(app, "login", "app");
    expect(readdirSync(join(xdg, "autostart"))).toEqual(["other.desktop"]);
    expect(await entry(app, "login")).toMatchObject({ checked: false });

    // The desktop switches it off while the menu still shows the tick: a click then turns it off.
    await press(app, "login", "app");
    writeFileSync(file, `${readFileSync(file, "utf8")}Hidden=true\n`);
    await press(app, "login", "app");
    expect(existsSync(file)).toBe(false);
    expect(await entry(app, "login")).toMatchObject({ checked: false });

    // A file of that name that Taskville did not write stays, and that is said.
    writeFileSync(file, "[Desktop Entry]\nExec=something\n");
    await press(app, "login", "app");
    expect(readFileSync(file, "utf8")).toBe("[Desktop Entry]\nExec=something\n");
    expect((await spied(app)).boxes).toEqual([
      expect.stringContaining(`${file} was not written by Taskville`),
    ]);
    expect(await entry(app, "login")).toMatchObject({ checked: false });
    expect(await entry(app, "login")).toBeDefined();
    await app.close();
  });

  it("writes nothing that would start a program others can replace, and says why", async () => {
    const xdg = folder("xdg");
    // Under the temporary folder, where anybody may take a name that is given up.
    const node = join(folder("open"), "node");
    writeFileSync(node, "#!/bin/sh\n", { mode: 0o700 });
    const { app } = await ownCity({ env: { XDG_CONFIG_HOME: xdg, TASKVILLE_NODE: node } });

    await press(app, "login", "app");
    expect(existsSync(join(xdg, "autostart"))).toBe(false);
    expect((await spied(app)).boxes).toEqual([
      expect.stringMatching(/^Open at login was not turned on: .*writable by other accounts/),
    ]);
    expect(await entry(app, "login")).toMatchObject({ checked: false });
    await app.close();
  });

  it("is not there where no Node is named to start the checkout with", async () => {
    const { app } = await ownCity({ env: { TASKVILLE_NODE: "" } });
    expect(await entry(app, "login")).toBeUndefined();
    await app.close();
  });
});
