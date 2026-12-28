/**
 * The check that the files of a Taskville home are private. Elsewhere each file's owner and mode
 * are checked where it is opened. Windows has no modes (Node reports every file as open to all),
 * and no other check is decided there yet (decision #710, D2), so nothing that keeps a secret
 * runs on Windows.
 */
export const WINDOWS_REFUSAL =
  "Taskville does not run on Windows itself yet: Windows has no file modes, so it cannot check that only your account may open its token and settings files. Run it inside WSL2.";

/** Why private files cannot be kept on this system, or undefined. */
export function privateFilesProblem(platform: string = process.platform): string | undefined {
  return platform === "win32" ? WINDOWS_REFUSAL : undefined;
}
