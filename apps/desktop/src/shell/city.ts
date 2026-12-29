// The city's window: the engine's page, one origin, and nothing else. No preload, no Node.
import { BrowserWindow, type Session, shell } from "electron";
import { isEngineAddress, mayRequest, outsideLink, permits } from "../rules/address.ts";
import { createGesture } from "../rules/gesture.ts";
import { type PageState, pageState } from "../rules/page.ts";
import { within } from "../rules/within.ts";

/**
 * What the engine's page says of itself, read from outside it: in a world of its own, so the page
 * can neither see the question nor change the answer's functions.
 */
const PAGE_MARK = 'document.documentElement.dataset.session ?? ""';
const OWN_WORLD = 999;
/** For the whole load: a page that never finishes must not run hidden without end. */
const PAGE_LIMIT_MS = 20_000;

/** The page's answer, or "loading" if none comes within `ms`: a page that loops gives none. */
export async function readPage(window: BrowserWindow, ms: number): Promise<PageState | "loading"> {
  if (window.isDestroyed()) return "absent";
  const asked = window.webContents
    .executeJavaScriptInIsolatedWorld(OWN_WORLD, [{ code: PAGE_MARK }])
    .then(
      (mark: unknown) => pageState(String(mark)),
      () => "loading" as const,
    );
  return within(asked, ms, "loading" as const);
}

/** Loads `address` and waits until the page has said what it is, or its process has died. */
export async function loadCity(window: BrowserWindow, address: string): Promise<PageState> {
  const gone = new Promise<"lost">((done) => {
    window.webContents.once("render-process-gone", () => done("lost"));
  });
  const state = await Promise.race([gone, load(window, address)]);
  // Chromium ends the load as failed a moment before it says that the process is gone.
  return state === "absent" ? within(gone, 250, state) : state;
}

async function load(window: BrowserWindow, address: string): Promise<PageState> {
  const contents = window.webContents;
  // Whatever held this port before may have left a service worker or a cached script that would
  // answer in the engine's place. The pairing, in localStorage, stays.
  await contents.session.clearStorageData({ storages: ["serviceworkers", "cachestorage"] });
  await contents.session.clearCache();
  let status = 0;
  contents.on("did-navigate", (_event, _url, code) => {
    status = code;
  });
  const deadline = Date.now() + PAGE_LIMIT_MS;
  const loaded = await within(
    // The address may carry the one-time code: the error would repeat it, so it is dropped.
    window.loadURL(address).then(
      () => "loaded" as const,
      () => "failed" as const,
    ),
    PAGE_LIMIT_MS,
    "late" as const,
  );
  if (loaded === "late") return "silent";
  if (loaded === "failed" || status >= 400) return "absent";
  while (Date.now() < deadline && !window.isDestroyed()) {
    const state = await readPage(window, deadline - Date.now());
    if (state !== "loading") return state;
    await new Promise((done) => setTimeout(done, 100));
  }
  return "silent";
}

/** What each city window's person has just pressed. */
const gestures = new WeakMap<Electron.WebContents, ReturnType<typeof createGesture>>();

const pressed = (contents: Electron.WebContents | null) =>
  contents !== null && gestures.get(contents)?.recent() === true;

/**
 * Rules of a store the city runs in. `origin` is asked each time; `allows` says whether this store
 * may send to it now; `refusedByEngine` hears of every request of a window that the engine turned
 * away for want of a pairing.
 */
export function lockCitySession(
  session: Session,
  origin: () => string,
  allows: (origin: string) => Promise<boolean>,
  refusedByEngine: (webContentsId: number) => void,
): void {
  session.setPermissionRequestHandler((contents, permission, answer, details) => {
    const from = details.requestingUrl;
    answer(permits(permission, from, origin(), details.isMainFrame, pressed(contents)));
  });
  session.setPermissionCheckHandler((contents, permission, requester, details) =>
    permits(permission, requester, origin(), details.isMainFrame, pressed(contents)),
  );
  session.setDevicePermissionHandler(() => false);
  session.on("will-download", (event) => event.preventDefault());
  // Chromium would fetch a dictionary from the internet for the first text field.
  session.setSpellCheckerEnabled(false);
  session.webRequest.onBeforeRequest((details, answer) => {
    if (!mayRequest(details.url, origin())) answer({ cancel: true });
    else if (!details.url.startsWith("http:")) answer({ cancel: false });
    else {
      void allows(origin()).then(
        (allowed) => answer({ cancel: !allowed }),
        () => answer({ cancel: true }),
      );
    }
  });
  session.webRequest.onCompleted((details) => {
    if (details.statusCode === 401 && details.webContentsId !== undefined) {
      refusedByEngine(details.webContentsId);
    }
  });
}

/** Hands a link of the page to the system, if a person has just pressed something. */
function openOutside(address: string, gesture: ReturnType<typeof createGesture>): void {
  const link = outsideLink(address);
  if (link !== undefined && gesture.take()) void shell.openExternal(link).catch(() => {});
}

export function createCityWindow(
  origin: string,
  partition: string,
  options: Electron.BrowserWindowConstructorOptions,
): BrowserWindow {
  const window = new BrowserWindow({
    ...options,
    show: false,
    title: "Taskville",
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
      webviewTag: false,
      spellcheck: false,
      partition,
    },
  });
  const contents = window.webContents;
  const gesture = createGesture();
  gestures.set(contents, gesture);
  contents.on("input-event", (_event, input) => gesture.input(input.type, input.modifiers));
  // A page that asks to be asked before leaving does not keep the window open.
  contents.on("will-prevent-unload", (event) => event.preventDefault());
  contents.on("will-navigate", (event) => {
    if (isEngineAddress(event.url, origin)) return;
    event.preventDefault();
    openOutside(event.url, gesture);
  });
  contents.on("will-redirect", (event) => {
    if (!isEngineAddress(event.url, origin)) event.preventDefault();
  });
  contents.on("will-frame-navigate", (event) => {
    if (!event.isMainFrame && !isEngineAddress(event.url, origin)) event.preventDefault();
  });
  contents.setWindowOpenHandler(({ url }) => {
    openOutside(url, gesture);
    return { action: "deny" };
  });
  return window;
}
