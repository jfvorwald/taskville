// The proof shows that hooks are refused where another account may change the Node they run. What
// it starts for that must never be anywhere that somebody can write, so the folder is not opened to
// anybody: it is opened to an account that no computer has. The installer reads the list and sees
// another account; Windows finds nobody who could use it.
import { runPowerShell } from "../../../engine/src/config/private-files.ts";

/** A well-formed account of a computer whose three numbers no computer has. */
export const NOBODY = "S-1-5-21-1111111111-2222222222-3333333333-1001";

/** What ends the proof from outside: Ctrl-C, Ctrl-Break, a closed console, a request to end. */
const STOPS = ["SIGINT", "SIGBREAK", "SIGHUP", "SIGTERM"];

interface Options {
  set?: (what: "open" | "close", folder: string) => void;
  stops?: {
    once(signal: string, heard: () => void): unknown;
    removeListener(signal: string, heard: () => void): unknown;
    exit(code: number): unknown;
  };
}

// By the ID as it is: `icacls` looks for the account's name first and ends with 1332 where there is
// none, to grant as to remove.
const SET = `
$ErrorActionPreference = 'Stop'
$folder = $env:TASKVILLE_PROOF_FOLDER
$nobody = [Security.Principal.SecurityIdentifier]::new($env:TASKVILLE_PROOF_ACCOUNT)
$security = [IO.Directory]::GetAccessControl($folder)
if ($env:TASKVILLE_PROOF_WHAT -eq 'open') {
  $security.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($nobody, 'Modify', 'ContainerInherit,ObjectInherit', 'None', 'Allow'))
} else {
  $security.PurgeAccessRules($nobody)
}
[IO.Directory]::SetAccessControl($folder, $security)
'done'
`;

function setList(what: "open" | "close", folder: string): void {
  const said = runPowerShell(SET, {
    TASKVILLE_PROOF_FOLDER: folder,
    TASKVILLE_PROOF_ACCOUNT: NOBODY,
    TASKVILLE_PROOF_WHAT: what,
  });
  if (said?.trim() !== "done") {
    throw new Error(`PowerShell did not ${what} the access list of ${folder}`);
  }
}

/**
 * Lets the account of nobody change `folder` and what is made in it while `step` runs. The grant is
 * taken back when the step ends, however it ends, and when the proof is stopped in the middle.
 */
export async function openedToNobody(
  folder: string,
  step: () => Promise<void>,
  { set = setList, stops = process }: Options = {},
): Promise<void> {
  const back = () => set("close", folder);
  const stopped = () => {
    back();
    stops.exit(130);
  };
  for (const signal of STOPS) stops.once(signal, stopped);
  try {
    set("open", folder);
    try {
      await step();
    } finally {
      back();
    }
  } finally {
    for (const signal of STOPS) stops.removeListener(signal, stopped);
  }
}

/** Every account that an entry allows anything on the folder or what is in it, if it has a name. */
const WHO = `
$ErrorActionPreference = 'Stop'
$me = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$own = @($me, 'S-1-5-18', 'S-1-5-32-544', 'S-1-3-0', 'S-1-3-4')
$found = @{}
$paths = @($env:TASKVILLE_PROOF_FOLDER) + [IO.Directory]::GetFileSystemEntries($env:TASKVILLE_PROOF_FOLDER, '*', 'AllDirectories')
foreach ($path in $paths) {
  if ([IO.Directory]::Exists($path)) { $security = [IO.Directory]::GetAccessControl($path) }
  else { $security = [IO.File]::GetAccessControl($path) }
  foreach ($rule in $security.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier])) {
    if ([string]$rule.AccessControlType -eq 'Allow') { $found[$rule.IdentityReference.Value] = $rule.IdentityReference }
  }
}
foreach ($sid in $found.Keys) {
  if ($own -contains $sid) { continue }
  try { [void]$found[$sid].Translate([Security.Principal.NTAccount]); $sid } catch { }
}
'end'
`;

/**
 * On Windows, the accounts other than one's own, the system and the administrators that this
 * computer knows and that may open the folder or something in it.
 */
export function accountsThatMayOpen(folder: string): string[] {
  const lines = runPowerShell(WHO, { TASKVILLE_PROOF_FOLDER: folder })?.trim().split(/\r?\n/);
  if (lines?.pop() !== "end") {
    throw new Error(`PowerShell did not say who may open ${folder}`);
  }
  return lines.sort();
}
