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

/** A word `cmd.exe` takes as it stands. */
const PLAIN_WORD = /^[A-Za-z0-9@/._-]+$/;

/**
 * How to start pnpm. On Windows it is often `pnpm.cmd`, which Node starts only through a shell,
 * so there the words are joined into one command line. They must be the code's own words, never a
 * user's, and anything the shell would read as more than a word is refused.
 */
export function pnpmStart(
  args: readonly string[],
  platform: string = process.platform,
): { command: string; args: string[]; shell: boolean } {
  if (platform !== "win32") return { command: "pnpm", args: [...args], shell: false };
  if (!args.every((arg) => PLAIN_WORD.test(arg))) {
    throw new Error("Only plain words can be passed to pnpm on Windows");
  }
  return { command: ["pnpm", ...args].join(" "), args: [], shell: true };
}
