// The check that the files of a Taskville home are private on Windows (decision #710, D2): only
// this account, the system and administrators may open the Taskville folder and what is in it.
// Taskville sets this when it creates the folder and checks it at every start, and does not start
// when anybody else may open it. On Linux and macOS owners and modes are checked where a file or
// folder is used; for the access lists that macOS has beside the mode, see the end of this file.
//
// Windows has no modes, so the access lists are read with the Windows PowerShell that comes with
// Windows, without a native module. Accounts are named by their SIDs, which are the same in every
// language. The folder's name goes to PowerShell in the environment, never into its command, and
// PowerShell only reports: the rule is applied here. Whatever keeps the answer from being read
// whole is a refusal.
//
// Access lists mean what they say only on a local drive that keeps them, so a home on a share or
// on FAT is refused, as is a home that is itself a link. A link above the home is followed first,
// and the real folder is used. Judged are the folders above that one, up to the drive, and every
// folder and link on the path as it was given: none may let another account rename or replace what
// is on the way, or point a link elsewhere, and only a link of the path as given may be one. The
// folder that holds the home must not let another account add folders either; further up that is
// fine. Not checked: what is added while Taskville runs (the next start or `watch` command sees
// it). Backup Operators can read past any access list.

import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, readlinkSync, realpathSync } from "node:fs";
import { userInfo } from "node:os";
import { basename, dirname, join, parse, resolve, sep, win32 } from "node:path";

/** Runs a script and returns what it printed, or undefined when it could not be run to its end. */
export type RunPowerShell = (script: string, env: Record<string, string>) => string | undefined;

export interface PrivateOptions {
  platform?: string | undefined;
  run?: RunPowerShell | undefined;
  /** Where a link leads; a test passes one that names a share. */
  realpath?: ((path: string) => string) | undefined;
  /** Look again, whatever was found before: right before something secret is written. */
  fresh?: boolean | undefined;
}

const SYSTEM = "S-1-5-18";
const ADMINISTRATORS = "S-1-5-32-544";
const TRUSTED_INSTALLER = "S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464";
/** Stand for a folder's owner and for whoever makes something in it, and give nobody else any. */
const PLACEHOLDERS = ["S-1-3-0", "S-1-3-4"];
const EVERYONE = "S-1-1-0";
/** An entry for what is made below, which gives nothing on the folder that holds it. */
const INHERIT_ONLY = 0x08;
const DELETE = 0x10000;
/** Delete what is below, delete, change the list, take ownership, or everything. */
const REPLACES = 0x40 | DELETE | 0x40000 | 0x80000 | 0x10000000;
/** On a file: write or append to it, its attributes, or all of REPLACES. */
const CHANGES = REPLACES | 0x2 | 0x4 | 0x10 | 0x100 | 0x40000000;
/** Put a file into a folder, which a program loads its libraries from. */
const ADDS = 0x2 | 0x40000000;
/** Write data or attributes, or the generic right to write: each can give a link another target. */
const REPOINTS = 0x2 | 0x100 | 0x40000000;
/** Make a folder in it, by its own right or the generic one. */
const ADDS_FOLDERS = 0x4 | 0x40000000;
/** A link may lead to a link: this many are followed. */
const MAX_LINKS = 32;
const TIMEOUT_MS = 30_000;
const MAX_OUTPUT_BYTES = 32 * 1024 * 1024;

/** PowerShell: a list's entries, each as `kind;mask;flags;account`, or `none`. */
const READ_LIST = `
$readList = {
  param($security)
  $list = [Security.AccessControl.RawSecurityDescriptor]::new($security.GetSecurityDescriptorBinaryForm(), 0).DiscretionaryAcl
  if ($null -eq $list) { return 'none' }
  $entries = [Collections.Generic.List[string]]::new()
  foreach ($ace in $list) {
    $type = 'X'
    if ($ace -is [Security.AccessControl.CommonAce] -and -not $ace.IsCallback) {
      if ([string]$ace.AceType -eq 'AccessAllowed') { $type = 'A' }
      elseif ([string]$ace.AceType -eq 'AccessDenied') { $type = 'D' }
    }
    $sid = ''
    $mask = 0
    if ($ace -is [Security.AccessControl.KnownAce]) { $sid = $ace.SecurityIdentifier.Value; $mask = $ace.AccessMask }
    $entries.Add($type + ';' + $mask + ';' + [int]$ace.AceFlags + ';' + $sid)
  }
  [string]::Join(',', $entries)
}
`;

/**
 * Makes the folder with its access list when asked, then reports: a line `me`, a line `volume`
 * with the drive's kind and file system, a line `above` for each folder asked about (whether it is
 * a reparse point, a link or a mounted drive, its owner and access entries), a line `item` for the
 * folder and everything in it (`folder`, `file` or `link`), and `end` with the number of
 * those lines. A missing folder on the way is made with the same list in the same call, so there is
 * no moment with its parent's; one that is there by then is left as it is. On a drive that keeps no
 * access lists it makes and lists nothing. It enters a folder only when that folder passes, so a
 * wrong folder is not walked through.
 * An entry is `kind;mask;flags;account`, the kind `A` or `D` for a plain allow or deny and `X` for
 * any other, which Windows honours as well. They are read from the list itself:
 * `GetAccessRules` leaves those out.
 * Only language features and .NET calls (a module path inherited from another PowerShell breaks
 * cmdlets), and only single quotes (nothing for a command line to take apart).
 */
const SCRIPT = `
$ErrorActionPreference = 'Stop'
$asLong = {
  param($path)
  if ($path.StartsWith('\\\\?\\')) { $path }
  elseif ($path.StartsWith('\\\\')) { '\\\\?\\UNC\\' + $path.Substring(2) }
  else { '\\\\?\\' + $path }
}
${READ_LIST}$dir = $env:TASKVILLE_CHECK_DIR
$long = & $asLong $dir
$sidType = [Security.Principal.SecurityIdentifier]
$me = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$allowed = @($me, '${SYSTEM}', '${ADMINISTRATORS}')
$drive = [IO.DriveInfo]::new([IO.Path]::GetPathRoot($long.Substring(4)))
$kind = [string]$drive.DriveType
$format = $drive.DriveFormat
$lists = $kind -ne 'Network' -and @('NTFS', 'ReFS') -contains $format
if ($lists -and $env:TASKVILLE_CHECK_SET -eq '1') {
  $new = [Security.AccessControl.DirectorySecurity]::new()
  $new.SetSecurityDescriptorSddlForm('D:P(A;OICI;FA;;;' + $me + ')(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)', 'Access')
  [void][IO.Directory]::CreateDirectory($long, $new)
}
$out = [IO.StreamWriter]::new([Console]::OpenStandardOutput(), [Text.UTF8Encoding]::new($false))
$tab = [string][char]9
$out.WriteLine('me' + $tab + $me)
$out.WriteLine('volume' + $tab + $kind + $tab + $format)
$count = 0
$todo = [Collections.Generic.Stack[string]]::new()
if ($lists) {
  foreach ($above in ([string]$env:TASKVILLE_CHECK_ABOVE).Split([char]10)) {
    if ($above -eq '') { continue }
    $at = & $asLong $above
    $what = 'plain'
    if ([IO.File]::GetAttributes($at) -band [IO.FileAttributes]::ReparsePoint) { $what = 'link' }
    $security = [IO.Directory]::GetAccessControl($at, 'Access,Owner')
    $out.WriteLine('above' + $tab + $what + $tab + $security.GetOwner($sidType).Value + $tab + (& $readList $security) + $tab + $above)
    $count++
  }
  $todo.Push($long)
}
while ($todo.Count -gt 0) {
  $path = $todo.Pop()
  try {
    $attributes = [IO.File]::GetAttributes($path)
    $folder = [bool]($attributes -band [IO.FileAttributes]::Directory)
    $link = [bool]($attributes -band [IO.FileAttributes]::ReparsePoint)
    if ($folder) { $security = [IO.Directory]::GetAccessControl($path, 'Access,Owner') }
    else { $security = [IO.File]::GetAccessControl($path, 'Access,Owner') }
    $owner = $security.GetOwner($sidType).Value
    $entries = & $readList $security
    $enter = $folder -and -not $link -and ($allowed -contains $owner)
    foreach ($entry in $entries.Split(',')) {
      if ($entry -eq '') { continue }
      $parts = $entry.Split(';')
      if ($parts[0] -ne 'D' -and ($parts[0] -ne 'A' -or $allowed -notcontains $parts[3])) { $enter = $false }
    }
    $what = 'file'
    if ($link) { $what = 'link' } elseif ($folder) { $what = 'folder' }
    $out.WriteLine('item' + $tab + $what + $tab + $owner + $tab + $entries + $tab + $path.Substring($long.Length))
    $count++
    if ($enter) { foreach ($child in [IO.Directory]::GetFileSystemEntries($path)) { $todo.Push($child) } }
  } catch [IO.FileNotFoundException] { } catch [IO.DirectoryNotFoundException] { }
}
$out.WriteLine('end' + $tab + $count)
$out.Flush()
`;

/** The Windows PowerShell of the system folder, never one found on PATH. */
export const runPowerShell: RunPowerShell = (script, env) => {
  const root = process.env.SystemRoot;
  if (root === undefined || root === "") return undefined;
  const inherited = Object.entries(process.env).filter(
    ([key]) => key.toUpperCase() !== "PSMODULEPATH",
  );
  const result = spawnSync(
    `${root}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`,
    ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", script],
    {
      env: { ...Object.fromEntries(inherited), ...env },
      encoding: "utf8",
      timeout: TIMEOUT_MS,
      maxBuffer: MAX_OUTPUT_BYTES,
      windowsHide: true,
    },
  );
  return result.status === 0 ? result.stdout : undefined;
};

interface Report {
  me: string;
  drive: { kind: string; format: string };
  above: Folder[];
  items: Item[];
}

interface Entry {
  kind: "A" | "D" | "X";
  mask: number;
  flags: number;
  /** Empty for an entry that names no account. */
  sid: string;
}

interface Folder {
  path: string;
  /** A reparse point: a link or a mounted drive. */
  link: boolean;
  owner: string;
  /** Undefined for a folder with no access list at all, which everybody may do anything with. */
  entries: Entry[] | undefined;
}

interface Item extends Folder {
  /** Below the folder, `\\a\\b`; empty for the folder itself. */
  path: string;
  file: boolean;
}

const SID = /^S-1-\d+(-\d+)*$/;
const ENTRY = /^([ADX]);(-?\d+);(\d+);(S-1-\d+(?:-\d+)*)?$/;
const KEEPS_LISTS = /^(NTFS|ReFS)$/i;
/**
 * `\\server\share` with either slash; `\\?\C:\` is a drive of this computer. And `\??\`, as a link's
 * target comes back where Node did not undo it (it does for a drive and for UNC): it can name any
 * device, a share among them.
 */
const SHARE = /^(?:[\\/]{2}(?![?.][\\/][A-Za-z]:)|\\\?\?\\)/;

/** A folder's owner and entries, or undefined unless every one is understood. */
function parseList(
  owner: string,
  list: string | undefined,
): Pick<Folder, "owner" | "entries"> | undefined {
  const read = parseEntries(list);
  return SID.test(owner) && read !== undefined ? { owner, ...read } : undefined;
}

/** The entries of a list, or undefined unless every one is understood. */
function parseEntries(list: string | undefined): { entries: Entry[] | undefined } | undefined {
  if (list === undefined) return undefined;
  if (list === "none") return { entries: undefined };
  const entries: Entry[] = [];
  for (const text of list === "" ? [] : list.split(",")) {
    const [, kind, mask, flags, sid = ""] = ENTRY.exec(text) ?? [];
    // Only a kind of its own may name no account.
    if (kind === undefined || (sid === "" && kind !== "X")) return undefined;
    entries.push({ kind: kind as Entry["kind"], mask: Number(mask), flags: Number(flags), sid });
  }
  return { entries };
}

/**
 * The report, or undefined unless it is whole, every line of it is understood and it answers for
 * each folder above that was asked about.
 */
function parseReport(output: string, asked: readonly string[]): Report | undefined {
  const lines = output.split(/\r?\n/);
  if (lines.pop() !== "") return undefined;
  const [first, me = "", ...more] = (lines.shift() ?? "").split("\t");
  const [volume, kind = "", format = "", ...others] = (lines.shift() ?? "").split("\t");
  const [end, count, ...rest] = (lines.pop() ?? "").split("\t");
  if (first !== "me" || more.length > 0 || !SID.test(me)) return undefined;
  if (volume !== "volume" || kind === "" || format === "" || others.length > 0) return undefined;
  if (end !== "end" || rest.length > 0 || count !== String(lines.length)) return undefined;
  const above: Folder[] = [];
  const items: Item[] = [];
  for (const line of lines) {
    const fields = line.split("\t");
    const tag = fields.shift();
    const [what = "", owner = "", list, path, ...extra] = fields;
    const read = parseList(owner, list);
    if (read === undefined || path === undefined || extra.length > 0) return undefined;
    if (tag === "above") {
      if ((what !== "plain" && what !== "link") || path !== asked[above.length]) return undefined;
      above.push({ path, link: what === "link", ...read });
    } else {
      if (tag !== "item" || !["folder", "file", "link"].includes(what)) return undefined;
      items.push({ path, link: what === "link", file: what === "file", ...read });
    }
  }
  const report = { me, drive: { kind, format }, above, items };
  if (driveProblem("", report.drive) !== undefined) return report;
  return above.length === asked.length ? report : undefined;
}

const RULE =
  "On Windows only your account, the system and administrators may open the Taskville folder and what is in it.";

const onNetwork = (home: string) =>
  `Taskville does not start: ${home} is on a network drive, and who may open it there cannot be checked from this computer. Use a folder on a local NTFS drive.`;

/** Why the home's drive cannot keep anything private, or undefined. */
function driveProblem(home: string, drive: Report["drive"]): string | undefined {
  if (drive.kind === "Network") return onNetwork(home);
  if (KEEPS_LISTS.test(drive.format)) return undefined;
  return `Taskville does not start: ${home} is on a drive formatted as ${drive.format}, which keeps no access lists, so anybody who reaches the drive can read it. Use a folder on a local NTFS drive.`;
}

/** The accounts that may change what leads to the files: this one and Windows' own. */
const trustedBy = (me: string) => new Set([me, SYSTEM, ADMINISTRATORS, TRUSTED_INSTALLER]);

/** The first other account that an entry on this item itself gives one of `rights`, or undefined. */
function other(entries: Entry[] | undefined, me: string, rights: number): string | undefined {
  if (entries === undefined) return EVERYONE;
  const trusted = trustedBy(me);
  return entries.find(
    (entry) =>
      entry.kind !== "D" &&
      (entry.flags & INHERIT_ONLY) === 0 &&
      (entry.mask & rights) !== 0 &&
      !trusted.has(entry.sid) &&
      !PLACEHOLDERS.includes(entry.sid),
  )?.sid;
}

/** Which folders above get more than the rule for all of them. */
interface Stricter {
  /** The links of a path as it was given: they may be links, and no other account may write them. */
  links?: ReadonlySet<string>;
  /** Where no other account may add files: the folder a program is run from. */
  noFiles?: string;
  /** Where no other account may add folders: it could make anew what was moved away from there. */
  noFolders?: string;
}

/**
 * The first folder or link above that would let somebody else put another folder or file in the
 * place of what is below it, as a clause, or undefined. Adding to it does not, except as `strict`
 * says. `adds`: adding folders is all that is wrong with it.
 */
function swappable(
  { me, above }: Report,
  { links, noFiles, noFolders }: Stricter,
): { path: string; clause: string; adds?: boolean } | undefined {
  const trusted = trustedBy(me);
  const named = (sid: string) => `another account (${sid || "not named"})`;
  for (const folder of above) {
    const { path } = folder;
    const link = links?.has(path) === true;
    // Followed before the check, so one seen here turned into a link or a mounted drive since.
    if (folder.link && !link) {
      return { path, clause: "is a link or a mounted drive, and what it leads to is not checked" };
    }
    if (!trusted.has(folder.owner)) {
      return {
        path,
        clause: `belongs to another account (${folder.owner}), which can rename or replace what is in it`,
      };
    }
    // The root of a drive cannot be deleted or renamed, whatever its list says.
    const root = dirname(path) === path;
    const rights =
      (root ? REPLACES & ~DELETE : REPLACES) |
      (link ? REPOINTS : 0) |
      (path === noFiles ? ADDS : 0);
    const account = other(folder.entries, me, rights);
    if (account !== undefined) {
      const does = link
        ? `is a link that ${named(account)} may point elsewhere`
        : `lets ${named(account)} ${path === noFiles ? "add, " : ""}rename or replace what is in it`;
      return { path, clause: does };
    }
    const maker = path === noFolders ? other(folder.entries, me, ADDS_FOLDERS) : undefined;
    if (maker !== undefined) {
      return { path, clause: `lets ${named(maker)} add folders`, adds: true };
    }
  }
  return undefined;
}

/**
 * Why a folder or link on the way to the home would let somebody else put another folder where the
 * home is, or undefined. `links` are those of the path as it was given.
 */
function aboveProblem(
  home: string,
  report: Report,
  links: ReadonlySet<string>,
): string | undefined {
  // Once the home was moved away, whoever may add folders beside it makes it anew, and the hooks
  // run what lies there.
  const found = swappable(report, { links, noFolders: dirname(home) });
  if (found === undefined) return undefined;
  const why = found.adds
    ? `, so it could make the Taskville folder ${home} anew once that was moved away`
    : `, and the Taskville folder ${home} is below it`;
  return `Taskville does not start: ${found.path} ${found.clause}${why}. Use a folder in your own user profile.`;
}

/** Why the folder or what is in it breaks the rule, as the sentence to show, or undefined. */
function judge(home: string, { me, items }: Report): string | undefined {
  const allowed = new Set([me, SYSTEM, ADMINISTRATORS]);
  // No command to close it: one that resets a list hands the tokens to whoever the parent lets in.
  const anew = `Uninstall the hooks first (\`taskville uninstall claude-code\`, \`taskville uninstall codex\`), then move ${home} away; Taskville makes a new one.`;
  for (const item of items) {
    const at = `${home}${item.path}`;
    const no = `Taskville does not start: ${at}`;
    if (item.link) {
      const what = item.path === "" ? "Give the folder itself instead." : "Remove it.";
      return `${no} is a link, and what it leads to is not checked. ${what}`;
    }
    if (item.path === "" && item.file) return `${no} is not a folder. ${anew}`;
    if (!allowed.has(item.owner)) {
      return `${no} belongs to another account (${item.owner}). ${RULE} ${anew}`;
    }
    if (item.entries === undefined) {
      return `${no} may be opened by another account (${EVERYONE}). ${RULE} ${anew}`;
    }
    for (const entry of item.entries) {
      if (entry.kind === "X") {
        return `${no} has an access entry Taskville does not read (${entry.sid || "no account"}), which Windows still follows. ${RULE} ${anew}`;
      }
      if (entry.kind === "A" && !allowed.has(entry.sid)) {
        return `${no} may be opened by another account (${entry.sid}). ${RULE} ${anew}`;
      }
    }
  }
  return undefined;
}

/** The folders above `folder`, the nearest first, up to the drive. */
function foldersAbove(folder: string): string[] {
  const above: string[] = [];
  for (let at = folder; dirname(at) !== at; ) {
    at = dirname(at);
    above.push(at);
  }
  return above;
}

const exists = (path: string) => lstatSync(path, { throwIfNoEntry: false }) !== undefined;

/**
 * Every folder and link that `path` passes through as it is written, and that what each link names
 * passes through, as far as it is there. Resolving shows only where the links end: one of them that
 * another account may point elsewhere would lead somewhere else later. Nothing is looked up where
 * `may` says no, on a share unless told otherwise; `stopped` says that the way led there, `share`
 * that it led to a share, and `unseen` that a part or a link's target could not be looked at. A path with a drive is walked by
 * both kinds of slash: Windows follows a link written either way.
 */
function passedThrough(
  path: string,
  may: (at: string) => boolean = (at) => !SHARE.test(at),
): { passed: string[]; links: string[]; stopped: boolean; share: boolean; unseen: boolean } {
  const passed: string[] = [];
  const links: string[] = [];
  let todo: string | undefined = path;
  let unseen = false;
  try {
    for (let hops = 0; todo !== undefined && hops <= MAX_LINKS && may(todo); hops++) {
      const windows = /^[A-Za-z]:[\\/]/.test(todo);
      const paths = windows ? win32 : { parse, join, resolve };
      let at: string = paths.parse(todo).root;
      const names: string[] = todo
        .slice(at.length)
        .split(windows ? /[\\/]/ : sep)
        .filter(Boolean);
      todo = undefined;
      passed.push(at);
      for (const [i, name] of names.entries()) {
        const step: string = paths.join(at, name);
        const found = lstatSync(step, { throwIfNoEntry: false });
        if (found === undefined) break;
        passed.push(step);
        if (found.isSymbolicLink()) {
          links.push(step);
          const target = readlinkSync(step);
          // A share's two slashes would be lost in resolving. A target with a drive stands alone.
          if (SHARE.test(target)) todo = target;
          else if (/^[A-Za-z]:[\\/]/.test(target)) {
            todo = win32.join(target, ...names.slice(i + 1));
          } else todo = paths.join(paths.resolve(at, target), ...names.slice(i + 1));
          break;
        }
        at = step;
      }
    }
  } catch {
    // What cannot be looked at ends the way here; what was passed is still judged.
    unseen = true;
  }
  const stopped = todo !== undefined;
  return { passed, links, stopped, share: todo !== undefined && SHARE.test(todo), unseen };
}

const DRIVE_KIND = `[Console]::Out.Write([string][IO.DriveInfo]::new($env:TASKVILLE_DRIVE).DriveType)`;
const LOCAL_DRIVES = ["Fixed", "Removable", "Ram", "CDRom"];

/** What each drive was said to be: asked once in a run, also where a way is looked along often. */
const driveKinds = new WeakMap<RunPowerShell, Map<string, string>>();

/**
 * Whether the way `path` names stays on drives of this computer, a drive letter that is no network
 * drive, through every link on it. `away`: it leads to a share, a device or a network drive.
 * `unseen`: that cannot be told. Nothing is looked up beyond the first that is not local. Where the
 * rules of Windows are tried elsewhere, `/x` is local.
 */
function offDrives(path: string, run: RunPowerShell): "away" | "unseen" | undefined {
  const kinds = driveKinds.get(run) ?? new Map<string, string>();
  driveKinds.set(run, kinds);
  let network = false;
  // Windows runs from it, so it is no network drive, and nothing needs to be asked.
  const system = /^[A-Za-z]:/.exec(process.env.SystemRoot ?? "")?.[0].toUpperCase();
  const local = (at: string) => {
    const drive = /^[A-Za-z]:(?=[\\/])/.exec(at)?.[0].toUpperCase();
    if (drive === undefined) return process.platform !== "win32" && /^\/(?!\/)/.test(at);
    if (drive === system) return true;
    let kind = kinds.get(drive);
    if (kind === undefined) {
      kind = run(DRIVE_KIND, { TASKVILLE_DRIVE: `${drive}\\` }) ?? "";
      kinds.set(drive, kind);
    }
    network ||= kind === "Network";
    return LOCAL_DRIVES.includes(kind);
  };
  if (SHARE.test(path)) return "away";
  // Windows drops `..` by the text of a path, before it follows any link on it.
  const written = /^[A-Za-z]:[\\/]/.test(path) ? win32.resolve(path) : path;
  if (!local(written)) return network ? "away" : "unseen";
  const way = passedThrough(written, local);
  if (way.stopped) return way.share || network ? "away" : "unseen";
  return way.unseen ? "unseen" : undefined;
}

/** Whether `path` stays on drives of this computer (`offDrives`), for a program hooks are to run. */
export function onLocalDrive(path: string, run: RunPowerShell = runPowerShell): boolean {
  return offDrives(path, run) === undefined;
}

const FILE_LIST = `
$ErrorActionPreference = 'Stop'
${READ_LIST}
$security = [IO.File]::GetAccessControl($env:TASKVILLE_LIST_FILE, 'Access')
[Console]::Out.Write([string]$security.AreAccessRulesProtected + [char]9 + (& $readList $security))
`;

/** The access list of a file. */
export interface FileList {
  /** It takes nothing from its folder. */
  protected: boolean;
  /** Undefined for a file with no list at all, which everybody may do anything with. */
  entries: Entry[] | undefined;
}

/** A file's access list, or undefined where it cannot be told. */
export function fileList(file: string, run: RunPowerShell = runPowerShell): FileList | undefined {
  const said = run(FILE_LIST, { TASKVILLE_LIST_FILE: file });
  const [kept, list, ...more] = said?.split("\t") ?? [];
  const read = parseEntries(list);
  if ((kept !== "True" && kept !== "False") || read === undefined || more.length > 0) {
    return undefined;
  }
  return { protected: kept === "True", entries: read.entries };
}

/**
 * Whether two files are open to the same accounts in the same way: the same protected flag and the
 * same entries in the same order, since Windows stops at the first ones that settle a request. A
 * list with a conditional entry is never the same: its condition is not read.
 */
export function sameList(one: FileList, other: FileList): boolean {
  const written = (list: FileList) =>
    JSON.stringify([
      list.protected,
      list.entries?.map(({ kind, sid, mask, flags }) => [kind, sid, mask, flags]) ?? null,
    ]);
  return !one.entries?.some((entry) => entry.kind === "X") && written(one) === written(other);
}

/** The paths as given that led to each folder in use: their folders and links are judged with it. */
const givenAs = new Map<string, Set<string>>();

function remember(folder: string, given: string): void {
  if (folder !== given) givenAs.set(folder, (givenAs.get(folder) ?? new Set()).add(given));
}

/**
 * What is judged above `folder`, and which of it may be a link. `make`: the run makes whatever is
 * missing on the way first, so all of it is judged; without, what is there.
 */
function wayTo(folder: string, make: boolean): { above: string[]; links: Set<string> } {
  const all = foldersAbove(folder);
  const above = new Set(make || exists(folder) ? all : all.filter(exists));
  const links = new Set<string>();
  for (const given of givenAs.get(folder) ?? []) {
    const way = passedThrough(dirname(given));
    for (const path of way.passed) above.add(path);
    for (const path of way.links) links.add(path);
  }
  above.delete(folder);
  return { above: [...above], links };
}

/**
 * The folder as it is really reached: the nearest folder on the way that exists is resolved, so
 * that a link above cannot lead elsewhere after the check. The folder itself is not followed when
 * it is a link; the check refuses it.
 */
function reached(
  folder: string,
  realpath: (path: string) => string = realpathSync.native,
): { folder: string } | { broken: string } {
  let at = folder;
  const rest: string[] = [];
  try {
    for (;;) {
      const found = lstatSync(at, { throwIfNoEntry: false });
      if (found !== undefined && !(at === folder && found.isSymbolicLink())) break;
      if (dirname(at) === at) return { folder };
      rest.unshift(basename(at));
      at = dirname(at);
    }
  } catch {
    // Not even to be looked at: the check finds that out and refuses.
    return { folder };
  }
  try {
    return { folder: join(realpath(at), ...rest) };
  } catch {
    return { broken: at };
  }
}

const leadsNowhere = (link: string) =>
  `Taskville does not start: ${link} is a link that leads nowhere.`;

/** `\\?\C:\` names a drive of this computer, as `C:\` does. */
const DEVICE_DRIVE = /^[\\/]{2}[?.][\\/](?=[A-Za-z]:[\\/])/;

/**
 * On Windows, why the way to a home may not be looked along, or undefined: it leads to a share or
 * a network drive, or that cannot be told. It looks up nothing there.
 */
export function wayProblem(home: string, run: RunPowerShell = runPowerShell): string | undefined {
  const plain = home.replace(DEVICE_DRIVE, "");
  // `..` goes by the text of a path, on Windows before any link is followed.
  const written = SHARE.test(plain) || /^[A-Za-z]:[\\/]/.test(plain) ? plain : resolve(plain);
  const off = offDrives(written, run);
  if (off === undefined) return undefined;
  return off === "away"
    ? onNetwork(home)
    : `Taskville does not start: it cannot check which drives the way to ${home} leads over. Use a folder on a local NTFS drive.`;
}

/**
 * The one door to a home (M13.02). On Windows the way to it is looked at here, once, where the
 * command line settles the home and before anything reads from it: no share, no network drive, no
 * link that leads to one or nowhere, and the home itself is no link. Nothing is looked up past the
 * first of these. The answer is the folder to use, the real one behind any link above it, or why
 * there is none.
 */
export function enterHome(
  home: string,
  options: PrivateOptions = {},
): { home: string } | { problem: string } {
  if ((options.platform ?? process.platform) !== "win32") return { home };
  const problem = wayProblem(home, options.run);
  if (problem !== undefined) return { problem };
  const given = resolve(home);
  if (lstatSync(given, { throwIfNoEntry: false })?.isSymbolicLink()) {
    return {
      problem: existsSync(given)
        ? `Taskville does not start: ${given} is a link, and what it leads to is not checked. Give the folder itself instead.`
        : leadsNowhere(given),
    };
  }
  const at = reached(given, options.realpath);
  if ("broken" in at) return { problem: leadsNowhere(at.broken) };
  remember(at.folder, given);
  return { home: at.folder };
}

/** Where to check, or why nothing is checked: a share, by its name or behind a link. */
function whereToCheck(
  home: string,
  options: PrivateOptions,
): { folder: string } | { problem: string } {
  // Nothing is looked up or made on a share.
  if (SHARE.test(home)) return { problem: onNetwork(home) };
  const given = resolve(home);
  const at = reached(given, options.realpath);
  if ("broken" in at) return { problem: leadsNowhere(at.broken) };
  if (SHARE.test(at.folder)) return { problem: onNetwork(at.folder) };
  remember(at.folder, given);
  return at;
}

interface Look {
  /** Make the folder when it is not there, with its access list. */
  make?: boolean;
  above: string[];
}

/** One run of the check: the report, or the sentence that says it could not be had. */
function look(folder: string, { make, above }: Look, run: RunPowerShell): Report | string {
  const output = run(SCRIPT, {
    TASKVILLE_CHECK_DIR: folder,
    TASKVILLE_CHECK_SET: make === true ? "1" : "0",
    TASKVILLE_CHECK_ABOVE: above.join("\n"),
  });
  const report = output === undefined ? undefined : parseReport(output, above);
  return (
    report ??
    `Taskville does not start: it cannot check who may open ${folder}, because Windows PowerShell did not answer in full. It does not run with files it cannot check.`
  );
}

const unanswered = (folder: string) =>
  `Taskville does not start: it cannot check who may open ${folder}, because Windows PowerShell did not answer in full. It does not run with files it cannot check.`;

/** Why a folder fails; `way` when it is the way to it, and not what is in it. */
interface Verdict {
  problem?: string | undefined;
  way?: string | undefined;
}

/** The way to a folder: the report, or why it cannot be trusted. */
function judgeWay(folder: string, make: boolean, run: RunPowerShell): Report | string {
  const { above, links } = wayTo(folder, make);
  const report = look(folder, { make, above }, run);
  if (typeof report === "string") return report;
  return driveProblem(folder, report.drive) ?? aboveProblem(folder, report, links) ?? report;
}

/** The whole rule for a folder that is there, or that is to be made. */
function inspect(folder: string, make: boolean, run: RunPowerShell): Verdict {
  const report = judgeWay(folder, make, run);
  if (typeof report === "string") return { problem: report, way: report };
  const problem = judge(folder, report);
  // The folder itself is the first item; without it nothing was checked.
  if (problem === undefined && report.items[0]?.path !== "") {
    return { problem: unanswered(folder), way: unanswered(folder) };
  }
  return { problem };
}

/** What this process found for each home, so that reading a file does not start PowerShell. */
const found = new Map<string, Verdict>();

function verdict(folder: string, options: PrivateOptions): Verdict {
  let known = options.fresh === true ? undefined : found.get(folder);
  if (known === undefined) {
    known = inspect(folder, false, options.run ?? runPowerShell);
    found.set(folder, known);
  }
  return known;
}

/**
 * Why the files in the home, which exists, cannot be kept private, or undefined. On Windows it is
 * looked up once in a process, unless `fresh` is asked for: each start of Taskville checks again.
 */
export function privateHomeProblem(home: string, options: PrivateOptions = {}): string | undefined {
  if ((options.platform ?? process.platform) !== "win32") return undefined;
  const at = whereToCheck(home, options);
  return "problem" in at ? at.problem : verdict(at.folder, options).problem;
}

/**
 * On Windows, why the way to the home cannot be trusted, or undefined, whatever the home holds and
 * also where nothing is there. Another account could have put another folder where the path leads.
 */
export function untrustedWay(home: string, options: PrivateOptions = {}): string | undefined {
  if ((options.platform ?? process.platform) !== "win32") return undefined;
  const at = whereToCheck(home, options);
  if ("problem" in at) return at.problem;
  if (exists(at.folder)) return verdict(at.folder, options).way;
  const report = judgeWay(at.folder, false, options.run ?? runPowerShell);
  return typeof report === "string" ? report : undefined;
}

/**
 * As `privateHomeProblem`, and where nothing is there, the check of the way alone. A link that
 * leads nowhere, at the home or above it, is something: its files would read as absent.
 */
export function presentHomeProblem(home: string, options: PrivateOptions = {}): string | undefined {
  if ((options.platform ?? process.platform) !== "win32") return undefined;
  const at = whereToCheck(home, options);
  if ("problem" in at) return at.problem;
  return exists(at.folder) ? privateHomeProblem(home, options) : untrustedWay(home, options);
}

/**
 * As `privateHomeProblem`, and on Windows a missing home is made first, with the access list of
 * the rule, once the folders above it have passed. A home that was there is only checked.
 */
export function openPrivateHome(home: string, options: PrivateOptions = {}): string | undefined {
  if ((options.platform ?? process.platform) !== "win32") return undefined;
  const at = whereToCheck(home, options);
  if ("problem" in at) return at.problem;
  const { folder } = at;
  if (exists(folder)) return privateHomeProblem(home, options);
  const run = options.run ?? runPowerShell;
  // Before anything is made: the folder that will hold the home, and the way to it.
  const before = judgeWay(folder, false, run);
  if (typeof before === "string") return before;
  const made = inspect(folder, true, run);
  found.set(folder, made);
  return made.problem;
}

/** What `openPrivateHome` would say, with nothing made. */
export function plannedHomeProblem(home: string, options: PrivateOptions = {}): string | undefined {
  if ((options.platform ?? process.platform) !== "win32") return undefined;
  const at = whereToCheck(home, options);
  if ("problem" in at) return at.problem;
  if (exists(at.folder)) return privateHomeProblem(home, options);
  const before = judgeWay(at.folder, false, options.run ?? runPowerShell);
  return typeof before === "string" ? before : undefined;
}

/**
 * For a program that hooks are to run (M13.03): this account's SID, or why another account could
 * put something else in the program's place.
 */
export function programCheck(
  file: string,
  options: PrivateOptions = {},
): { me: string } | { problem: string } {
  const no = (why: string) => ({ problem: `${file} cannot be used for hooks: ${why}.` });
  if (SHARE.test(file)) return no("it is on a network share");
  const report = look(file, { above: foldersAbove(file) }, options.run ?? runPowerShell);
  if (typeof report === "string") return no("who may change it cannot be checked");
  if (report.drive.kind === "Network" || !KEEPS_LISTS.test(report.drive.format)) {
    return no("its drive keeps no access lists that can be checked");
  }
  const folder = dirname(file);
  const found = swappable(report, { noFiles: folder, noFolders: dirname(folder) });
  if (found !== undefined) return no(`${found.path} ${found.clause}`);
  const item = report.items[0];
  if (item === undefined || item.path !== "" || item.link || !item.file) {
    return no("it is not a plain file");
  }
  if (!trustedBy(report.me).has(item.owner)) {
    return no(`it belongs to another account (${item.owner})`);
  }
  const account = other(item.entries, report.me, CHANGES);
  return account === undefined
    ? { me: report.me }
    : no(`another account (${account || "not named"}) may change it`);
}

// On macOS an access list is separate from the mode: a file that reads 0644 can be writable for an
// account that its owner let in by name (M13.15, #773). `ls -lde` prints the line of the file and
// then one line for each entry. Linux shows such a list as the group's bits, which the mode checks
// read, and Windows is checked above. Every check of this kind asks here.

/** What `ls -lde` prints of a path, or undefined where it cannot be had. */
export type ReadAcl = (path: string) => string | undefined;

/**
 * `read`, asked once about each path until Node next turns to its events: one run of checks comes
 * past the same folders many times, and nothing is remembered across a wait.
 */
export function oncePerTurn(read: ReadAcl): ReadAcl {
  const said = new Map<string, string | undefined>();
  return (path) => {
    if (!said.has(path)) {
      if (said.size === 0) setImmediate(() => said.clear());
      said.set(path, read(path));
    }
    return said.get(path);
  };
}

const listByLs: ReadAcl = (path) => {
  try {
    return execFileSync("/bin/ls", ["-lde", "--", path], {
      env: { LC_ALL: "C" },
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 5_000,
    });
  } catch {
    return undefined;
  }
};

/** The `ls` of macOS, in an empty environment; no reader on another system. */
export const readMacList: ReadAcl | undefined =
  process.platform === "darwin" ? oncePerTurn(listByLs) : undefined;

/** Takes the access list off a path. */
export type DropList = (path: string) => void;

const dropByChmod: DropList = (path) => {
  try {
    execFileSync("/bin/chmod", ["-N", path], {
      env: { LC_ALL: "C" },
      stdio: "ignore",
      timeout: 5_000,
    });
  } catch {
    // The list is read next, and says what is still there.
  }
};

/** The `chmod -N` of macOS, in an empty environment; nothing to take off on another system. */
export const dropMacList: DropList | undefined =
  process.platform === "darwin" ? dropByChmod : undefined;

/**
 * Creates `dir`, and what is above it, mode 0700 where missing. macOS hands a folder's list down to
 * what is made in it, so the list comes off `dir` where this very call made it. A folder that was
 * there before keeps its list, and is asked about it.
 */
export function makeFolder(dir: string, drop: DropList | undefined = dropMacList): void {
  const all = () => mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (drop === undefined) {
    all();
    return;
  }
  try {
    mkdirSync(dirname(dir), { recursive: true, mode: 0o700 });
    // Alone, so that it fails where something is there already: that one was not made here.
    mkdirSync(dir, { mode: 0o700 });
  } catch {
    all();
    return;
  }
  drop(dir);
}

/** What an entry may allow and still change nothing. Any other word, a new one too, may change. */
const MAC_HARMLESS = new Set([
  "read",
  "list",
  "execute",
  "search",
  "readattr",
  "readextattr",
  "readsecurity",
  "file_inherit",
  "directory_inherit",
  "limit_inherit",
  "only_inherit",
]);

/** ` <n>: <who>[ inherited] allow|deny <right>,<right>` */
const MAC_ENTRY = /^ (\d+): (.+) (allow|deny) ([a-z_]+(?:,[a-z_]+)*)$/;

/**
 * Why the access list of `path` lets an account other than this one and root change it, with the
 * command that takes the list away; undefined where it does not, and where `read` is undefined, as
 * off macOS. `admins` lets the group `admin` in, where the caller takes it for the mode too. `shut`
 * is for a folder of mode 0700, where nobody else has any business: whatever an entry allows is
 * refused there, reading too, which a list hands down to the files made inside. A list that cannot
 * be read, or a line that is not understood, counts as open.
 */
export function macListProblem(
  path: string,
  read: ReadAcl | undefined,
  { admins = false, shut = false, user = () => userInfo().username } = {},
): string | undefined {
  if (read === undefined) return undefined;
  const word = /^[\w@%+=:,./-]+$/.test(path) ? path : `'${path.replaceAll("'", "'\\''")}'`;
  const mend = `run chmod -N ${word} first`;
  const unread = `the access list of ${path} cannot be read, so it counts as open; ${mend}`;
  const said = read(path);
  // The first line ends with the name, whole: a name with line breaks, or with text that looks
  // like an entry, is passed over as one piece, and the entries start after it.
  const at = said?.indexOf(` ${path}\n`) ?? -1;
  if (said === undefined || at < 0 || said.slice(0, at).includes("\n")) return unread;
  const lines = said.slice(at + path.length + 2).split("\n");
  if (lines.pop() !== "") return unread;
  for (const [index, line] of lines.entries()) {
    const [, number, name = "", kind, rights = ""] = MAC_ENTRY.exec(line) ?? [];
    if (number !== String(index)) return unread;
    if (kind === "deny") continue;
    if (!shut && rights.split(",").every((right) => MAC_HARMLESS.has(right))) continue;
    const who = name.replace(/ inherited$/, "");
    if (who === `user:${user()}` || who === "user:root") continue;
    if (admins && who === "group:admin") continue;
    return `${path} has an access list that lets ${who} ${shut ? "into" : "change"} it; ${mend}`;
  }
  return undefined;
}
