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
// on FAT is refused, as is a home that is itself a link. Not checked: the folders above the home,
// and anything added while Taskville runs (the next start or `watch` command sees it).

import { spawnSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";

/** Runs a script and returns what it printed, or undefined when it could not be run to its end. */
export type RunPowerShell = (script: string, env: Record<string, string>) => string | undefined;

export interface PrivateOptions {
  platform?: string | undefined;
  run?: RunPowerShell | undefined;
}

const SYSTEM = "S-1-5-18";
const ADMINISTRATORS = "S-1-5-32-544";
const TIMEOUT_MS = 30_000;
const MAX_OUTPUT_BYTES = 32 * 1024 * 1024;

/**
 * Sets the folder's access list when asked, then reports the owner and the allowed accounts of the
 * folder and of everything in it: a line `me`, a line `volume` with the drive's kind and file
 * system, a line per item, and `end` with their number. On a drive that keeps no access lists it
 * sets and lists nothing. It enters a folder only when that folder passes, so a wrong folder is not
 * walked through.
 * Only language features and .NET calls (a module path inherited from another PowerShell breaks
 * cmdlets), and only single quotes (nothing for a command line to take apart).
 */
const SCRIPT = `
$ErrorActionPreference = 'Stop'
$dir = $env:TASKVILLE_CHECK_DIR
if ($dir.StartsWith('\\\\?\\')) { $long = $dir }
elseif ($dir.StartsWith('\\\\')) { $long = '\\\\?\\UNC\\' + $dir.Substring(2) }
else { $long = '\\\\?\\' + $dir }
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
  [IO.Directory]::SetAccessControl($long, $new)
}
$out = [IO.StreamWriter]::new([Console]::OpenStandardOutput(), [Text.UTF8Encoding]::new($false))
$tab = [string][char]9
$out.WriteLine('me' + $tab + $me)
$out.WriteLine('volume' + $tab + $kind + $tab + $format)
$count = 0
$todo = [Collections.Generic.Stack[string]]::new()
if ($lists) { $todo.Push($long) }
while ($todo.Count -gt 0) {
  $path = $todo.Pop()
  try {
    $attributes = [IO.File]::GetAttributes($path)
    $folder = [bool]($attributes -band [IO.FileAttributes]::Directory)
    $link = [bool]($attributes -band [IO.FileAttributes]::ReparsePoint)
    if ($folder) { $security = [IO.Directory]::GetAccessControl($path, 'Access,Owner') }
    else { $security = [IO.File]::GetAccessControl($path, 'Access,Owner') }
    $owner = $security.GetOwner($sidType).Value
    $enter = $folder -and -not $link -and ($allowed -contains $owner)
    $sids = [Collections.Generic.List[string]]::new()
    foreach ($rule in $security.GetAccessRules($true, $true, $sidType)) {
      if ([string]$rule.AccessControlType -eq 'Allow') {
        $sids.Add($rule.IdentityReference.Value)
        if ($allowed -notcontains $rule.IdentityReference.Value) { $enter = $false }
      }
    }
    if ($link) { $kind = 'link' } else { $kind = 'plain' }
    $out.WriteLine('item' + $tab + $kind + $tab + $owner + $tab + [string]::Join(',', $sids) + $tab + $path.Substring($long.Length))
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
  items: Item[];
}

interface Item {
  /** Below the folder, `\\a\\b`; empty for the folder itself. */
  path: string;
  link: boolean;
  owner: string;
  allowed: string[];
}

const SID = /^S-1-\d+(-\d+)*$/;
const KEEPS_LISTS = /^(NTFS|ReFS)$/i;
/** `\\server\share` with either slash; `\\?\C:\` is a drive of this computer. */
const SHARE = /^[\\/]{2}(?![?.][\\/][A-Za-z]:)/;

/** The report, or undefined unless it is whole and every line of it is understood. */
function parseReport(output: string): Report | undefined {
  const lines = output.split(/\r?\n/);
  if (lines.pop() !== "") return undefined;
  const [first, me = "", ...more] = (lines.shift() ?? "").split("\t");
  const [volume, kind = "", format = "", ...others] = (lines.shift() ?? "").split("\t");
  const [end, count, ...rest] = (lines.pop() ?? "").split("\t");
  if (first !== "me" || more.length > 0 || !SID.test(me)) return undefined;
  if (volume !== "volume" || kind === "" || format === "" || others.length > 0) return undefined;
  if (end !== "end" || rest.length > 0 || count !== String(lines.length)) return undefined;
  const items: Item[] = [];
  for (const line of lines) {
    const [tag, kind, owner = "", sids, path, ...extra] = line.split("\t");
    if (tag !== "item" || (kind !== "plain" && kind !== "link")) return undefined;
    if (!SID.test(owner) || sids === undefined || path === undefined || extra.length > 0) {
      return undefined;
    }
    const allowed = sids === "" ? [] : sids.split(",");
    if (!allowed.every((sid) => SID.test(sid))) return undefined;
    items.push({ path, link: kind === "link", owner, allowed });
  }
  const report = { me, drive: { kind, format }, items };
  // The folder itself comes first; without it nothing was checked. A drive without access lists
  // is refused before any item.
  return items[0]?.path === "" || driveProblem("", report.drive) !== undefined ? report : undefined;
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

/** Why the reported folder breaks the rule, as the sentence to show, or undefined. */
function judge(home: string, { me, drive, items }: Report): string | undefined {
  const unfit = driveProblem(home, drive);
  if (unfit !== undefined) return unfit;
  const allowed = new Set([me, SYSTEM, ADMINISTRATORS]);
  const anew = `Move ${home} away so that Taskville makes it anew`;
  for (const item of items) {
    const at = `${home}${item.path}`;
    const no = `Taskville does not start: ${at}`;
    if (item.link) {
      const what = item.path === "" ? "Give the folder itself instead." : "Remove it.";
      return `${no} is a link, and what it leads to is not checked. ${what}`;
    }
    if (!allowed.has(item.owner)) {
      return `${no} belongs to another account (${item.owner}). ${RULE} ${anew}.`;
    }
    const other = item.allowed.find((sid) => !allowed.has(sid));
    if (other !== undefined) {
      const grants = [me, SYSTEM, ADMINISTRATORS].map((sid) => `"*${sid}:(OI)(CI)F"`).join(" ");
      return `${no} may be opened by another account (${other}). ${RULE} ${anew}, or close it with these two commands: icacls "${home}" /reset /t and then icacls "${home}" /inheritance:r /grant:r ${grants}`;
    }
  }
  return undefined;
}

function inspect(home: string, set: boolean, run: RunPowerShell): string | undefined {
  const output = run(SCRIPT, {
    TASKVILLE_CHECK_DIR: home,
    TASKVILLE_CHECK_SET: set ? "1" : "0",
  });
  const report = output === undefined ? undefined : parseReport(output);
  if (report === undefined) {
    return `Taskville does not start: it cannot check who may open ${home}, because Windows PowerShell did not answer in full. It does not run with files it cannot check.`;
  }
  return judge(home, report);
}

/** What this process found for each home, so that reading a file does not start PowerShell. */
const found = new Map<string, string | undefined>();

/**
 * Why the files in the home, which exists, cannot be kept private, or undefined. On Windows it is
 * looked up once in a process: each start of Taskville checks again.
 */
export function privateHomeProblem(home: string, options: PrivateOptions = {}): string | undefined {
  if ((options.platform ?? process.platform) !== "win32") return undefined;
  if (SHARE.test(home)) return onNetwork(home);
  const folder = resolve(home);
  if (!found.has(folder)) found.set(folder, inspect(folder, false, options.run ?? runPowerShell));
  return found.get(folder);
}

/**
 * As `privateHomeProblem`, and on Windows it creates a missing home first and then gives it the
 * access list of the rule. A home that was there is only checked.
 */
export function openPrivateHome(home: string, options: PrivateOptions = {}): string | undefined {
  if ((options.platform ?? process.platform) !== "win32") return undefined;
  // Nothing is made on a share.
  if (SHARE.test(home)) return onNetwork(home);
  const folder = resolve(home);
  let made: string | undefined;
  try {
    made = mkdirSync(folder, { recursive: true });
  } catch (error) {
    return `Taskville does not start: cannot create directory ${folder}: ${(error as Error).message}`;
  }
  if (made !== undefined) found.set(folder, inspect(folder, true, options.run ?? runPowerShell));
  return privateHomeProblem(folder, options);
}
