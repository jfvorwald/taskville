// Taskville's desktop app: a window around the page the engine serves (docs/tasks/M13.04.md,
// specs/001-headless-foundation/contracts/desktop.md). `pnpm desktop` starts it.
import { join } from "node:path";
import { parseArgs } from "node:util";
import { liveEngine, processRuns, proves, readRecord } from "@taskville/cli/src/runtime-info.ts";
import { givenHome, HomeError, resolveHome } from "@taskville/engine/src/config/home.ts";
import { app, BrowserWindow, dialog, Menu, screen, session } from "electron";
import { loginCommand, startFiles, startProblem } from "../rules/autostart.ts";
import { BY_LINK, hasOwnProject, NO_CITY, NOT_PROVEN } from "../rules/connect.ts";
import { answersAsTaskville, chooseEngine, lookAtHome, saysStopped } from "../rules/engine.ts";
import { lookOrigin } from "../rules/launch.ts";
import { type PairingLink, parsePairingLink } from "../rules/link.ts";
import { createLosses } from "../rules/lost.ts";
import { LEFT_RUNNING, type PageState, whyNotPaired } from "../rules/page.ts";
import { LEAST, placeSmall, placeWindow } from "../rules/place.ts";
import {
  createRecordRule,
  ENGINE_CHANGED,
  homeStore,
  LINK_STORE,
  OLD_ENGINE,
  RECORD_NOT_LIVE,
  RECORD_UNPROVEN,
} from "../rules/record.ts";
import {
  linkFor,
  loadSettings,
  type Settings,
  saveSettings,
  withLink,
  withoutLink,
} from "../rules/settings.ts";
import { titleSays } from "../rules/tray.ts";
import { createCityWindow, loadCity, lockCitySession, readPage } from "./city.ts";
import { createConnect } from "./connect.ts";
import { createLogin, type Login } from "./login.ts";
import { type OwnEngine, startOwnEngine } from "./own-engine.ts";
import { type City, createPageWindow, loadPage, type Page, servePage } from "./page.ts";
import { runTaskville } from "./taskville-run.ts";
import { createTray } from "./tray.ts";

const { values: flags } = parseArgs({
  args: process.argv.slice(1),
  strict: false,
  options: { home: { type: "string" }, port: { type: "string" } },
});
const text = (value: unknown) => (typeof value === "string" ? value : undefined);
const asked = { flag: text(flags.home), env: process.env, cwd: process.cwd() };
/**
 * Why Windows' door to the home is shut (`resolveHome`), if it is. Its path is then looked at by
 * nothing here: a look at a share goes to another computer.
 */
let shut: string | undefined;
function enterHome(): string {
  try {
    return resolveHome(asked);
  } catch (error) {
    // Thrown from here it would be a dialog of Electron's, with the app stuck behind it.
    if (!(error instanceof HomeError)) throw error;
    shut = error.message;
    return givenHome(asked);
  }
}
const home = enterHome();
const portFlag = text(flags.port);
// The store's name takes a look along the path. A home that is refused gets no store: no city is
// loaded for it.
const HOME_STORE = shut === undefined ? homeStore(home) : "home-refused";

/** Whatever is printed may repeat an address, so a link is cut out of it. */
const redact = (message: string) => message.replace(/#pair=[^\s'"]+/g, "#pair=...");
// Electron puts the address of a failed load into a warning, and it may carry the code.
process.removeAllListeners("warning");
process.on("warning", (warning) => console.warn(redact(`${warning.name}: ${warning.message}`)));

let settings: Settings = {};
let settingsFile = "";
/** The window the person sees. */
let shown: BrowserWindow | undefined;
/** The city that `shown` or a window on its way shows. */
let origin = "";
let own: OwnEngine | undefined;
/** Addresses the link store sends nothing to, until what it keeps of them is gone. */
const turnedAway = new Set<string>();
/** The link store's windows and the address of each, until their pages are gone. */
const linkPages = new Map<BrowserWindow, { at: string; gone: Promise<void> }>();
/** The kinds of step that requests have asked for and that have not begun. */
const waiting = new Set<string>();
let quitting = false;
/** The window was closed, and the app is in the tray. */
let away = false;
/** The window is the small one, on top; a full screen it had is given back. */
let small = false;
let wasFullScreen = false;
/** The app's own page in front says that no engine answers. */
let unanswered = false;
let tray: ReturnType<typeof createTray> | undefined;
let login: Login | undefined;
/** The address the home records. A home that is not read may name any: the saved link's then. */
function homeAddress(): string | undefined {
  const found = readRecord(home);
  if (found !== undefined && "refused" in found) return linkFor(settings, HOME_STORE);
  return found?.origin;
}

const record = createRecordRule({
  read: () => readRecord(home),
  runs: (pid) => processRuns(pid),
  proves: async (found) => (await proves(found)) === "proved",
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
    if (small) settings.small = shown.getBounds();
    else {
      settings.window = shown.getNormalBounds();
      settings.maximized = shown.isMaximized();
    }
  }
  // A full disk must not stop a window from changing or the app from quitting.
  try {
    saveSettings(settingsFile, settings);
  } catch (error) {
    console.error(`taskville desktop: the settings were not saved: ${(error as Error).message}`);
  }
}

/** The work area of every screen, the primary one first. */
function workAreas(): Electron.Rectangle[] {
  const primary = screen.getPrimaryDisplay();
  const others = screen.getAllDisplays().filter((display) => display.id !== primary.id);
  return [primary, ...others].map((display) => display.workArea);
}

function windowOptions(): Electron.BrowserWindowConstructorOptions {
  const at = shown === undefined ? settings.window : shown.getNormalBounds();
  return {
    ...placeWindow(at, workAreas()),
    minWidth: LEAST.width,
    minHeight: LEAST.height,
    backgroundColor: "#11141a",
    // The menu comes up with Alt on Linux and Windows.
    autoHideMenuBar: true,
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
  // Closing puts the app into the tray. With no tray there is nothing to stay in: it ends the app.
  window.on("close", (event) => {
    clearTimeout(pending);
    remember();
    if (quitting) return;
    if (tray?.drawn !== true) return app.quit();
    event.preventDefault();
    void putAway(window);
  });
  window.on("closed", () => clearTimeout(pending));
  window.webContents.on("page-title-updated", () => {
    if (window === shown) say();
  });
  if (!away) {
    // Maximizing also shows a window, so neither is done to one that is put away.
    if (settings.maximized === true && !small) window.maximize();
    window.show();
  }
  if (small) window.setAlwaysOnTop(true);
  before?.destroy();
  say();
}

/** Tells the tray what is in front now: a city by its title, the app's own page by its state. */
function say(): void {
  if (shown === undefined || shown.isDestroyed()) return;
  if (shown === pageWindow) {
    tray?.update(unanswered ? "lost" : 0);
    return;
  }
  const count = titleSays(shown.webContents.getTitle());
  tray?.update(count);
  tray?.heard(count, shown.isVisible() && BrowserWindow.getFocusedWindow() !== null);
}

/** Closing the window keeps the app in the tray; the first time, that is said. */
async function putAway(window: BrowserWindow): Promise<void> {
  if (settings.toldAboutTray !== true) {
    settings.toldAboutTray = true;
    remember();
    await dialog.showMessageBox(window, {
      type: "info",
      message: "Taskville keeps running.",
      detail:
        "It stays in the tray or menu bar, and Quit there ends it. Starting Taskville again shows the window.",
    });
  }
  if (quitting) return;
  away = true;
  shown?.hide();
}

/** The window in front of the person again, wherever it was. */
function bringBack(): void {
  if (shown === undefined || shown.isDestroyed()) return;
  if (away && !small && settings.maximized === true) shown.maximize();
  away = false;
  if (shown.isMinimized()) shown.restore();
  shown.show();
  shown.focus();
}

/** The same window at the least size and on top, or as it was: nothing is loaded again. */
function setSmall(on: boolean): void {
  if (shown === undefined || shown.isDestroyed() || on === small) return;
  bringBack();
  remember();
  small = on;
  if (on) {
    wasFullScreen = shown.isFullScreen();
    if (wasFullScreen) shown.setFullScreen(false);
    if (shown.isMaximized()) shown.unmaximize();
    const here = screen.getDisplayMatching(shown.getBounds()).workArea;
    shown.setBounds(placeSmall(settings.small, here, workAreas()));
  } else {
    shown.setBounds(placeWindow(settings.window, workAreas()));
    if (settings.maximized === true) shown.maximize();
    if (wasFullScreen) shown.setFullScreen(true);
  }
  shown.setAlwaysOnTop(on);
  menus();
}

let pageWindow: BrowserWindow | undefined;
/** What the app's own page says, or said last. */
let saying: Page = { state: "looking" };
const pageAgain = createLosses();

async function showPage(next: Page): Promise<void> {
  // An app that ends has nothing more to say: its engine's end is no news.
  if (quitting) return;
  saying = next;
  if (pageWindow === undefined || pageWindow.isDestroyed()) {
    pageWindow = createPageWindow(windowOptions());
    const made = pageWindow;
    made.webContents.once("render-process-gone", () => pageLost(made));
  }
  const window = pageWindow;
  await loadPage(window, next);
  // Meanwhile its process died, a city came, or there is something else to say: that is shown.
  if (window !== pageWindow || saying !== next) return;
  unanswered = ["stopped", "failed", "problem"].includes(next.state);
  reveal(window);
  say();
}

/** The process of the app's own page died: a new window says the same. */
function pageLost(window: BrowserWindow): void {
  if (window !== pageWindow || quitting) return;
  pageWindow = undefined;
  if (window !== shown) window.destroy();
  if (pageAgain()) return void showPage(saying);
  void dialog.showMessageBox({
    type: "error",
    message: "Taskville's window stopped working several times in a row.",
    detail: "Quit Taskville and start it again. If it stays so, restart the computer.",
  });
}

/** A city comes: a page of the app's own that is still on its way does not. */
function leavePage(): void {
  const left = pageWindow;
  pageWindow = undefined;
  // One that is in front goes when the city is there.
  if (left !== shown && left?.isDestroyed() === false) left.destroy();
}

/**
 * A city's process has died since the person last asked for one. From then on every load of a city
 * counts, whatever leads to it: `loadOnce` is the one place that all of them go through.
 */
let cityDied = false;
const cityAgain = createLosses();

/** Loads the engine's page in `store`, with the link if one is given, and shows it if paired. */
async function showCity(at: string, store: string, link?: string): Promise<PageState> {
  let state = await loadOnce(at, store, link);
  for (let left = 3; state === "lost" && left > 0; left--) {
    state = await loadOnce(at, store);
    // The code may have been used before the page was lost: then the page is paired by now.
    if (state === "unpaired" && link !== undefined) state = await loadOnce(at, store, link);
  }
  return state;
}

/** The process of the city in front died: it is loaded again. */
async function cityLost(window: BrowserWindow, city: City): Promise<void> {
  if (window !== shown || quitting) return;
  cityDied = true;
  await cityBack(city);
}

/**
 * Loads a city that was in front from the same engine in the same store. Agents may wait at that
 * engine: where it is the app's own, it is ended only if it says that the pairing is over.
 */
async function cityBack(city: City): Promise<void> {
  const state = await showCity(city.at, city.store);
  if (city.store === LINK_STORE && (await takenByHome(city.at))) return;
  if (state === "paired") return;
  if (state === "lost") {
    return showPage({ state: "problem", message: whyNotPaired(state), city });
  }
  if (state !== "unpaired" && own?.link?.origin === city.at) {
    return showPage({ state: "problem", message: LEFT_RUNNING, city });
  }
  return decide();
}

/** The city that the app's own page stands for, if it says that one did not come back. */
const lostCity = () => (saying.state === "problem" ? saying.city : undefined);

async function loadOnce(at: string, store: string, link?: string): Promise<PageState> {
  if (cityDied && !cityAgain()) return "lost";
  const before = origin;
  origin = at;
  const window = createCityWindow(at, store, windowOptions());
  if (store === LINK_STORE) {
    const gone = new Promise<void>((done) => window.webContents.once("destroyed", () => done()));
    linkPages.set(window, { at, gone });
    void gone.then(() => linkPages.delete(window));
  }
  const state = await loadCity(window, link ?? `${at}/`).catch((error: unknown) => {
    window.destroy();
    origin = before;
    throw error;
  });
  if (state === "paired") {
    const city = { at, store };
    window.webContents.once("render-process-gone", () =>
      once(`lost ${window.id}`, () => orSay(() => cityLost(window, city), city)),
    );
    leavePage();
    reveal(window);
    // Not over an app that is in the tray.
    if (store === HOME_STORE && !away) void offerConnect();
  } else {
    window.destroy();
    origin = before;
    if (state === "lost") cityDied = true;
  }
  return state;
}

/**
 * The home's engine, if its city is in front and it proves itself right now; else why not. Only
 * then is a command run against it: the command sends the home's token there.
 */
async function homeCity(): Promise<string | { why: string }> {
  if (shown === undefined || shown === pageWindow) return { why: NO_CITY };
  if (shown.webContents.session === session.fromPartition(LINK_STORE)) return { why: BY_LINK };
  const at = new URL(shown.webContents.getURL()).origin;
  return (await record.allows(at)) ? at : { why: NOT_PROVEN };
}

let connect: ReturnType<typeof createConnect> | undefined;
let offering = false;

/** By itself, once: at the first city of a home that has no project of its own. */
async function offerConnect(): Promise<void> {
  if (settings.connectOffered === true || offering) return;
  offering = true;
  const at = await homeCity();
  if (typeof at === "string") {
    const list = ["project", "list", "--json", "--home", home, "--url", at];
    const command = runTaskville(home, list);
    const step = await command.first;
    command.end();
    // Remembered only when the window comes up: a later home with no project is still offered it.
    // Nor where the app has been put away meanwhile.
    const offer = step.code === 0 && !quitting && !away && !hasOwnProject(step.text);
    if (offer && (await connect?.open(() => !away && !quitting)) === true) {
      settings.connectOffered = true;
      remember();
    }
  }
  offering = false;
}

/**
 * Shows the city of `link`. A pairing that still holds is used as it is; the link goes only to a
 * Taskville page that says it has no session.
 */
async function pairWith(link: PairingLink, store: string): Promise<PageState> {
  const kept = await showCity(link.origin, store);
  if (kept !== "unpaired") return kept;
  return showCity(link.origin, store, link.url);
}

/**
 * The home records the engine at `at`: its record finds it from now on, so a saved link to it goes,
 * and with it whatever the link store holds of that address.
 */
async function dropLink(at: string | undefined): Promise<void> {
  if (at === undefined) return;
  const kept = withoutLink(settings, HOME_STORE, at);
  if (kept !== settings) {
    settings = kept;
    remember();
  }
  turnedAway.add(at);
  // A page holds its session in memory too: it is gone before what is stored of it.
  for (const [window, page] of linkPages) {
    if (page.at !== at) continue;
    if (window === shown) await showPage({ state: "looking" });
    // The page in its place may have been lost on its way: this one goes all the same.
    if (window === shown) {
      remember();
      shown = undefined;
    }
    if (!window.isDestroyed()) window.destroy();
    await page.gone;
  }
  await session.fromPartition(LINK_STORE).clearStorageData({ origin: at });
  turnedAway.delete(at);
}

/** `liveEngine`, and whatever the home names meanwhile loses its link: it is the home's. */
const lookHome = () =>
  lookAtHome({ names: homeAddress, live: () => liveEngine(home), drop: dropLink });

/**
 * After a load from the link store, whatever came of it: a record may name the address by now, or
 * the home be refused. Then the link and what it left go, and an engine is chosen again.
 */
async function takenByHome(at: string): Promise<boolean> {
  if (!turnedAway.has(at) && record.leaves(at)) return false;
  await dropLink(at);
  await decide();
  return true;
}

/** Ends the app's own engine, also one that is starting. It stays the app's until it is gone. */
async function stopOwn(): Promise<void> {
  const engine = own;
  await engine?.stop();
  if (own === engine) own = undefined;
}

/** Says that the app's own engine stopped, if that is still so of what is in front. */
async function sayStopped(engine: OwnEngine): Promise<void> {
  if (!saysStopped(engine, own, shown === pageWindow ? lostCity()?.at : origin)) return;
  own = undefined;
  await showPage({ state: "stopped" });
}

async function startAndShow(): Promise<void> {
  // Asked to end while the engine was looked for: nothing is started.
  if (quitting) return;
  const slow = setTimeout(() => void showPage({ state: "starting" }), 800);
  let link: PairingLink;
  try {
    const engine: OwnEngine = startOwnEngine(
      ["--home", home, ...(portFlag === undefined ? [] : ["--port", portFlag])],
      () => {
        // Ctrl-C in the terminal reaches the engine as well as the app.
        if (!quitting) void queued(() => sayStopped(engine));
      },
    );
    own = engine;
    link = await engine.started;
  } catch (error) {
    clearTimeout(slow);
    await stopOwn();
    // It was ended because the app ends: nothing has failed.
    if (quitting) return;
    // Another start may have won: then there is an engine to show after all.
    if ((await lookHome()) !== undefined) return decide();
    return showPage({ state: "failed", message: (error as Error).message });
  }
  clearTimeout(slow);
  if (quitting) return;
  // Started and not yet paired: whatever comes of the next steps, it stays only if its city shows.
  let state: PageState | undefined;
  try {
    // Whatever a link left of this address, and the link, goes before the app's own engine pairs.
    await dropLink(link.origin);
    // The engine wrote its record before it printed the link.
    state = await pairWith(link, HOME_STORE);
  } finally {
    if (state !== "paired") await stopOwn();
  }
  if (state === "paired") return;
  await showPage({
    state: "failed",
    message: `The engine started, but its page did not pair. ${whyNotPaired(state)}`,
  });
}

/**
 * Runs a step that shows something: where it fails, that is said, and nothing is loaded. With
 * `city`, another try loads that one.
 */
const orSay = (step: () => Promise<void>, city?: City): Promise<void> =>
  step().catch((error: unknown) =>
    showPage({ state: "problem", message: redact(`Nothing was loaded. ${String(error)}`), city }),
  );

const decide = (again = 0): Promise<void> => orSay(() => choose(again));

/** Which engine to show, and shows it. */
async function choose(again: number): Promise<void> {
  if (shut !== undefined) return showPage({ state: "problem", message: shut });
  await stopOwn();
  await dropLink(homeAddress());
  for (const at of turnedAway) await dropLink(at);
  const choice = await chooseEngine({
    recorded: lookHome,
    remembered: () => linkFor(settings, HOME_STORE),
    fallback: lookOrigin(home, portFlag),
    answers: answersAsTaskville,
  });
  if (choice.kind === "refused") return showPage({ state: "problem", message: choice.why });
  if (choice.kind === "old") return showPage({ state: "problem", message: OLD_ENGINE });
  if (choice.kind === "start") return startAndShow();
  if (choice.kind === "ask") return showPage({ state: "ask" });
  const state = await showCity(choice.origin, choice.recorded ? HOME_STORE : LINK_STORE);
  if (!choice.recorded && (await takenByHome(choice.origin))) return;
  if (state === "paired") return;
  // The record went before the page was loaded: look for the engine again.
  if (choice.recorded && again < 2 && !record.live(choice.origin)) return decide(again + 1);
  // Nothing was sent: the record no longer names a start that proves itself.
  if (choice.recorded && !(await record.allows(choice.origin))) {
    return showPage({ state: "problem", message: ENGINE_CHANGED });
  }
  // Only a page that says it holds no session wants a link.
  if (state === "unpaired") {
    return showPage({ state: "ask", keys: record.keyListener(choice.origin) });
  }
  await showPage({ state: "problem", message: whyNotPaired(state) });
}

/** A link from the person. Returns what was wrong with it, or nothing. */
async function useLink(given: string): Promise<string | undefined> {
  if (shut !== undefined) return shut;
  const link = parsePairingLink(given);
  if (link === undefined) {
    return "That is not a pairing link. It looks like http://127.0.0.1:4807/#pair=...";
  }
  // Looked at before anything is asked: a record that goes while an engine answers is still minded.
  const ofHome = record.names(link.origin);
  // Seen to name the address: the link to it goes now, whatever is answered below.
  if (ofHome) await dropLink(link.origin);
  // A home that is refused, or whose engine gives no answer, takes no link at all.
  const found = await lookHome();
  if (found !== undefined && "refused" in found) return found.refused;
  // An engine from before keys is restarted first: a link to another one is no way round that.
  if (found?.proven === false) return OLD_ENGINE;
  /** What is said where nothing was sent to the home's address. */
  const unsent = (running: string) => (record.live(link.origin) ? running : RECORD_NOT_LIVE);
  // An address the home records is the home's: its store, and only for an engine that proves itself.
  if (ofHome) {
    if (record.old(link.origin)) return OLD_ENGINE;
    if (!(await record.allows(link.origin))) return unsent(RECORD_UNPROVEN);
  } else if (!(await answersAsTaskville(link.origin))) {
    return "Nothing answers as Taskville at that address. Is it still running?";
  }
  const state = await pairWith(link, ofHome ? HOME_STORE : LINK_STORE);
  if (!ofHome && (await takenByHome(link.origin))) return undefined;
  if (state !== "paired") {
    if (ofHome && !(await record.allows(link.origin))) return unsent(ENGINE_CHANGED);
    return whyNotPaired(state);
  }
  if (own !== undefined && own.link?.origin !== link.origin) await stopOwn();
  if (!ofHome) {
    settings = withLink(settings, HOME_STORE, link.origin);
    remember();
  }
  return undefined;
}

/** The engine turned the shown page away: if its pairing has ended, pair again. */
async function pairAgain(window: BrowserWindow): Promise<void> {
  // The page hears of it a moment after the request does.
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline && window === shown) {
    if ((await readPage(window, deadline - Date.now())) === "unpaired") {
      if (own !== undefined && own.link?.origin === origin) {
        await stopOwn();
        return orSay(startAndShow);
      }
      return showPage({ state: "revoked", keys: record.keyListener(origin) });
    }
    await new Promise((done) => setTimeout(done, 200));
  }
}

/**
 * Puts `step` in line, unless one of its kind waits there already, however many requests ask. One
 * that has begun may have looked before what is asked for now, so another can wait behind it.
 */
function once(kind: string, step: () => Promise<void>): void {
  if (waiting.has(kind)) return;
  waiting.add(kind);
  void queued(() => {
    waiting.delete(kind);
    return step();
  });
}

/** What the application menu and the tray's menu both have. */
function entries(): Electron.MenuItemConstructorOptions[] {
  const items: Electron.MenuItemConstructorOptions[] = [
    {
      id: "size",
      label: small ? "Full window" : "Small window",
      accelerator: "CmdOrCtrl+Shift+M",
      click: () => setSmall(!small),
    },
    {
      id: "connect",
      label: "Connect a project...",
      accelerator: "CmdOrCtrl+O",
      click: () => void connect?.open(),
    },
  ];
  const at = login;
  if (at !== undefined) {
    items.push({
      id: "login",
      type: "checkbox",
      label: "Open at login",
      // What the system has set, not what was last chosen here.
      checked: at.isOn(),
      // What the click shows: the desktop may have switched it off since the menu was built.
      click: (item) => {
        const why = at.set(item.checked);
        menus();
        if (why !== undefined) void dialog.showMessageBox({ type: "info", message: why });
      },
    });
  }
  return items;
}

/** No more than the app needs: nothing that reloads a page or opens its tools. */
function menu(): Menu {
  const mac = process.platform === "darwin";
  return Menu.buildFromTemplate([
    ...(mac ? [{ role: "appMenu" as const }] : []),
    { label: "File", submenu: mac ? entries() : [...entries(), { role: "quit" as const }] },
    { role: "editMenu" },
    ...(mac ? [{ role: "windowMenu" as const }] : []),
  ]);
}

function menus(): void {
  Menu.setApplicationMenu(menu());
  tray?.refresh();
}

function start(): void {
  settingsFile = join(app.getPath("userData"), "taskville-desktop.json");
  settings = loadSettings(settingsFile);
  // Over the small window where that is on top.
  const over = () => ({ ...windowOptions(), alwaysOnTop: small });
  connect = createConnect({ home, engine: homeCity, windowOptions: over });
  const startedBy = {
    platform: process.platform,
    packaged: app.isPackaged,
    exe: process.execPath,
    node: process.env.TASKVILLE_NODE,
    launcher: join(app.getAppPath(), "scripts/desktop.ts"),
    home,
    port: portFlag,
  };
  // Not offered for a home that is refused: a login would start the app on it.
  if (shut === undefined) {
    login = createLogin(loginCommand(startedBy), () =>
      startProblem(startFiles(startedBy), process.platform),
    );
  }
  tray = createTray({ show: bringBack, entries, quit: () => app.quit() });
  menus();
  // Read again what may have changed outside the app.
  app.on("browser-window-focus", menus);
  const linkStore = session.fromPartition(LINK_STORE);
  const refused = (contents: number) => {
    const window = shown;
    if (window === undefined || window === pageWindow) return;
    if (window.webContents.id === contents) once(`pair ${contents}`, () => pairAgain(window));
  };
  /** The link store may send to whatever the home does not record, in a home that is read. */
  const linkAllows = async (at: string) => {
    if (!turnedAway.has(at) && record.leaves(at)) return true;
    // Recorded or refused since its link: the home's, also if the record goes again. The home
    // decides what is shown, unless a choice has seen to the address by then.
    turnedAway.add(at);
    once("choose", async () => {
      if (turnedAway.size > 0) await decide();
    });
    return false;
  };
  lockCitySession(session.fromPartition(HOME_STORE), () => origin, record.allows, refused);
  // What a page leaves behind (a worker) outlives it: the store has an address only while a page of
  // its own is there.
  const linkOrigin = () =>
    [...linkPages.values()].some((page) => page.at === origin) ? origin : "";
  lockCitySession(linkStore, linkOrigin, linkAllows, refused);
  servePage({
    link: (given) =>
      queued(() => {
        cityDied = false;
        return useLink(given);
      }),
    retry: () => {
      const city = lostCity();
      void queued(() => {
        cityDied = false;
        return city === undefined ? decide() : orSay(() => cityBack(city), city);
      });
    },
  });
  void queued(decide);
}

app.setName("Taskville");
// Windows shows a notification only of an app it can name.
if (process.platform === "win32" && !app.isPackaged) app.setAppUserModelId(process.execPath);
// FedCM fetches from its provider by a way of its own, which the rules for requests do not see.
// Added to what is switched off already: a later switch of a name takes the place of an earlier.
const off = app.commandLine.getSwitchValue("disable-features");
app.commandLine.appendSwitch("disable-features", [off, "FedCm"].filter(Boolean).join(","));
// No name is looked up: the app needs none, and a page's prefetch would tell a resolver of it.
app.commandLine.appendSwitch(
  "host-resolver-rules",
  "MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost",
);
// Chromium would fetch a spelling dictionary from the internet as soon as a session exists;
// turning the checker off later comes too late.
app.on("session-created", (created) => created.setSpellCheckerLanguages([]));
if (!app.requestSingleInstanceLock()) {
  process.stdout.write(
    "Taskville is running already; its window was brought forward. To use another --home or --port, close it first.\n",
  );
  app.quit();
} else {
  // Started again, or its icon in the Mac's dock pressed.
  app.on("second-instance", bringBack);
  app.on("activate", bringBack);
  app.on("web-contents-created", (_event, contents) => {
    contents.on("will-attach-webview", (event) => event.preventDefault());
    contents.setWindowOpenHandler(() => ({ action: "deny" }));
  });
  // Windows come and go while the app decides, and the shown one only hides: it ends on Quit.
  app.on("window-all-closed", () => {});
  // `pnpm desktop` on Windows, where a terminal's Ctrl-C does not reach the app, asks here. Only
  // the process that started the app holds this channel.
  process.on("message", (asked) => {
    if (asked === "quit") app.quit();
  });
  let ended = false; // What ends with the app has ended.
  app.on("before-quit", (event) => {
    if (ended) return;
    // Asked again in the meantime: not yet either.
    if (quitting) return event.preventDefault();
    quitting = true;
    if (shown !== undefined) remember();
    // A change that waits for its yes gets a no; one that is being written is finished first.
    connect?.drop();
    const writing = connect?.writing();
    if (own === undefined && writing === undefined) {
      ended = true;
      return;
    }
    event.preventDefault();
    void Promise.resolve(writing)
      .then(stopOwn)
      .finally(() => {
        ended = true;
        app.quit();
      });
  });
  void app.whenReady().then(start);
}
