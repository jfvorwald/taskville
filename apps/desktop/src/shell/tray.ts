// The tray or menu bar icon, its menu and the notifications (M13.06). The number comes from the
// city's title and from nothing else; a tray and a notification only ever show the window.
import { fileURLToPath } from "node:url";
import { app, Menu, Notification, Tray } from "electron";
import { type Count, createNews, iconName, LOST, notice, words } from "../rules/tray.ts";

// Under `page/`: a built app keeps what is there beside its one file of code.
const ICONS = new URL("./page/tray/", import.meta.url);
const icon = (name: string) => fileURLToPath(new URL(`${name}.png`, ICONS));

export interface TrayDeps {
  show(): void;
  /** The menu's entries that the application menu has too. */
  entries(): Electron.MenuItemConstructorOptions[];
  quit(): void;
}

/**
 * GTK ends the process that makes a tray where it has no display: under Chromium's headless
 * platform, and where none is named.
 */
const canDraw = () =>
  process.platform !== "linux" ||
  (app.commandLine.getSwitchValue("ozone-platform") !== "headless" &&
    Boolean(process.env.DISPLAY || process.env.WAYLAND_DISPLAY));

export function createTray({ show, entries, quit }: TrayDeps) {
  // A Mac colours a template image itself and writes the number beside it.
  const mac = process.platform === "darwin";
  const tray = canDraw() ? new Tray(icon(mac ? "trayTemplate" : "tray")) : undefined;
  let count: Count = 0;
  /** Held so that a click still finds it. */
  let shownNote: Notification | undefined;

  function menu(): void {
    if (tray === undefined) return;
    const lost: Electron.MenuItemConstructorOptions[] =
      count === "lost" ? [{ label: LOST, enabled: false }, { type: "separator" }] : [];
    tray.setContextMenu(
      Menu.buildFromTemplate([
        ...lost,
        { id: "show", label: "Show Taskville", click: show },
        ...entries(),
        { type: "separator" },
        { id: "quit", label: "Quit", click: quit },
      ]),
    );
  }

  const news = createNews((grown) => {
    if (!Notification.isSupported()) return;
    shownNote = new Notification({ title: notice(grown) });
    shownNote.on("click", show);
    shownNote.show();
  });

  function update(said: Count): void {
    count = said;
    if (tray === undefined) return;
    if (mac) tray.setTitle(typeof said === "number" && said > 0 ? String(said) : "");
    else tray.setImage(icon(iconName(said)));
    tray.setToolTip(words(said));
    menu();
  }

  tray?.on("click", show);
  update(0);
  return {
    /** Whether there is a tray to stay in. A desktop that shows none is not told apart. */
    drawn: tray !== undefined,
    update,
    /** The menu again, after what it shows has changed. */
    refresh: menu,
    /** What a city's title said, and whether a window of the app was in front. */
    heard: news,
  };
}
