import { randomUUID } from "node:crypto";
import {
  accessSync,
  closeSync,
  constants,
  fchmodSync,
  fstatSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  writeSync,
} from "node:fs";
import { basename, dirname, isAbsolute, join } from "node:path";
import { CliError, EXIT } from "../errors.ts";

// File handling for `taskville install claude-code` (#29): reading settings without following
// surprises, atomic writes that keep the file's mode, the backup kept for uninstall, and the shim
// copy in the Taskville home.

const fail = (message: string): never => {
  throw new CliError(EXIT.failure, message);
};

const lstatOrUndefined = (path: string) => {
  try {
    return lstatSync(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
};

export interface SettingsTarget {
  /** The path shown to the user (a symlink's own path when one was followed). */
  shown: string;
  /** The regular file actually read and written. */
  path: string;
}

/**
 * User scope: `<CLAUDE_CONFIG_DIR or $HOME/.claude>/settings.json`. A symlinked file (dotfiles) is
 * followed, and its target is written in place so the link survives (decision #190 D2).
 */
export function userSettingsTarget(configDir: string, file = "settings.json"): SettingsTarget {
  const shown = join(configDir, file);
  const stat = lstatOrUndefined(shown);
  if (stat?.isSymbolicLink()) {
    let path: string;
    try {
      path = realpathSync(shown);
    } catch {
      return fail(`settings file ${shown} is a symlink to a missing file; create the target first`);
    }
    return { shown, path };
  }
  return { shown, path: shown };
}

/**
 * Project scope: `<project>/.claude/settings.local.json` (decision #190 D1); the Codex installer
 * (A1.02) passes `.codex` and `hooks.json`. A symlinked `.claude`
 * or settings file is refused: a cloned repository could aim it at another file (D2).
 */
export function projectSettingsTarget(
  projectDir: string,
  dirName = ".claude",
  file = "settings.local.json",
): SettingsTarget {
  const project = lstatOrUndefined(projectDir);
  if (project === undefined || (!project.isDirectory() && !project.isSymbolicLink())) {
    fail(`project directory ${projectDir} does not exist`);
  }
  const dir = join(projectDir, dirName);
  if (lstatOrUndefined(dir)?.isSymbolicLink())
    fail(`${dir} is a symlink; refusing to write through it`);
  const path = join(dir, file);
  if (lstatOrUndefined(path)?.isSymbolicLink())
    fail(`${path} is a symlink; refusing to write through it`);
  return { shown: path, path };
}

export interface FileState {
  /** File contents, or undefined when the file does not exist. */
  text: string | undefined;
  /** The same as they are on disk. */
  bytes: Buffer | undefined;
  mode: number | undefined;
}

/** Reads a regular file without blocking on a FIFO; undefined bytes when it does not exist. */
export function readBytes(path: string): Omit<FileState, "text"> {
  let fd: number;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | (constants.O_NONBLOCK ?? 0));
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return { bytes: undefined, mode: undefined };
    if (code === "ELOOP") return fail(`${path} is a symlink; refusing to read through it`);
    return fail(`cannot read ${path} (${(error as Error).message})`);
  }
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) fail(`${path} is not a regular file`);
    return { bytes: readFileSync(fd), mode: stat.mode & 0o7777 };
  } finally {
    closeSync(fd);
  }
}

const UTF8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

/**
 * A file that is rewritten or copied, read as UTF-8 and no other way: what another encoding holds
 * would be lost in the new file.
 */
export function readState(path: string, windows = false): FileState {
  const state = readBytes(path);
  if (state.bytes === undefined) return { ...state, text: undefined };
  try {
    return { ...state, text: UTF8.decode(state.bytes) };
  } catch {
    const how = windows
      ? " without a byte order mark (Windows PowerShell 5.1 writes other encodings by default)"
      : "";
    return fail(
      `${path} is not UTF-8 text, so it was left as it is; save it as UTF-8${how} and run the command again`,
    );
  }
}

/**
 * Writes `text` to `path` atomically: a new file in the same directory, flushed, then renamed
 * over the old one. `mode` is the old file's (0600 for a new file).
 */
export function writeAtomic(path: string, text: string, mode: number | undefined): void {
  const dir = dirname(path);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const temp = join(dir, `.${basename(path)}.taskville-${randomUUID()}.tmp`);
  const fd = openSync(
    temp,
    constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
    0o600,
  );
  try {
    writeSync(fd, text);
    // fchmod after creation so the umask cannot narrow or widen the kept mode.
    fchmodSync(fd, mode ?? 0o600);
    fsyncSync(fd);
    closeSync(fd);
    renameSync(temp, path);
  } catch (error) {
    try {
      closeSync(fd);
    } catch {
      // already closed
    }
    rmSync(temp, { force: true });
    throw error;
  }
}

/** Removes `path` if it is a regular file (never follows a symlink). */
export function removeFile(path: string): void {
  const stat = lstatOrUndefined(path);
  if (stat === undefined) return;
  if (!stat.isFile()) fail(`${path} is not a regular file; not removing it`);
  rmSync(path);
}

/** The backup of the settings file as it was before the first install, kept next to it. */
export const backupPath = (settingsPath: string) => `${settingsPath}.taskville-backup`;

/**
 * Creates the backup if there is none. An empty backup means "the file did not exist": install
 * refuses an empty settings file (not valid JSON), so a real original is never empty.
 */
export function writeBackupOnce(settingsPath: string, original: FileState): void {
  const path = backupPath(settingsPath);
  if (lstatOrUndefined(path) !== undefined) return;
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  let fd: number;
  try {
    fd = openSync(
      path,
      constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
      0o600,
    );
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return;
    throw error;
  }
  try {
    // The bytes that were read, never text decoded from them.
    writeSync(fd, original.bytes ?? Buffer.alloc(0));
    fsyncSync(fd);
    fchmodSync(fd, original.mode ?? 0o600);
  } finally {
    closeSync(fd);
  }
}

/** What `writeBackupOnce` would do, for the preview: a line, or none when a backup is there. */
export function backupPreview(settingsPath: string, original: FileState): string[] {
  const path = backupPath(settingsPath);
  if (lstatOrUndefined(path) !== undefined) return [];
  return [
    original.text === undefined
      ? `Backup: note in ${path} that there was no file`
      : `Backup: keep the file as it is in ${path}`,
  ];
}

/** The backup's contents, or undefined when there is none (or it is not a regular file). */
export function readBackup(settingsPath: string, windows = false): string | undefined {
  const path = backupPath(settingsPath);
  const stat = lstatOrUndefined(path);
  if (stat === undefined || !stat.isFile()) return undefined;
  return readState(path, windows).text;
}

/** The part of `fs.Stats` the private-directory rule reads (injectable in tests). */
export interface StatLike {
  uid: number;
  gid?: number;
  mode: number;
  isDirectory(): boolean;
  isSymbolicLink(): boolean;
}

const GROUP_OTHER_WRITE = 0o022;
const STICKY = 0o1000;

/**
 * Why `path` may not be used as a private Taskville directory, or undefined when it may. The
 * engine's rule (`ensurePrivateDir` in apps/engine/src/config/home.ts: no symlink, a directory,
 * owned by this user) plus no group or other write. The engine tightens a loose mode with chmod;
 * the installer only refuses, because a refusal must change nothing. That, and the parent check
 * below, is why this mirrors the engine's check rather than importing it: the engine's function
 * creates, chmods and throws `HomeError`, and is not exported.
 */
export function privateDirProblem(
  path: string,
  stat: StatLike,
  uid: number | undefined,
): string | undefined {
  if (stat.isSymbolicLink()) return `${path} is a symlink; refusing to use it`;
  if (!stat.isDirectory()) return `${path} is not a directory`;
  if (uid !== undefined && stat.uid !== uid) return `${path} is owned by another user`;
  if ((stat.mode & GROUP_OTHER_WRITE) !== 0) {
    return `${path} is writable by group or other (mode ${(stat.mode & 0o777).toString(8)}); run chmod 700 ${path} first`;
  }
  return undefined;
}

export interface ParentView {
  lstat(path: string): StatLike | undefined;
  readlink(path: string): string;
}

const realView: ParentView = {
  lstat: (path) => {
    try {
      return lstatSync(path);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ENOENT" || code === "ENOTDIR") return undefined;
      throw error;
    }
  },
  readlink: (path) => readlinkSync(path),
};

const MAX_SYMLINK_HOPS = 40;

/**
 * Why a directory above `path` lets another account replace it, or undefined. Whoever can write a
 * directory, or owns it, can rename the Taskville home away and put their own, with their own
 * shim, in its place; whoever owns a symlink on the way can re-aim it. So the walk goes component
 * by component from `/`, following every symlink to its target (and that target's own links), and
 * requires each directory passed through to be owned by root or this user and not writable by
 * group or other, and each symlink to be owned by root or this user. A sticky bit (like /tmp)
 * excuses the write bits, never the owner. It does not excuse them for a program that later hooks
 * run (`allowSticky` false): once that file is cleaned up, anyone can take its name. The walk stops at the first component that does not
 * exist yet (the home may be created later); the home itself is judged by `privateDirProblem`.
 * `admins` is a group that administers the computer, as macOS has one: what only its members may
 * write, they could replace without it.
 */
export function parentDirProblem(
  path: string,
  view: ParentView = realView,
  uid: number | undefined = process.getuid?.(),
  allowSticky = true,
  admins?: number,
): string | undefined {
  const split = (p: string) => p.split("/").filter((part) => part !== "");
  const trusted = (stat: StatLike) => uid === undefined || stat.uid === uid || stat.uid === 0;
  let rest = split(path);
  let current = "/";
  let hops = 0;
  // An ancestor directory is unsafe when someone else owns it or can write it without the sticky bit.
  const dirProblem = (dir: string, stat: StatLike) => {
    if (!trusted(stat)) return `${dir} is owned by another user, who could replace ${path}`;
    if (!othersWrite(stat, admins)) return undefined;
    if ((stat.mode & STICKY) !== 0) {
      return allowSticky
        ? undefined
        : `${dir} is writable by other accounts, so one of them could put their own file in the place of ${path} once it is gone`;
    }
    return `${dir} is writable by other accounts and is not sticky, so one of them could replace ${path}; run chmod go-w ${dir} first`;
  };
  const rootStat = view.lstat("/");
  if (rootStat !== undefined && rest.length > 0) {
    const problem = dirProblem("/", rootStat);
    if (problem !== undefined) return problem;
  }
  while (rest.length > 0) {
    const [name, ...after] = rest;
    // `.` and `..` are applied where the walk is, never folded into the text first: `link/..` is
    // the parent of what the link points at, not of the directory holding the link. `current` is
    // always a real directory here, so its dirname is its true parent.
    if (name === "." || name === "..") {
      if (name === "..") current = dirname(current);
      rest = after;
      continue;
    }
    const next = join(current, name ?? "");
    const stat = view.lstat(next);
    if (stat === undefined) return undefined;
    if (stat.isSymbolicLink()) {
      if (!trusted(stat)) return `${next} is a symlink owned by another user, who could re-aim it`;
      if (++hops > MAX_SYMLINK_HOPS) return `${path} passes through too many symlinks`;
      const target = view.readlink(next);
      rest = [...split(target), ...after];
      if (isAbsolute(target)) current = "/";
      continue;
    }
    if (after.length > 0) {
      const problem = dirProblem(next, stat);
      if (problem !== undefined) return problem;
    }
    current = next;
    rest = after;
  }
  return undefined;
}

/** Whether an account other than the owner may write, beyond those who administer the computer. */
const othersWrite = (stat: StatLike, admins: number | undefined) =>
  (stat.mode & (admins !== undefined && stat.gid === admins ? 0o002 : GROUP_OTHER_WRITE)) !== 0;

/**
 * Why another account could put something else where `path` is, a program or a file that is run
 * later; or undefined. `run` where it is started itself, not read by the program that runs it.
 */
export function programProblem(
  path: string,
  { run = true, admins }: { run?: boolean; admins?: number | undefined } = {},
): string | undefined {
  if (!isAbsolute(path)) return `${path} is not a full path`;
  try {
    const above = parentDirProblem(path, realView, process.getuid?.(), false, admins);
    if (above !== undefined) return above;
    const resolved = realpathSync(path);
    const file = lstatSync(resolved);
    if (!file.isFile()) return `${resolved} is not a file`;
    if (file.uid !== 0 && file.uid !== process.getuid?.()) {
      return `${resolved} is owned by another user`;
    }
    if (othersWrite(file, admins)) {
      return `${resolved} is writable by other accounts; run chmod go-w ${resolved} first`;
    }
    if (run) accessSync(resolved, constants.X_OK);
    return undefined;
  } catch {
    // An inaccessible file or path cannot be verified.
    return `${path} cannot be checked`;
  }
}

function hookPathProblem(
  path: string,
  allowSticky: boolean,
  executable: boolean,
): string | undefined {
  if (!isAbsolute(path)) return `${path} is not absolute`;
  const parent = parentDirProblem(path, realView, process.getuid?.(), allowSticky);
  if (parent !== undefined) return parent;
  try {
    const resolved = realpathSync(path);
    const file = lstatSync(resolved);
    if (!file.isFile()) return `${path} is not a file`;
    if (!(file.uid === 0 || file.uid === process.getuid?.())) {
      return `${path} is owned by another user`;
    }
    if ((file.mode & GROUP_OTHER_WRITE) !== 0) {
      return `${path} is writable by group or other (mode ${(file.mode & 0o777).toString(8)})`;
    }
    accessSync(resolved, executable ? constants.X_OK : constants.R_OK);
    return undefined;
  } catch {
    return `${path} is missing or cannot be read`;
  }
}

/** Why the Node executable or its path is unsafe for context hooks, or undefined when safe. */
export function hookRuntimeProblem(path: string): string | undefined {
  return hookPathProblem(path, false, true);
}

/** Why the context filter path is missing or unsafe, or undefined when safe. */
export function hookFilterProblem(path: string): string | undefined {
  return hookPathProblem(path, true, false);
}

/** Verify the executable and its path before the installer gives them to context hooks. */
export function checkHookRuntime(path: string): void {
  if (programProblem(path) === undefined) return;
  fail(
    "The current Node executable or its path is unsafe for context hooks. Run Taskville with a privately installed Node.",
  );
}

/**
 * A private directory: created 0700 if missing (`create`); a symlink, a non-directory, another
 * owner or group/other write is refused, as is a parent others can write. Never changes a mode.
 */
function privateDir(path: string, create: boolean, checkParents: boolean): void {
  const stat = lstatOrUndefined(path);
  const problem =
    stat === undefined
      ? checkParents
        ? parentDirProblem(path)
        : undefined
      : (privateDirProblem(path, stat, process.getuid?.()) ??
        (checkParents ? parentDirProblem(path) : undefined));
  if (problem !== undefined) fail(problem);
  if (stat === undefined && create) mkdirSync(path, { recursive: true, mode: 0o700 });
}

/**
 * Checks, without writing, that the shim can be installed at `<home>/hooks/<name>`, and reports
 * whether its contents would change.
 */
export function checkShim(
  home: string,
  name: string,
  source: string,
): { path: string; changes: boolean } {
  privateDir(home, false, true);
  const hooks = join(home, "hooks");
  privateDir(hooks, false, false);
  const path = join(hooks, name);
  const stat = lstatOrUndefined(path);
  if (stat?.isSymbolicLink()) fail(`${path} is a symlink; refusing to replace it`);
  if (stat !== undefined && !stat.isFile()) fail(`${path} is not a regular file`);
  const current = stat === undefined ? undefined : readBytes(path);
  const changes = !current?.bytes?.equals(Buffer.from(source)) || current.mode !== 0o755;
  return { path, changes };
}

/** Copies the shim into `<home>/hooks` (0700) as a 0755 file, atomically. */
export function installShim(home: string, name: string, source: string): string {
  privateDir(home, true, true);
  const hooks = join(home, "hooks");
  privateDir(hooks, true, false);
  const { path } = checkShim(home, name, source);
  writeAtomic(path, source, 0o755);
  return path;
}
