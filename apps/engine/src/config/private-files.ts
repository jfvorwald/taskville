// The check that the files of a Taskville home are private on Windows (decision #710, D2): only
// this account, the system and administrators may open the Taskville folder and what is in it.
// Taskville sets this when it creates the folder and checks it at every start, and does not start
// when anybody else may open it. Elsewhere each file's owner and mode are checked where it is
// opened, and nothing here does anything.
//
// Windows has no modes, so the access lists are read with the Windows PowerShell that comes with
// Windows, without a native module. Accounts are named by their SIDs, which are the same in every
// language. The folder's name goes to PowerShell in the environment, never into its command, and
// PowerShell only reports: the rule is applied here. Whatever keeps the answer from being read
// whole is a refusal.
//
// Access lists mean what they say only on a local drive that keeps them, so a home on a share or
// on FAT is refused, as is a home that is itself a link. A link above the home is followed first,
// and the real folder is judged and used. The folders above it, up to the drive, must not let
// another account rename or replace what is on the way (adding to them is fine), and none may
// still be a link or a mounted drive. Not checked:
// what is added while Taskville runs (the next start or `watch` command sees it). Backup
// Operators can read past any access list.

import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, realpathSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";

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
const TIMEOUT_MS = 30_000;
const MAX_OUTPUT_BYTES = 32 * 1024 * 1024;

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
$dir = $env:TASKVILLE_CHECK_DIR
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
const runPowerShell: RunPowerShell = (script, env) => {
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
/** `\\server\share` with either slash; `\\?\C:\` is a drive of this computer. */
const SHARE = /^[\\/]{2}(?![?.][\\/][A-Za-z]:)/;

/** A folder's owner and entries, or undefined unless every one is understood. */
function parseList(
  owner: string,
  list: string | undefined,
): Pick<Folder, "owner" | "entries"> | undefined {
  if (!SID.test(owner) || list === undefined) return undefined;
  if (list === "none") return { owner, entries: undefined };
  const entries: Entry[] = [];
  for (const text of list === "" ? [] : list.split(",")) {
    const [, kind, mask, flags, sid = ""] = ENTRY.exec(text) ?? [];
    // Only a kind of its own may name no account.
    if (kind === undefined || (sid === "" && kind !== "X")) return undefined;
    entries.push({ kind: kind as Entry["kind"], mask: Number(mask), flags: Number(flags), sid });
  }
  return { owner, entries };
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

/**
 * The first folder above that would let somebody else put another folder or file in the place of
 * what is below it, as a clause, or undefined. Adding to it does not, except to the folder a
 * program is run from (`addsTo`).
 */
function swappable({ me, above }: Report, addsTo?: string): [string, string] | undefined {
  const trusted = trustedBy(me);
  for (const folder of above) {
    // Followed before the check, so one seen here turned into a link or a mounted drive since.
    if (folder.link) {
      return [folder.path, "is a link or a mounted drive, and what it leads to is not checked"];
    }
    if (!trusted.has(folder.owner)) {
      return [
        folder.path,
        `belongs to another account (${folder.owner}), which can rename or replace what is in it`,
      ];
    }
    // The root of a drive cannot be deleted or renamed, whatever its list says.
    const root = dirname(folder.path) === folder.path;
    const rights = (root ? REPLACES & ~DELETE : REPLACES) | (folder.path === addsTo ? ADDS : 0);
    const account = other(folder.entries, me, rights);
    if (account !== undefined) {
      const what = folder.path === addsTo ? "add, rename or replace" : "rename or replace";
      return [
        folder.path,
        `lets another account (${account || "not named"}) ${what} what is in it`,
      ];
    }
  }
  return undefined;
}

/** Why a folder above the home lets it be swapped, as the sentence to show, or undefined. */
function aboveProblem(home: string, report: Report): string | undefined {
  const found = swappable(report);
  if (found === undefined) return undefined;
  return `Taskville does not start: ${found[0]} ${found[1]}, and the Taskville folder ${home} is below it. Use a folder in your own user profile, or a new folder directly below the drive.`;
}

/** Why the reported folder breaks the rule, as the sentence to show, or undefined. */
function judge(home: string, report: Report): string | undefined {
  const { me, drive, items } = report;
  const unfit = driveProblem(home, drive) ?? aboveProblem(home, report);
  if (unfit !== undefined) return unfit;
  const allowed = new Set([me, SYSTEM, ADMINISTRATORS]);
  // No command to close it: one that resets a list hands the tokens to whoever the parent lets in.
  const anew = `Move ${home} away; Taskville makes a new one.`;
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

/**
 * On Windows, the refusal for a home whose way ends in a link to nothing, found without running
 * anything: what was behind the link may still be there under another name, and in use.
 */
export function deadWayProblem(
  home: string,
  platform: string = process.platform,
): string | undefined {
  if (platform !== "win32" || SHARE.test(home)) return undefined;
  const at = reached(resolve(home));
  if ("broken" in at) return leadsNowhere(at.broken);
  const found = lstatSync(at.folder, { throwIfNoEntry: false });
  return found?.isSymbolicLink() && !existsSync(at.folder) ? leadsNowhere(at.folder) : undefined;
}

const leadsNowhere = (link: string) =>
  `Taskville does not start: ${link} is a link that leads nowhere.`;

/** The home as Taskville uses it: on Windows the real folder behind any link above it. */
export function usedHome(home: string, platform: string = process.platform): string {
  if (platform !== "win32" || SHARE.test(home)) return home;
  const at = reached(resolve(home));
  return "folder" in at ? at.folder : home;
}

/** Where to check, or why nothing is checked: a share, by its name or behind a link. */
function whereToCheck(
  home: string,
  options: PrivateOptions,
): { folder: string } | { problem: string } {
  // Nothing is looked up or made on a share.
  if (SHARE.test(home)) return { problem: onNetwork(home) };
  const at = reached(resolve(home), options.realpath);
  if ("broken" in at) return { problem: leadsNowhere(at.broken) };
  return SHARE.test(at.folder) ? { problem: onNetwork(at.folder) } : at;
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

/** The whole rule for a folder that is there, or that is to be made. */
function inspect(folder: string, make: boolean, run: RunPowerShell): string | undefined {
  const report = look(folder, { make, above: foldersAbove(folder) }, run);
  if (typeof report === "string") return report;
  const problem = judge(folder, report);
  // The folder itself is the first item; without it nothing was checked.
  if (problem === undefined && report.items[0]?.path !== "") {
    return `Taskville does not start: it cannot check who may open ${folder}, because Windows PowerShell did not answer in full. It does not run with files it cannot check.`;
  }
  return problem;
}

/** What this process found for each home, so that reading a file does not start PowerShell. */
const found = new Map<string, string | undefined>();

/**
 * Why the files in the home, which exists, cannot be kept private, or undefined. On Windows it is
 * looked up once in a process, unless `fresh` is asked for: each start of Taskville checks again.
 */
export function privateHomeProblem(home: string, options: PrivateOptions = {}): string | undefined {
  if ((options.platform ?? process.platform) !== "win32") return undefined;
  const at = whereToCheck(home, options);
  if ("problem" in at) return at.problem;
  const { folder } = at;
  if (options.fresh === true || !found.has(folder)) {
    found.set(folder, inspect(folder, false, options.run ?? runPowerShell));
  }
  return found.get(folder);
}

/**
 * As `privateHomeProblem`, and undefined where nothing is there at all. A link that leads nowhere,
 * at the home or above it, is something: its files would read as absent.
 */
export function presentHomeProblem(home: string, options: PrivateOptions = {}): string | undefined {
  if ((options.platform ?? process.platform) !== "win32") return undefined;
  const at = whereToCheck(home, options);
  if ("problem" in at) return at.problem;
  return exists(at.folder) ? privateHomeProblem(home, options) : undefined;
}

/** Why nothing may be made where the missing `folder` is to be: the folders that would hold it. */
function beforeMaking(folder: string, run: RunPowerShell): string | undefined {
  let nearest = dirname(folder);
  while (!exists(nearest) && dirname(nearest) !== nearest) nearest = dirname(nearest);
  const report = look(folder, { above: [nearest, ...foldersAbove(nearest)] }, run);
  if (typeof report === "string") return report;
  return driveProblem(folder, report.drive) ?? aboveProblem(folder, report);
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
  const before = beforeMaking(folder, run);
  if (before !== undefined) return before;
  found.set(folder, inspect(folder, true, run));
  return found.get(folder);
}

/** What `openPrivateHome` would say, with nothing made. */
export function plannedHomeProblem(home: string, options: PrivateOptions = {}): string | undefined {
  if ((options.platform ?? process.platform) !== "win32") return undefined;
  const at = whereToCheck(home, options);
  if ("problem" in at) return at.problem;
  if (exists(at.folder)) return privateHomeProblem(home, options);
  return beforeMaking(at.folder, options.run ?? runPowerShell);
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
  const found = swappable(report, dirname(file));
  if (found !== undefined) return no(`${found[0]} ${found[1]}`);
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
