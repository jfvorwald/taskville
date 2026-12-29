// What a file mode says elsewhere, an access list says on Windows. For the tests of both apps.
import { execFileSync } from "node:child_process";
import { chmodSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileList, runPowerShell } from "../src/config/private-files.ts";

const windows = process.platform === "win32";
const SYSTEM = "S-1-5-18";
const ADMINISTRATORS = "S-1-5-32-544";
const OWNER_RIGHTS = "S-1-3-4";
const EVERYONE = "S-1-1-0";
const INHERIT_ONLY = 0x08;
let account: string | undefined;

function me(): string {
  account ??= runPowerShell(
    "[Console]::Out.Write([Security.Principal.WindowsIdentity]::GetCurrent().User.Value)",
    {},
  );
  if (account === undefined) throw new Error("this account could not be told");
  return account;
}

/**
 * The permission bits of `path`. On Windows, which has none, the access list answers: 0600 for a
 * file and 0700 for a folder that only this account, the system and the administrators may open,
 * and 0666 or 0777 for one that somebody else may.
 */
export function mode(path: string): number {
  if (!windows) return statSync(path).mode & 0o777;
  const folder = statSync(path).isDirectory();
  const list = fileList(path);
  if (list === undefined) throw new Error(`the access list of ${path} could not be read`);
  const ours = [me(), SYSTEM, ADMINISTRATORS, OWNER_RIGHTS];
  const own =
    list.entries?.every(
      ({ kind, flags, sid }) => kind === "D" || (flags & INHERIT_ONLY) !== 0 || ours.includes(sid),
    ) === true;
  if (own) return folder ? 0o700 : 0o600;
  return folder ? 0o777 : 0o666;
}

/** Lets other accounts of this computer read `path`: elsewhere by giving it the mode `posix`. */
export function letOthersRead(
  path: string,
  posix = statSync(path).isDirectory() ? 0o755 : 0o644,
): void {
  if (!windows) {
    chmodSync(path, posix);
    return;
  }
  const icacls = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "icacls.exe");
  execFileSync(icacls, [path, "/grant", `*${EVERYONE}:(R)`], { stdio: "ignore" });
}
