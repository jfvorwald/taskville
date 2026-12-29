// Open at login (M13.06), off until chosen. What the system has set is read each time it is shown:
// nothing of it is remembered by the app.
import { lstatSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import { app } from "electron";
import { desktopEntry, readEntry } from "../rules/autostart.ts";

export interface Login {
  isOn(): boolean;
  /** Returns why it was not done, or nothing. */
  set(on: boolean): string | undefined;
}

/** Why what a login would start may not be started then, or nothing. */
type Refusal = () => string | undefined;

const notOn = (why: string) => `Open at login was not turned on: ${why}`;

/** Linux: one file in the desktop's autostart folder, touched only if Taskville wrote it. */
function autostart(command: string[], refusal: Refusal): Login {
  const set = process.env.XDG_CONFIG_HOME;
  const config = set !== undefined && isAbsolute(set) ? set : join(homedir(), ".config");
  const file = join(config, "autostart", "taskville.desktop");
  const read = () => {
    try {
      // A link or a folder of that name is nothing Taskville made.
      return lstatSync(file).isFile() ? readEntry(readFileSync(file, "utf8"), command) : "theirs";
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === "ENOENT" ? "none" : "theirs";
    }
  };
  return {
    isOn: () => read() === "on",
    set(on) {
      const now = read();
      if (now === "theirs") {
        return `${file} was not written by Taskville, so it is left as it is.`;
      }
      const why = on ? refusal() : undefined;
      if (why !== undefined) return notOn(why);
      try {
        if (!on) rmSync(file, { force: true });
        else {
          mkdirSync(dirname(file), { recursive: true });
          writeFileSync(file, desktopEntry(command), { flag: now === "none" ? "wx" : "w" });
        }
      } catch (error) {
        return `Open at login was not changed: ${(error as Error).message}`;
      }
      return undefined;
    },
  };
}

/** macOS and Windows keep their own list of what starts at login. */
function loginItem([path, ...args]: string[], refusal: Refusal): Login {
  // Windows joins them into one line: what holds a space is quoted.
  const quoted = (text: string) => (text.includes(" ") ? `"${text}"` : text);
  const at =
    process.platform === "win32" ? { path: path as string, args: args.map(quoted) } : undefined;
  return {
    isOn: () => app.getLoginItemSettings(at).openAtLogin,
    set(on) {
      const why = on ? refusal() : undefined;
      if (why !== undefined) return notOn(why);
      app.setLoginItemSettings({ openAtLogin: on, ...at });
      return undefined;
    },
  };
}

export const createLogin = (command: string[] | undefined, refusal: Refusal): Login | undefined => {
  if (command === undefined) return undefined;
  return process.platform === "linux" ? autostart(command, refusal) : loginItem(command, refusal);
};
