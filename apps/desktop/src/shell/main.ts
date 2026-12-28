// Taskville's desktop app: a window around the page the engine serves (docs/tasks/M13.04.md,
// specs/001-headless-foundation/contracts/desktop.md). `pnpm desktop` starts it.
import { join } from "node:path";
import { parseArgs } from "node:util";
import { liveEngine } from "@taskville/cli/src/runtime-info.ts";
import { DEFAULT_PORT, loadConfig } from "@taskville/engine/src/config/config.ts";
import { resolveHome } from "@taskville/engine/src/config/home.ts";
import { app, BrowserWindow, Menu, screen, session } from "electron";
import { answersAsTaskville, chooseEngine } from "../rules/engine.ts";
import { parsePairingLink } from "../rules/link.ts";
import { LEAST, placeWindow } from "../rules/place.ts";
import { loadSettings, type Settings, saveSettings } from "../rules/settings.ts";
import { createCityWindow, loadCity, lockCitySession, readPage } from "./city.ts";
import { type OwnEngine, startOwnEngine } from "./own-engine.ts";
import { createPageWindow, loadPage, type Page, servePage } from "./page.ts";

const { values: flags } = parseArgs({
  args: process.argv.slice(1),
  strict: false,
  options: { home: { type: "string" }, port: { type: "string" } },
});
const text = (value: unknown) => (typeof value === "string" ? value : undefined);
const home = resolveHome({ flag: text(flags.home), env: process.env, cwd: process.cwd() });
const portFlag = text(flags.port);

/** Where an engine started from this home would listen. */
function port(): number {
  try {
    const wanted = portFlag === undefined ? undefined : Number(portFlag);
    return loadConfig({ home, port: wanted }).config.port;
  } catch {
    return DEFAULT_PORT;
  }
}

let settings: Settings = {};
let settingsFile = "";
/** The window the person sees. */
let shown: BrowserWindow | undefined;
/** The city that `shown` or a window on its way shows. */
let origin = "";
let own: OwnEngine | undefined;
let checking = false;
let quitting = false;

/** Whatever changes what the window shows runs one after another. */
let work: Promise<unknown> = Promise.resolve();
function queued<T>(step: () => Promise<T>): Promise<T> {
  const done = work.then(step);
  work = done.catch((error: unknown) => {
    // A message may repeat an address, so a link is cut out of it.
    console.error(`taskville desktop: ${String(error).replace(/#pair=\S+/g, "#pair=...")}`);
  });
  return done;
}

function remember(): void {
  if (shown !== undefined && !shown.isDestroyed()) {
    settings.window = shown.getNormalBounds();
    settings.maximized = shown.isMaximized();
  }
  saveSettings(settingsFile, settings);
}

function windowOptions(): Electron.BrowserWindowConstructorOptions {
  const primary = screen.getPrimaryDisplay();
  const screens = [primary, ...screen.getAllDisplays().filter((d) => d.id !== primary.id)];
  const at = shown === undefined ? settings.window : shown.getNormalBounds();
  return {
    ...placeWindow(
      at,
      screens.map((display) => display.workArea),
    ),
    minWidth: LEAST.width,
    minHeight: LEAST.height,
    backgroundColor: "#11141a",
  };
}

/** Puts `window` in front of the person in place of the one before it. */
function reveal(window: BrowserWindow): void {
  if (window === shown) return;
  const before = shown;
  if (before !== undefined) remember();
  shown = window;
  let pending: NodeJS.Timeout | undefined;
  const moved = () => {
    clearTimeout(pending);
    pending = setTimeout(remember, 500);
  };
  window.on("resize", moved);
  window.on("move", moved);
  // Closing ends the app. M13.06 keeps it running in the tray from here.
  window.on("close", () => {
    clearTimeout(pending);
    remember();
    app.quit();
  });
  window.on("closed", () => clearTimeout(pending));
  if (settings.maximized === true) window.maximize();
  window.show();
  before?.destroy();
}

let pageWindow: BrowserWindow | undefined;

async function showPage(page: Page): Promise<void> {
  if (pageWindow === undefined || pageWindow.isDestroyed()) {
    pageWindow = createPageWindow(windowOptions());
  }
  await loadPage(pageWindow, page);
  reveal(pageWindow);
}

/** Loads the engine's page, with the link if one is given, and shows it if it ends up paired. */
async function showCity(at: string, link?: string): Promise<boolean> {
  origin = at;
  const window = createCityWindow(at, windowOptions());
  if ((await loadCity(window, link ?? `${at}/`)) !== "paired") {
    window.destroy();
    return false;
  }
  reveal(window);
  return true;
}

async function stopOwn(): Promise<void> {
  const engine = own;
  own = undefined;
  await engine?.stop();
}

async function startAndShow(): Promise<void> {
  const slow = setTimeout(() => void showPage({ state: "starting" }), 800);
  try {
    own = await startOwnEngine(
      ["--home", home, ...(portFlag === undefined ? [] : ["--port", portFlag])],
      () => {
        own = undefined;
        // Ctrl-C in the terminal reaches the engine as well as the app.
        if (!quitting) void queued(() => showPage({ state: "stopped" }));
      },
    );
  } catch (error) {
    clearTimeout(slow);
    // Another start may have won: then there is an engine to show after all.
    if ((await liveEngine(home)) !== undefined) return decide();
    return showPage({ state: "failed", message: (error as Error).message });
  }
  clearTimeout(slow);
  // A pairing that still holds is used as it is; only an unpaired page is given the link.
  const { link } = own;
  if ((await showCity(link.origin)) || (await showCity(link.origin, link.url))) return;
  await stopOwn();
  await showPage({
    state: "failed",
    message: "The engine started, but its page did not open and pair. Try again.",
  });
}

/** Which engine to show, and shows it. */
async function decide(): Promise<void> {
  await stopOwn();
  const chosen = await chooseEngine({
    recorded: () => liveEngine(home),
    remembered: settings.linkOrigin,
    fallback: `http://127.0.0.1:${port()}`,
    answers: answersAsTaskville,
  });
  if (chosen === undefined) return startAndShow();
  if (await showCity(chosen.origin)) return;
  await showPage({ state: "ask", keys: chosen.keyListener });
}

/** A link from the person. Returns what was wrong with it, or nothing. */
async function useLink(given: string): Promise<string | undefined> {
  const link = parsePairingLink(given);
  if (link === undefined) {
    return "That is not a pairing link. It looks like http://127.0.0.1:4807/#pair=...";
  }
  if (!(await answersAsTaskville(link.origin))) {
    return "Nothing answers as Taskville at that address. Is it still running?";
  }
  if (!(await showCity(link.origin)) && !(await showCity(link.origin, link.url))) {
    return "That link was not accepted: it was used already, or it is older than 10 minutes.";
  }
  if (own !== undefined && own.link.origin !== link.origin) await stopOwn();
  settings.linkOrigin = link.origin;
  remember();
  return undefined;
}

/** The engine turned the shown page away: if its pairing has ended, pair again. */
async function pairAgain(window: BrowserWindow): Promise<void> {
  // The page hears of it a moment after the request does.
  for (let tries = 0; tries < 25 && window === shown; tries++) {
    if ((await readPage(window)) === "unpaired") {
      if (own !== undefined && own.link.origin === origin) {
        // The page goes first: the engine waits for its connection before it ends.
        await showPage({ state: "starting" });
        await stopOwn();
        return startAndShow();
      }
      return showPage({ state: "revoked" });
    }
    await new Promise((done) => setTimeout(done, 200));
  }
}

function start(): void {
  settingsFile = join(app.getPath("userData"), "taskville-desktop.json");
  settings = loadSettings(settingsFile);
  Menu.setApplicationMenu(
    process.platform === "darwin"
      ? Menu.buildFromTemplate([{ role: "appMenu" }, { role: "editMenu" }, { role: "windowMenu" }])
      : null,
  );
  lockCitySession(
    session.defaultSession,
    () => origin,
    (contents) => {
      const window = shown;
      if (checking || window === undefined || window === pageWindow) return;
      if (window.webContents.id !== contents) return;
      checking = true;
      void queued(() => pairAgain(window)).finally(() => {
        checking = false;
      });
    },
  );
  servePage({
    link: (given) => queued(() => useLink(given)),
    retry: () => void queued(decide),
  });
  void queued(decide);
}

app.setName("Taskville");
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (shown === undefined || shown.isDestroyed()) return;
    if (shown.isMinimized()) shown.restore();
    shown.show();
    shown.focus();
  });
  app.on("web-contents-created", (_event, contents) => {
    contents.on("will-attach-webview", (event) => event.preventDefault());
    contents.setWindowOpenHandler(() => ({ action: "deny" }));
  });
  // Windows come and go while the app decides; it ends when the shown one is closed.
  app.on("window-all-closed", () => {});
  app.on("before-quit", (event) => {
    if (quitting) return;
    quitting = true;
    if (shown !== undefined) remember();
    if (own === undefined) return;
    event.preventDefault();
    // The windows go first: the engine waits for a page's connection before it ends.
    setImmediate(() => {
      for (const window of BrowserWindow.getAllWindows()) window.destroy();
      void stopOwn().finally(() => app.quit());
    });
  });
  void app.whenReady().then(start);
}
