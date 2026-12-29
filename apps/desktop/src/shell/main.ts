// Taskville's desktop app: a window around the page the engine serves (docs/tasks/M13.04.md,
// specs/001-headless-foundation/contracts/desktop.md). `pnpm desktop` starts it.
import { join } from "node:path";
import { parseArgs } from "node:util";
import { liveEngine, processRuns, readRecord } from "@taskville/cli/src/runtime-info.ts";
import { DEFAULT_PORT, loadConfig } from "@taskville/engine/src/config/config.ts";
import { resolveHome } from "@taskville/engine/src/config/home.ts";
import { app, type BrowserWindow, Menu, screen, session } from "electron";
import { answersAsTaskville, chooseEngine } from "../rules/engine.ts";
import { type PairingLink, parsePairingLink } from "../rules/link.ts";
import { type PageState, whyNotPaired } from "../rules/page.ts";
import { LEAST, placeWindow } from "../rules/place.ts";
import { createRecordGuard, RECORD_NOT_LIVE } from "../rules/record.ts";
import {
  forgetLink,
  keepLink,
  loadSettings,
  type Settings,
  saveSettings,
} from "../rules/settings.ts";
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

/** Whatever is printed may repeat an address, so a link is cut out of it. */
const redact = (message: string) => message.replace(/#pair=[^\s'"]+/g, "#pair=...");
// Electron puts the address of a failed load into a warning, and it may carry the code.
process.removeAllListeners("warning");
process.on("warning", (warning) => console.warn(redact(`${warning.name}: ${warning.message}`)));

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
const guard = createRecordGuard({
  read: () => readRecord(home),
  runs: (pid) => processRuns(pid),
  answers: answersAsTaskville,
  // Its record finds that engine from now on: a saved address would outlive the record.
  guarded: (at) => forget(at),
});

/** Whatever changes what the window shows runs one after another. */
let work: Promise<unknown> = Promise.resolve();
function queued<T>(step: () => Promise<T>): Promise<T> {
  const done = work.then(step);
  work = done.catch((error: unknown) => {
    console.error(redact(`taskville desktop: ${String(error)}`));
  });
  return done;
}

function remember(): void {
  if (shown !== undefined && !shown.isDestroyed()) {
    settings.window = shown.getNormalBounds();
    settings.maximized = shown.isMaximized();
  }
  // A full disk must not stop a window from changing or the app from quitting.
  try {
    saveSettings(settingsFile, settings);
  } catch (error) {
    console.error(`taskville desktop: the settings were not saved: ${(error as Error).message}`);
  }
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

/**
 * Loads the engine's page, with the link if one is given, and shows it if it ends up paired.
 * `recorded` says the address came from a record: it is guarded before anything is loaded.
 */
async function showCity(at: string, recorded: boolean, link?: string): Promise<PageState> {
  const before = origin;
  origin = at;
  if (recorded) guard.guard(at);
  const window = createCityWindow(at, windowOptions());
  const state = await loadCity(window, link ?? `${at}/`);
  if (state === "paired") reveal(window);
  else {
    window.destroy();
    origin = before;
  }
  return state;
}

/**
 * Shows the city of `link`. A pairing that still holds is used as it is; the link goes only to a
 * Taskville page that says it has no session.
 */
async function pairWith(link: PairingLink, recorded: boolean): Promise<PageState> {
  const kept = await showCity(link.origin, recorded);
  if (kept !== "unpaired") return kept;
  return showCity(link.origin, recorded, link.url);
}

/** Drops a saved link address that a record, or the app itself, names now. */
function forget(at: string | undefined): void {
  const kept = forgetLink(settings, at);
  if (kept === settings) return;
  settings = kept;
  remember();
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
  // The engine wrote its record before it printed the link.
  const state = await pairWith(own.link, true);
  if (state === "paired") return;
  await stopOwn();
  await showPage({
    state: "failed",
    message: `The engine started, but its page did not pair. ${whyNotPaired(state)}`,
  });
}

/** Which engine to show, and shows it. */
async function decide(again = 0): Promise<void> {
  await stopOwn();
  forget(readRecord(home)?.origin);
  const choice = await chooseEngine({
    recorded: () => liveEngine(home),
    remembered: settings.linkOrigin,
    fallback: `http://127.0.0.1:${port()}`,
    answers: answersAsTaskville,
  });
  if (choice.kind === "start") return startAndShow();
  if (choice.kind === "ask") return showPage({ state: "ask" });
  const state = await showCity(choice.origin, choice.recorded);
  if (state === "paired") return;
  // The record went before the page was loaded: nothing was sent, so look for the engine again.
  if (again < 2 && guard.blocks(choice.origin)) return decide(again + 1);
  // Only a page that says it holds no session wants a link.
  if (state === "unpaired") {
    return showPage({ state: "ask", keys: guard.keyListener(choice.origin) });
  }
  await showPage({ state: "problem", message: whyNotPaired(state) });
}

/** A link from the person. Returns what was wrong with it, or nothing. */
async function useLink(given: string): Promise<string | undefined> {
  const link = parsePairingLink(given);
  if (link === undefined) {
    return "That is not a pairing link. It looks like http://127.0.0.1:4807/#pair=...";
  }
  if (guard.blocks(link.origin)) return RECORD_NOT_LIVE;
  if (!(await answersAsTaskville(link.origin))) {
    return "Nothing answers as Taskville at that address. Is it still running?";
  }
  const state = await pairWith(link, false);
  if (state !== "paired") {
    return guard.blocks(link.origin) ? RECORD_NOT_LIVE : whyNotPaired(state);
  }
  if (own !== undefined && own.link.origin !== link.origin) await stopOwn();
  const guarded = guard.knows(link.origin) ? link.origin : undefined;
  settings = keepLink(settings, link, [guarded, readRecord(home)?.origin]);
  remember();
  return undefined;
}

/** The engine turned the shown page away: if its pairing has ended, pair again. */
async function pairAgain(window: BrowserWindow): Promise<void> {
  // The page hears of it a moment after the request does.
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline && window === shown) {
    if ((await readPage(window, deadline - Date.now())) === "unpaired") {
      if (own !== undefined && own.link.origin === origin) {
        await stopOwn();
        return startAndShow();
      }
      return showPage({ state: "revoked", keys: guard.keyListener(origin) });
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
    guard,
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
// Chromium would fetch a spelling dictionary from the internet as soon as a session exists;
// turning the checker off later comes too late.
app.on("session-created", (created) => created.setSpellCheckerLanguages([]));
if (!app.requestSingleInstanceLock()) {
  process.stdout.write(
    "Taskville is running already; its window was brought forward. To use another --home or --port, close it first.\n",
  );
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
    void stopOwn().finally(() => app.quit());
  });
  void app.whenReady().then(start);
}
