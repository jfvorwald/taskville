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
  const retries = (options.platform ?? process.platform) === "win32";
  for (let attempt = 1; ; attempt += 1) {
    try {
      rename(from, to);
      return;
    } catch (error) {
      const { code } = error as NodeJS.ErrnoException;
      if (!retries || attempt >= ATTEMPTS || !HELD.has(code ?? "")) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, PAUSE_MS);
    }
  }
}
