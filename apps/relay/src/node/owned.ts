// What a file or folder must be before the relay trusts it: the engine's rules for its home and its
// token files. Who can write the rigs file or the keys file can let anybody in.

import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readFileSync,
  type Stats,
} from "node:fs";
import { ensurePrivateDir } from "@taskville/engine/src/config/home.ts";
import {
  macListProblem,
  type ReadAcl,
  readMacList,
} from "@taskville/engine/src/config/private-files.ts";

/** Its message names the path and what is wrong, for the owner's terminal. */
export class UntrustedError extends Error {}

export const hasCode = (error: unknown, code: string): boolean =>
  (error as NodeJS.ErrnoException).code === code;

/**
 * The text of a file of this account's own, or undefined where there is none. As the engine reads a
 * token file (`auth/token-file.ts`): no link, a regular file, this account's, and none of the
 * `forbidden` mode bits. `repair` is what to do about one that others could write to.
 */
export function readOwn(
  path: string,
  forbidden: number,
  repair = `Replace it from a source you trust, then run: chmod 600 ${path}`,
): string | undefined {
  let file: number;
  try {
    // Without O_NONBLOCK, opening a FIFO would wait for somebody to write to it.
    file = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (error) {
    if (hasCode(error, "ENOENT")) return undefined;
    if (hasCode(error, "ELOOP")) throw new UntrustedError(`${path} is a link.`);
    throw error;
  }
  try {
    const stats = fstatSync(file);
    if (!stats.isFile()) throw new UntrustedError(`${path} is not a regular file.`);
    const uid = process.getuid?.();
    if (uid !== undefined && stats.uid !== uid) {
      throw new UntrustedError(`${path} belongs to another account.`);
    }
    if ((stats.mode & forbidden) !== 0) {
      throw new UntrustedError(
        (stats.mode & 0o022) !== 0
          ? `${path} can be written by others, so what it holds cannot be trusted. ${repair}`
          : `${path} is open to others; run: chmod 600 ${path}`,
      );
    }
    return readFileSync(file, "utf8");
  } finally {
    closeSync(file);
  }
}

/**
 * Folders whose macOS access list was read and lets nobody else in. Every sign-in comes through
 * `ownFolder`, and reading a list starts a program, so a clean one is read once in a run. By the
 * folder itself, not its path alone: one made in its place can take entries over from above.
 */
const listsRead = new Map<string, string>();

/**
 * The rigs' folder, kept as the engine keeps its home (`config/home.ts`), with one rule more: a
 * folder others can write to is refused as it is, not tightened, for they may have put something in
 * it. False where there is none and `create` is off.
 */
export function ownFolder(
  folder: string,
  create: boolean,
  acl: ReadAcl | undefined = readMacList,
): boolean {
  let stats: Stats | undefined;
  try {
    stats = lstatSync(folder);
  } catch (error) {
    if (!hasCode(error, "ENOENT")) throw error;
    if (!create) return false;
  }
  if (stats !== undefined && !stats.isSymbolicLink() && (stats.mode & 0o022) !== 0) {
    throw new UntrustedError(
      `${folder} can be written by others. Check what is in it, then run: chmod 700 ${folder}`,
    );
  }
  try {
    // The list is read below, once.
    ensurePrivateDir(folder, { read: null });
  } catch {
    // Its own words speak of the Taskville home.
    throw new UntrustedError(`${folder} must be a folder of this account, not a link.`);
  }
  const { dev, ino } = lstatSync(folder);
  const itself = `${dev}:${ino}`;
  // A number can be given again, so one that was just made is always read.
  if (stats === undefined || listsRead.get(folder) !== itself) {
    // Shut to everyone else, as the home is: the files in it are behind that.
    const open = macListProblem(folder, acl, { shut: true });
    if (open !== undefined) throw new UntrustedError(open);
    listsRead.set(folder, itself);
  }
  return true;
}
