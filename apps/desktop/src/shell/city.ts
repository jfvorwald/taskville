// The city's window: the engine's page, one origin, and nothing else. No preload, no Node.
import { BrowserWindow, type Session, shell } from "electron";
import { isEngineAddress, mayRequest, outsideLink, permits } from "../rules/address.ts";

/**
 * What the engine's page shows, read from outside it: in a world of its own, so the page can
 * neither see the question nor change the answer's functions.
 */
const PAGE_STATE = `(() => {
  const root = document.getElementById("root");
  if (root === null || root.firstElementChild === null) return "loading";
  return document.querySelector('[data-testid="pairing-notice"]') === null ? "paired" : "unpaired";
})()`;
const OWN_WORLD = 999;
const PAGE_LIMIT_MS = 20_000;

export type PageState = "paired" | "unpaired" | "unreachable";

export async function readPage(window: BrowserWindow): Promise<PageState | "loading"> {
  if (window.isDestroyed()) return "unreachable";
  return window.webContents
    .executeJavaScriptInIsolatedWorld(OWN_WORLD, [{ code: PAGE_STATE }])
    .catch(() => "loading") as Promise<PageState | "loading">;
}

/** Loads `address` and waits until the page has settled on a city or on "Not paired". */
export async function loadCity(window: BrowserWindow, address: string): Promise<PageState> {
  try {
    // The address may carry the one-time code: the error would repeat it, so it is dropped.
    await window.loadURL(address);
  } catch {
    return "unreachable";
  }
  const deadline = Date.now() + PAGE_LIMIT_MS;
  while (Date.now() < deadline && !window.isDestroyed()) {
    const state = await readPage(window);
    if (state !== "loading") return state;
    await new Promise((done) => setTimeout(done, 100));
  }
  return "unreachable";
}

/**
 * Rules of the profile the city runs in. `origin` is asked each time; `refusedByEngine` hears of
 * every request of a window that the engine turned away for want of a pairing.
 */
export function lockCitySession(
  session: Session,
  origin: () => string,
  refusedByEngine: (webContentsId: number) => void,
): void {
  session.setPermissionRequestHandler((_contents, permission, answer, details) => {
    answer(permits(permission, details.requestingUrl, origin()));
  });
  session.setPermissionCheckHandler((_contents, permission, requester) =>
    permits(permission, requester, origin()),
  );
  session.setDevicePermissionHandler(() => false);
  session.on("will-download", (event) => event.preventDefault());
  // Chromium would fetch a dictionary from the internet for the first text field.
  session.setSpellCheckerEnabled(false);
  session.webRequest.onBeforeRequest((details, answer) => {
    answer({ cancel: !mayRequest(details.url, origin()) });
  });
  session.webRequest.onCompleted((details) => {
    if (details.statusCode === 401 && details.webContentsId !== undefined) {
      refusedByEngine(details.webContentsId);
    }
  });
}

function openOutside(address: string): void {
  const link = outsideLink(address);
  if (link !== undefined) void shell.openExternal(link).catch(() => {});
}

export function createCityWindow(
  origin: string,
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
    },
  });
  const contents = window.webContents;
  contents.on("will-navigate", (event) => {
    if (isEngineAddress(event.url, origin)) return;
    event.preventDefault();
    openOutside(event.url);
  });
  contents.on("will-redirect", (event) => {
    if (!isEngineAddress(event.url, origin)) event.preventDefault();
  });
  contents.on("will-frame-navigate", (event) => {
    if (!event.isMainFrame && !isEngineAddress(event.url, origin)) event.preventDefault();
  });
  contents.setWindowOpenHandler(({ url }) => {
    openOutside(url);
    return { action: "deny" };
  });
  return window;
}
