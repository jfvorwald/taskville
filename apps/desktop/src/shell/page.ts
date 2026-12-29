// The app's own page: asking for a link, and saying what went wrong. The only page with a bridge.
import { fileURLToPath, pathToFileURL } from "node:url";
import { BrowserWindow, ipcMain, session } from "electron";

const FILE = fileURLToPath(new URL("./page/index.html", import.meta.url));
const PRELOAD = fileURLToPath(new URL("./page/preload.js", import.meta.url));
const ADDRESS = pathToFileURL(FILE).href;
const PARTITION = "taskville-page";

/** An engine's page, and the store it is loaded in. */
export interface City {
  at: string;
  store: string;
}

export type Page =
  | { state: "starting" }
  /** In place of a link's page that is taken away, while an engine is chosen again. */
  | { state: "looking" }
  | { state: "ask"; keys?: boolean | undefined }
  | { state: "revoked"; keys?: boolean | undefined }
  | { state: "failed"; message: string }
  /**
   * An engine whose page could not be shown, and not for want of a link. With `city`, another try
   * loads that one again, and no engine is chosen.
   */
  | { state: "problem"; message: string; city?: City | undefined }
  | { state: "stopped" };

/** The two calls of the bridge, taken from the app's own page only. */
export function servePage(handlers: {
  link(text: string): Promise<string | undefined>;
  retry(): void;
}): void {
  const own = (event: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent) =>
    event.senderFrame?.url.startsWith(ADDRESS) === true;
  ipcMain.handle("taskville:link", (event, text: unknown) =>
    own(event) && typeof text === "string" ? handlers.link(text) : undefined,
  );
  ipcMain.on("taskville:retry", (event) => {
    if (own(event)) handlers.retry();
  });
  const closed = session.fromPartition(PARTITION);
  closed.setPermissionRequestHandler((_contents, _permission, answer) => answer(false));
  closed.setPermissionCheckHandler(() => false);
  closed.setSpellCheckerEnabled(false);
  closed.webRequest.onBeforeRequest((details, answer) => {
    answer({ cancel: !details.url.startsWith("file:") });
  });
}

export function createPageWindow(
  options: Electron.BrowserWindowConstructorOptions,
  preload = PRELOAD,
): BrowserWindow {
  const window = new BrowserWindow({
    ...options,
    show: false,
    title: "Taskville",
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: false,
      spellcheck: false,
      partition: PARTITION,
      preload,
    },
  });
  window.webContents.on("will-navigate", (event) => event.preventDefault());
  return window;
}

export async function loadPage(window: BrowserWindow, page: Page): Promise<void> {
  const query: Record<string, string> = { state: page.state };
  if (page.state === "failed" || page.state === "problem") query.message = page.message;
  if ((page.state === "ask" || page.state === "revoked") && page.keys !== undefined) {
    query.keys = page.keys ? "yes" : "no";
  }
  // It fails when another page is asked for meanwhile, or when the window's process dies. Whoever
  // shows the window hears of the second by `render-process-gone`.
  await window.loadFile(FILE, { query }).catch(() => {});
}
