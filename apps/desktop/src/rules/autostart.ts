// Open at login (M13.06): what is started, and on Linux the autostart file that says so.
import { isAbsolute, posix } from "node:path";
import { programProblem } from "@taskville/cli/src/commands/install-files.ts";
import { programCheck } from "@taskville/engine/src/config/private-files.ts";

/** Marks a file as one Taskville wrote: only such a file is changed or removed. */
const OURS = "X-Taskville-Autostart=true";

/** A word of `Exec`, quoted as the Desktop Entry Specification has it, then as a string value. */
const word = (text: string) =>
  `"${text
    .replace(/["`$\\]/g, "\\$&")
    .replace(/\\/g, "\\\\")
    .replace(/%/g, "%%")}"`;

const exec = (command: readonly string[]) => `Exec=${command.map(word).join(" ")}`;

export const desktopEntry = (command: readonly string[]): string =>
  [
    "[Desktop Entry]",
    "Type=Application",
    "Name=Taskville",
    'Comment=Written by Taskville. Turn off "Open at login" there to remove it.',
    exec(command),
    "Terminal=false",
    OURS,
    "",
  ].join("\n");

/**
 * What a file of that name is: none, not ours, or ours and on or off. Off is one that the desktop
 * has switched off, and one that starts something else: an app that was there before a move.
 */
export function readEntry(
  text: string | undefined,
  command: readonly string[],
): "none" | "on" | "off" | "theirs" {
  if (text === undefined) return "none";
  const lines = text.split("\n");
  if (!lines.includes(OURS)) return "theirs";
  const off = ["Hidden=true", "X-GNOME-Autostart-enabled=false"];
  if (!lines.includes(exec(command))) return "off";
  return lines.some((line) => off.includes(line)) ? "off" : "on";
}

export interface Start {
  platform: NodeJS.Platform;
  /** A built app, which starts itself. */
  packaged: boolean;
  exe: string;
  /** The Node `pnpm desktop` runs under, and this checkout's launcher. */
  node: string | undefined;
  launcher: string;
  home: string;
  port: string | undefined;
}

/**
 * A built Linux app is started by the script of its name beside the program, which says what
 * Chromium's sandbox needs; the program itself would pass it by.
 */
const builtStart = ({ platform, exe }: Start) =>
  platform === "linux" ? posix.join(posix.dirname(exe), "Taskville") : exe;

/** A file that runs at login: `run` where it is started itself. */
export interface Started {
  path: string;
  run: boolean;
}

/** What a login runs: each has to be one that no other account can put something else in place of. */
export function startFiles(start: Start): Started[] {
  const { packaged, exe, node, launcher } = start;
  if (!packaged) {
    return [
      { path: node ?? "", run: true },
      { path: launcher, run: false },
    ];
  }
  // The script, and the program it starts.
  return [...new Set([builtStart(start), exe])].map((path) => ({ path, run: true }));
}

/** macOS's group `admin`, which may write `/Applications`. */
const MAC_ADMINS = 80;

/**
 * Why one of `files` may not be started at login, in the words of the check that the installer
 * makes of what hooks run. On Windows that check asks PowerShell: ask only when something is chosen.
 */
export function startProblem(
  files: readonly Started[],
  platform: NodeJS.Platform,
): string | undefined {
  for (const { path, run } of files) {
    let why: string | undefined;
    if (platform === "win32") {
      const found = programCheck(path);
      why = "problem" in found ? found.problem : undefined;
    } else {
      why = programProblem(path, { run, admins: platform === "darwin" ? MAC_ADMINS : undefined });
    }
    if (why !== undefined) return why;
  }
  return undefined;
}

/**
 * The command that starts this app again as it was started, by full paths; undefined where login
 * cannot do that. macOS takes no arguments for a login item, so a checkout cannot be one there.
 */
export function loginCommand(start: Start): string[] | undefined {
  const { packaged, node, port } = start;
  if (!packaged && (start.platform === "darwin" || node === undefined || !isAbsolute(node))) {
    return undefined;
  }
  const command = [
    ...(packaged ? [builtStart(start)] : [node as string, start.launcher]),
    "--home",
    start.home,
    ...(port === undefined ? [] : ["--port", port]),
  ];
  // A line break would end the line of the file it is written in.
  return command.some((one) => /\p{Cc}/u.test(one)) ? undefined : command;
}
