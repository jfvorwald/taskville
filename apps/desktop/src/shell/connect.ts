// The window that connects a project (M13.05). The folder is picked in the system's dialog, the
// change shown is what `taskville init` printed, and the yes answers that very run's question. The
// page sends no path and nothing to compare: both are held here, in the run that waits.
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { claudeStart } from "@taskville/cli/src/commands/install-settings.ts";
import { type BrowserWindow, dialog, ipcMain } from "electron";
import {
  CHANGED,
  changedMeanwhile,
  DONE,
  NOT_PROVEN,
  PREVIEW,
  START,
  THERE,
  toStart,
  visible,
  whyNot,
} from "../rules/connect.ts";
import { createPageWindow } from "./page.ts";
import { type Run, runTaskville } from "./taskville-run.ts";

const FILE = fileURLToPath(new URL("./page/connect.html", import.meta.url));
const PRELOAD = fileURLToPath(new URL("./page/connect-preload.js", import.meta.url));
const ADDRESS = pathToFileURL(FILE).href;

/** What the page shows. */
export interface View {
  say: string;
  /** Whether something went wrong, which is read out at once. */
  failed?: boolean;
  /** The line that starts Claude Code so that the app can answer it. */
  start?: string;
  /** What `init` printed, whole. */
  change?: string;
  /** Its question: with one, there is a yes. */
  question?: string;
  /** Whether a folder can be chosen. */
  pick?: boolean;
  /** What the button that writes nothing and closes says. */
  close: "Not now" | "No" | "Close";
}

export interface ConnectDeps {
  home: string;
  /** The home's engine, if its city is in front and it proves itself now; else why not. */
  engine(): Promise<string | { why: string }>;
  windowOptions(): Electron.BrowserWindowConstructorOptions;
}

export function createConnect({ home, engine, windowOptions }: ConnectDeps) {
  let window: BrowserWindow | undefined;
  /** The window's command: at work, or waiting at its question. */
  let run: Run | undefined;
  /** The question that waits for a yes. */
  let asked: { origin: string; folder: string } | undefined;
  /** Every write that is on its way. */
  let writing: Promise<unknown> | undefined;

  /** A no to whatever waits. A run that has its yes is left to finish. */
  function drop(): void {
    asked = undefined;
    if (run?.answered === false) run.end();
    run = undefined;
  }

  /** The folder is connected: `say`, how to start Claude Code there, and what `init` printed. */
  const connected = (say: string, text: string): View => {
    const line = claudeStart(join(home, "bridge-token"), process.platform === "win32");
    return { ...toStart(say, text, line), change: visible(text), pick: true, close: "Close" };
  };
  const failed = (say: string, pick = true): View => ({ say, failed: true, pick, close: "Close" });

  // After each wait, the window that asked is looked for again: nothing is started for one that
  // closed meanwhile.

  /** Runs `init` in `folder` up to its question; `say` goes above what it printed. */
  async function preview(
    asking: BrowserWindow,
    folder: string,
    say: string,
  ): Promise<View | undefined> {
    const origin = await engine();
    if (window !== asking) return undefined;
    if (typeof origin !== "string") return failed(origin.why, false);
    drop();
    const args = ["init", "--ask-first", "--home", home, "--url", origin];
    const command = runTaskville(folder, args);
    run = command;
    const step = await command.first;
    // Closed, or another folder picked, meanwhile.
    if (run !== command) return undefined;
    if (step.ask !== undefined) {
      asked = { origin, folder };
      const question = visible(step.ask);
      return { say, change: visible(step.text), question, pick: true, close: "No" };
    }
    drop();
    if (step.code !== 0) return failed(whyNot(step.code, step.stderr));
    return connected(THERE, step.text);
  }

  async function pick(): Promise<View | undefined> {
    const asking = window;
    if (asking === undefined) return undefined;
    const chosen = await dialog.showOpenDialog(asking, {
      title: "Choose a project's folder",
      properties: ["openDirectory"],
    });
    const folder = chosen.canceled ? undefined : chosen.filePaths[0];
    if (folder === undefined || window !== asking) return undefined;
    return preview(asking, folder, PREVIEW);
  }

  async function yes(): Promise<View | undefined> {
    const asking = window;
    const waiting = asked;
    const command = run;
    if (asking === undefined || waiting === undefined || command === undefined) return undefined;
    asked = undefined;
    // Looked at again: the run sends the home's token to the address it began with.
    const origin = await engine();
    if (window !== asking || run !== command) return undefined;
    if (origin !== waiting.origin) {
      drop();
      return failed(typeof origin === "string" ? NOT_PROVEN : origin.why);
    }
    const done = command.yes();
    writing = Promise.all([writing, done]);
    const step = await done;
    if (run !== command) return undefined;
    drop();
    if (changedMeanwhile(step.code, step.stderr)) return preview(asking, waiting.folder, CHANGED);
    if (step.code !== 0) return failed(whyNot(step.code, step.stderr));
    return connected(DONE, step.text);
  }

  async function first(): Promise<View> {
    const origin = await engine();
    if (typeof origin !== "string") return { say: origin.why, close: "Close" };
    return { say: START, pick: true, close: "Not now" };
  }

  /** Calls of this window's own page, and of nothing else. */
  const own = (event: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent) =>
    event.sender === window?.webContents && event.senderFrame?.url.startsWith(ADDRESS) === true;
  for (const [name, step] of Object.entries({ view: first, pick, yes })) {
    ipcMain.handle(`taskville:connect-${name}`, (event) => (own(event) ? step() : undefined));
  }
  ipcMain.on("taskville:connect-close", (event) => {
    if (own(event)) window?.close();
  });

  /** Of a window on its way that was only offered: whether it is still to show. */
  let offered: (() => boolean) | undefined;

  return {
    /**
     * One window at a time: the one there is comes forward. Whether one is on the screen. With
     * `stillWanted` the window is offered, not asked for: it shows only if that still holds when
     * its page is there, unless it is asked for meanwhile.
     */
    async open(stillWanted?: () => boolean): Promise<boolean> {
      if (window !== undefined) {
        if (stillWanted === undefined) offered = undefined;
        window.focus();
        return window.isVisible();
      }
      const opened = createPageWindow(
        { ...windowOptions(), width: 640, height: 640, title: "Connect a project" },
        PRELOAD,
      );
      window = opened;
      offered = stillWanted;
      opened.on("closed", () => {
        window = undefined;
        drop();
      });
      // With its page gone nobody can say yes or no: it closes, which is a no.
      opened.webContents.once("render-process-gone", () => opened.destroy());
      try {
        await opened.loadFile(FILE);
        if (offered?.() === false) {
          opened.destroy();
          return false;
        }
        opened.show();
        return true;
      } catch {
        // Closed meanwhile, or not loaded: the next one asked for is a new one.
        if (!opened.isDestroyed()) opened.destroy();
        return false;
      }
    },
    drop,
    /** Ends when every write has; undefined where there was none. */
    writing: (): Promise<unknown> | undefined => writing,
  };
}
