import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  accessSync,
  closeSync,
  constants,
  fchmodSync,
  fstatSync,
  fsyncSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, isAbsolute, join } from "node:path";
import {
  macListProblem,
  type ReadAcl,
  readMacList,
} from "@taskville/engine/src/config/private-files.ts";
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
 * Makes `path` with `text`, flushed. Whatever is there already stays, and this fails (EEXIST). What
 * a failed write leaves is the caller's to remove: by its name, it might be another's by then.
 */
function writeNew(path: string, text: string | Buffer, mode: number | undefined): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const fd = openSync(
    path,
    constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
    0o600,
  );
  try {
    writeFileSync(fd, text);
    // fchmod after creation so the umask cannot narrow or widen the kept mode.
    fchmodSync(fd, mode ?? 0o600);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

/**
 * Writes `text` to `path` atomically: a new file in the same directory, flushed, then renamed
 * over the old one. `mode` is the old file's (0600 for a new file).
 */
export function writeAtomic(path: string, text: string | Buffer, mode: number | undefined): void {
  const temp = join(dirname(path), `.${basename(path)}.taskville-${randomUUID()}.tmp`);
  try {
    writeNew(temp, text, mode);
    renameSync(temp, path);
  } catch (error) {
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

/** A settings file and the backup beside it, as they were when the preview was made of them. */
export interface SettingsState extends FileState {
  backup: Buffer | undefined;
}

/** The bytes of the backup, undefined for none. Anything but a regular file is someone else's. */
export function backupBytes(settingsPath: string): Buffer | undefined {
  const path = backupPath(settingsPath);
  const stat = lstatOrUndefined(path);
  if (stat === undefined) return undefined;
  if (!stat.isFile()) fail(`${path} is not a regular file; move it away and run the command again`);
  return readBytes(path).bytes;
}

/** Whether a file still holds what was read of it; undefined is no file. */
export const sameBytes = (before: Buffer | undefined, now: Buffer | undefined): boolean =>
  now === undefined ? before === undefined : before?.equals(now) === true;

/** What the backup of this file holds. An empty one notes that there was none. */
const asBackup = (original: SettingsState): Buffer => original.bytes ?? Buffer.alloc(0);

/**
 * What `writeBackup` will do, for the preview. Another backup that is there is not replaced: the
 * file has changed since an install that was stopped, or somebody else put it there, as a
 * repository can, which would then hold a copy of these settings.
 */
export function backupPreview(settingsPath: string, original: SettingsState): string[] {
  const path = backupPath(settingsPath);
  const { backup } = original;
  if (backup !== undefined) {
    if (sameBytes(backup, asBackup(original))) return [`Backup: ${path} holds the file as it is`];
    fail(
      `the backup ${path} is there and is not of the settings file as it is now, so nothing was written; look at it, move it away and run the command again`,
    );
  }
  return [
    original.text === undefined
      ? `Backup: note in ${path} that there was no file`
      : `Backup: keep the file as it is in ${path}`,
  ];
}

/**
 * Keeps the file as it is, or notes that there is none with an empty backup: install refuses an
 * empty settings file (not valid JSON), so a real original is never empty. One that holds the same
 * is there already where an install was stopped behind it.
 */
export function writeBackup(settingsPath: string, original: SettingsState): void {
  if (original.backup !== undefined) return;
  const path = backupPath(settingsPath);
  try {
    // The bytes that were read, never text decoded from them.
    writeNew(path, asBackup(original), original.mode);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST")
      fail(`the backup ${path} changed while waiting; the hooks were not written, run it again`);
    throw error;
  }
}

/**
 * Removes the backup that was `read` and says what is left there, if anything is. It is moved aside
 * before it is looked at, and put back without replacing, so that one which another program writes
 * meanwhile is never lost.
 */
export function removeBackup(settingsPath: string, read: Buffer | undefined): string | undefined {
  const path = backupPath(settingsPath);
  const stat = lstatOrUndefined(path);
  if (stat === undefined) return undefined;
  if (read === undefined || !stat.isFile()) return path;
  const aside = `${path}.${randomUUID()}`;
  renameSync(path, aside);
  if (sameBytes(read, readBytes(aside).bytes)) {
    rmSync(aside);
    return undefined;
  }
  try {
    linkSync(aside, path);
    rmSync(aside);
    return path;
  } catch {
    return aside;
  }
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
 * below, is why this mirrors the engine's check rather than calling it: the engine's function
 * creates, chmods and throws `HomeError`. Both ask `macListProblem` about a macOS access list.
 * `shut` is for the home, which nobody else has any business in; what is in it is behind it.
 */
export function privateDirProblem(
  path: string,
  stat: StatLike,
  uid: number | undefined,
  view: Pick<ParentView, "acl"> = realView,
  shut = true,
): string | undefined {
  if (stat.isSymbolicLink()) return `${path} is a symlink; refusing to use it`;
  if (!stat.isDirectory()) return `${path} is not a directory`;
  if (uid !== undefined && stat.uid !== uid) return `${path} is owned by another user`;
  if ((stat.mode & GROUP_OTHER_WRITE) !== 0) {
    return `${path} is writable by group or other (mode ${(stat.mode & 0o777).toString(8)}); run chmod 700 ${path} first`;
  }
  return macListProblem(path, view.acl, { shut });
}

export interface ParentView {
  lstat(path: string): StatLike | undefined;
  readlink(path: string): string;
  /** A system file's text. A view without it reads none. */
  read?(path: string): string | undefined;
  /** What `ls -ld` prints of a path, which says whether it has an access list. */
  list?(path: string): string | undefined;
  /** What `ls -lde` prints of a path, on macOS only. A view without it reads no list. */
  acl?: ReadAcl | undefined;
}

/** `ls -ld` of the system, whose mode ends in a mark where there is an access list. */
export function listPath(path: string): string | undefined {
  try {
    return execFileSync("/bin/ls", ["-ld", "--time-style=+", "--", path], {
      env: { LC_ALL: "C" },
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 5_000,
    });
  } catch {
    return undefined;
  }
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
  read: (path) => {
    try {
      return readFileSync(path, "utf8");
    } catch {
      return undefined;
    }
  },
  list: listPath,
  acl: readMacList,
};

/**
 * This account's group where nobody else is in it, as Ubuntu gives every account: what that group
 * may write, no other account may. Undefined, so shared, where the two files do not say so.
 */
export function ownGroup(
  view: ParentView = realView,
  uid: number | undefined = process.getuid?.(),
  gid: number | undefined = process.getgid?.(),
): number | undefined {
  // Another source of accounts (sssd, LDAP, winbind) may put a second one into the group. No such
  // file, as with musl, means the two files are all there is.
  const elsewhere = (view.read?.("/etc/nsswitch.conf") ?? "")
    .replace(/#.*|\[[^\]\n]*\]/g, "")
    .split("\n")
    .map((line) => /^\s*(?:passwd|group|initgroups)(?![\w-])\s*:?(.*)$/.exec(line)?.[1] ?? "")
    .flatMap((sources) => sources.split(/\s+/))
    .some((source) => source !== "" && source !== "files" && source !== "systemd");
  if (elsewhere) return undefined;
  const rows = (path: string) =>
    view
      .read?.(path)
      ?.split("\n")
      .map((line) => line.split(":"));
  const accounts = rows("/etc/passwd");
  const groups = rows("/etc/group")?.filter((group) => group[2] === String(gid));
  if (accounts === undefined || groups === undefined || groups.length === 0) return undefined;
  const mine = accounts.filter((a) => a[2] === String(uid)).map((a) => a[0]);
  // An account from elsewhere (a directory service) says nothing about who else is in its group.
  if (mine.length === 0) return undefined;
  if (accounts.some((a) => a[3] === String(gid) && a[2] !== String(uid))) return undefined;
  const others = groups.some((group) =>
    (group[3] ?? "").split(",").some((member) => member !== "" && !mine.includes(member)),
  );
  return others ? undefined : gid;
}

/** Nothing but a blank, or the mark of a security label, after the mode: no access list. */
const NO_ACCESS_LIST = /^[-d][-rwxsStT]{9}[ .]/;

/** Groups whose right to write lets nobody in who could not do it without. */
export interface TrustedGroups {
  /** This account's alone, from `ownGroup`. */
  own?: number | undefined;
  /** Who administers the computer, as macOS has one. */
  admins?: number | undefined;
}

/**
 * Why another account may write what `stat` describes: by its mode, or by a Linux access list
 * beside the account's own group. A macOS access list is not in the mode (`macListProblem`).
 */
function openTo(
  path: string,
  stat: StatLike,
  { own, admins }: TrustedGroups,
  view: ParentView,
): "mode" | "list" | undefined {
  if ((stat.mode & GROUP_OTHER_WRITE) === 0) return undefined;
  if (stat.gid === undefined || (stat.mode & 0o002) !== 0) return "mode";
  if (stat.gid === admins) return undefined;
  if (stat.gid !== own) return "mode";
  // With an access list the group's bits are its mask, so a second account may be let in by name.
  // No answer counts as one.
  return NO_ACCESS_LIST.test(view.list?.(path) ?? "") ? undefined : "list";
}

const closeList = (path: string) => `run setfacl -b ${path} or chmod g-w ${path} first`;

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
 * `groups` may write without counting as others.
 */
export function parentDirProblem(
  path: string,
  view: ParentView = realView,
  uid: number | undefined = process.getuid?.(),
  allowSticky = true,
  groups: TrustedGroups = {},
): string | undefined {
  const split = (p: string) => p.split("/").filter((part) => part !== "");
  const trusted = (stat: StatLike) => uid === undefined || stat.uid === uid || stat.uid === 0;
  let rest = split(path);
  let current = "/";
  let hops = 0;
  // An ancestor directory is unsafe when someone else owns it or can write it without the sticky bit.
  const dirProblem = (dir: string, stat: StatLike) => {
    if (!trusted(stat)) return `${dir} is owned by another user, who could replace ${path}`;
    const sticky = (stat.mode & STICKY) !== 0;
    const open = sticky && allowSticky ? undefined : openTo(dir, stat, groups, view);
    if (open === undefined) {
      return macListProblem(dir, view.acl, { admins: groups.admins !== undefined });
    }
    if (open === "list") {
      return `${dir} may have an access list that lets another account write to it, and so replace ${path}; ${closeList(dir)}`;
    }
    // A sticky folder is every account's on purpose: no chmod of it is the answer.
    if (sticky) {
      return `${dir} is writable by other accounts, so one of them could put their own file in the place of ${path} once it is gone; keep it in a folder of your own`;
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

/**
 * Why another account could put something else where `path` is, a program or a file that is run
 * later; or undefined. The file, and each folder above it, through links, is this account's or
 * root's and closed to others, but for `groups`. `run` where it is started itself, not read by the
 * program that runs it.
 */
export function programProblem(
  path: string,
  {
    run = true,
    view = realView,
    ...groups
  }: { run?: boolean; view?: ParentView | undefined } & TrustedGroups = {},
): string | undefined {
  if (!isAbsolute(path)) return `${path} is not a full path`;
  try {
    const above = parentDirProblem(path, view, process.getuid?.(), false, groups);
    if (above !== undefined) return above;
    const resolved = realpathSync(path);
    const file = lstatSync(resolved);
    if (!file.isFile()) return `${resolved} is not a file`;
    if (file.uid !== 0 && file.uid !== process.getuid?.()) {
      return `${resolved} is owned by another user, who could replace it`;
    }
    const open = openTo(resolved, file, groups, view);
    if (open === "list") {
      return `${resolved} may have an access list that lets another account write to it; ${closeList(resolved)}`;
    }
    if (open !== undefined) {
      return `${resolved} is writable by other accounts; run chmod go-w ${resolved} first`;
    }
    const listed = macListProblem(resolved, view.acl, { admins: groups.admins !== undefined });
    if (listed !== undefined) return listed;
    accessSync(resolved, run ? constants.X_OK : constants.R_OK);
    return undefined;
  } catch {
    // An inaccessible file or path cannot be verified.
    return `${path} cannot be checked`;
  }
}

/** Verify the executable and its path before the installer gives them to context hooks. */
export function checkHookRuntime(path: string, view?: ParentView): void {
  const why = programProblem(path, { view });
  if (why === undefined) return;
  // A macOS access list shows in no plain listing, so it is named, with its command.
  const list = why.includes("; run chmod -N ") ? ` ${why}.` : "";
  fail(
    `The current Node executable or its path is unsafe for context hooks. Run Taskville with a privately installed Node.${list}`,
  );
}

/**
 * A private directory: created 0700 if missing (`create`); a symlink, a non-directory, another
 * owner or group/other write is refused, as is a parent others can write. Never changes a mode.
 */
function privateDir(
  path: string,
  create: boolean,
  // The home: its parents are checked too, and it is shut to everyone else.
  isHome: boolean,
  view: ParentView = realView,
): void {
  const stat = lstatOrUndefined(path);
  const problem =
    (stat === undefined
      ? undefined
      : privateDirProblem(path, stat, process.getuid?.(), view, isHome)) ??
    (isHome ? parentDirProblem(path, view) : undefined);
  if (problem !== undefined) fail(problem);
  if (stat !== undefined || !create) return;
  mkdirSync(path, { recursive: true, mode: 0o700 });
  // A Mac hands the list of the folder above down to it.
  const handed = macListProblem(path, view.acl, { shut: isHome });
  if (handed !== undefined) fail(handed);
}

/**
 * Checks, without writing, that the shim can be installed at `<home>/hooks/<name>`, and reports
 * whether its contents would change.
 */
export function checkShim(
  home: string,
  name: string,
  source: string,
  view: ParentView = realView,
): { path: string; changes: boolean } {
  privateDir(home, false, true, view);
  const hooks = join(home, "hooks");
  privateDir(hooks, false, false, view);
  const path = join(hooks, name);
  const stat = lstatOrUndefined(path);
  if (stat?.isSymbolicLink()) fail(`${path} is a symlink; refusing to replace it`);
  if (stat !== undefined && !stat.isFile()) fail(`${path} is not a regular file`);
  const current = stat === undefined ? undefined : readBytes(path);
  // A shim that a macOS access list opens is copied anew, as one whose mode is loose is.
  const changes =
    !current?.bytes?.equals(Buffer.from(source)) ||
    current.mode !== 0o755 ||
    macListProblem(path, view.acl) !== undefined;
  return { path, changes };
}

/** Copies the shim into `<home>/hooks` (0700) as a 0755 file, atomically. */
export function installShim(
  home: string,
  name: string,
  source: string,
  view: ParentView = realView,
): string {
  privateDir(home, true, true, view);
  const hooks = join(home, "hooks");
  privateDir(hooks, true, false, view);
  const { path } = checkShim(home, name, source, view);
  writeAtomic(path, source, 0o755);
  return path;
}
