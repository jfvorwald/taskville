import {
  closeSync,
  constants,
  fstatSync,
  openSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname } from "node:path";
import { privateHomeProblem } from "../config/private-files.ts";
import { generateSecret } from "./secrets.ts";

/** Raised when a token file exists but cannot be trusted. Never carries the token value. */
export class TokenFileError extends Error {
  override name = "TokenFileError";
}

const MIN_TOKEN_LENGTH = 32;
const NOFOLLOW = constants.O_NOFOLLOW ?? 0;
// Opening a FIFO for reading would otherwise block until a writer appears.
const NONBLOCK = constants.O_NONBLOCK ?? 0;

/**
 * Returns the token stored at `path`, creating the file with a new random
 * token and mode 0600 if it does not exist. The parent directory must exist
 * (it is the Taskville home, owned by the config module).
 *
 * An existing file is refused if it is a symlink, not a regular file, owned by
 * another user, readable or writable by group or others (on Windows: in a home
 * whose access list does not pass, `private-files.ts`), or does not hold a
 * plausible token. The caller decides how to report that; the file is never
 * silently rewritten, because the bridge token may be referenced elsewhere.
 */
export function loadOrCreateToken(path: string, platform: string = process.platform): string {
  const problem = privateHomeProblem(dirname(path), { platform });
  if (problem !== undefined) throw new TokenFileError(problem);
  const created = tryCreate(path);
  return created ?? readExisting(path, platform);
}

function tryCreate(path: string): string | undefined {
  let fd: number;
  try {
    fd = openSync(
      path,
      constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | NOFOLLOW,
      0o600,
    );
  } catch (err) {
    if (isErrno(err, "EEXIST")) return undefined;
    throw err;
  }
  const token = generateSecret();
  try {
    // writeFileSync on a descriptor loops until every byte is written.
    writeFileSync(fd, `${token}\n`);
  } catch (err) {
    closeSync(fd);
    // Never leave a partial file behind: it would block every later start.
    unlinkSync(path);
    // A write to an open file names no path, and whoever says it has to name the file.
    throw err instanceof Error ? Object.assign(err, { path }) : err;
  }
  closeSync(fd);
  return token;
}

function readExisting(path: string, platform: string): string {
  let fd: number;
  try {
    fd = openSync(path, constants.O_RDONLY | NOFOLLOW | NONBLOCK);
  } catch (err) {
    if (isErrno(err, "ELOOP")) throw new TokenFileError(`token file ${path} is a symlink`);
    throw err;
  }
  try {
    const stats = fstatSync(fd);
    if (!stats.isFile()) throw new TokenFileError(`token file ${path} is not a regular file`);
    const uid = process.getuid?.();
    if (uid !== undefined && stats.uid !== uid) {
      throw new TokenFileError(`token file ${path} is owned by another user`);
    }
    // Windows reports every file as open to all; there the home's access list was checked.
    if (platform !== "win32" && (stats.mode & 0o077) !== 0) {
      const mode = (stats.mode & 0o777).toString(8).padStart(3, "0");
      throw new TokenFileError(`token file ${path} has mode ${mode}; run: chmod 600 ${path}`);
    }
    const token = readFileSync(fd, "utf8").trim();
    if (token.length < MIN_TOKEN_LENGTH || /\s/.test(token)) {
      throw new TokenFileError(`token file ${path} does not hold a valid token`);
    }
    return token;
  } finally {
    closeSync(fd);
  }
}

function isErrno(err: unknown, code: string): boolean {
  return err instanceof Error && (err as NodeJS.ErrnoException).code === code;
}
