import { renameSync } from "node:fs";

const ATTEMPTS = 100;
const PAUSE_MS = 10;
/** What Windows answers while another process has the file open. */
const HELD = new Set(["EPERM", "EACCES", "EBUSY"]);

/**
 * Renames `from` onto `to`, as the last step of writing a file whole. Windows refuses while
 * another process has `to` open (a reader, a virus scanner), so there it tries again for about a
 * second.
 */
export function replaceFile(
  from: string,
  to: string,
  options: { platform?: string; rename?: (from: string, to: string) => void } = {},
): void {
  const rename = options.rename ?? renameSync;
  whileHeld(() => rename(from, to), options.platform);
}

/** Takes `step`, which Windows refuses while another process has its file open, as said above. */
export function whileHeld(step: () => void, platform: string = process.platform): void {
  const retries = platform === "win32";
  for (let attempt = 1; ; attempt += 1) {
    try {
      step();
      return;
    } catch (error) {
      const { code } = error as NodeJS.ErrnoException;
      if (!retries || attempt >= ATTEMPTS || !HELD.has(code ?? "")) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, PAUSE_MS);
    }
  }
}
