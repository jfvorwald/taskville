// The proof shows that hooks are refused where another account may change the Node they run. What
// it starts for that must never be anywhere that somebody can write, so the folder is not opened to
// anybody: it is opened to an account that no computer has. The installer reads the list and sees
// another account; Windows finds nobody who could use it.
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { runPowerShell } from "../../../engine/src/config/private-files.ts";

/** A well-formed account of a computer whose three numbers no computer has. */
export const NOBODY = "S-1-5-21-1111111111-2222222222-3333333333-1001";

/** What ends the proof from outside: Ctrl-C, Ctrl-Break, a closed console, a request to end. */
const STOPS = ["SIGINT", "SIGBREAK", "SIGHUP", "SIGTERM"];

interface Options {
  run?: (args: string[]) => void;
  stops?: {
    once(signal: string, heard: () => void): unknown;
    removeListener(signal: string, heard: () => void): unknown;
    exit(code: number): unknown;
  };
}

function icacls(args: string[]): void {
  const program = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "icacls.exe");
  execFileSync(program, args, { stdio: "ignore" });
}

/**
 * Lets the account of nobody change `folder` and what is made in it while `step` runs. The grant is
 * taken back when the step ends, however it ends, and when the proof is stopped in the middle.
 */
export async function openedToNobody(
  folder: string,
  step: () => Promise<void>,
  { run = icacls, stops = process }: Options = {},
): Promise<void> {
  // The folder is the proof's own and newly made, so the grant is all it lists of its own: resetting
  // it takes exactly that away. `/remove` ends with 1332 for an account that has no name.
  const back = () => run([folder, "/reset"]);
  const stopped = () => {
    back();
    stops.exit(130);
  };
  for (const signal of STOPS) stops.once(signal, stopped);
  try {
    run([folder, "/grant", `*${NOBODY}:(OI)(CI)M`]);
    await step();
  } finally {
    for (const signal of STOPS) stops.removeListener(signal, stopped);
    back();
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
