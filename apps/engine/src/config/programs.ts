// How Taskville finds the programs it starts. No imports: `pnpm bootstrap` loads this before
// anything is installed.

/**
 * Windows looks for a program in the working folder before PATH, and Taskville runs `git` inside
 * project folders: a `git.exe` a repository brought with it would run. Node's process library
 * skips the working folder while this variable is set in the environment of the process that
 * starts the program. Every module that starts a program by its name calls this.
 */
export function searchPathOnly(
  env: Record<string, string | undefined> = process.env,
  platform: string = process.platform,
): void {
  if (platform === "win32") env.NoDefaultCurrentDirectoryInExePath = "1";
}
