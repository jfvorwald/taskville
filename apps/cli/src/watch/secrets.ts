// The publisher's two secrets, in the Taskville home, mode 0600, written and checked as the
// engine writes its tokens. The publisher reads them itself, so no caller has to pass one in an
// argument, an environment or a message. No error here says what a file holds.

import {
  closeSync,
  constants,
  fstatSync,
  linkSync,
  lstatSync,
  openSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { loadOrCreateToken } from "@taskville/engine/src/auth/token-file.ts";
import {
  type PrivateOptions,
  privateHomeProblem,
  type RunPowerShell,
} from "@taskville/engine/src/config/private-files.ts";
import { CliError, EXIT } from "../errors.ts";

/** The rig's key, made at the relay (`relay add`). It can write this rig's state there. */
export const RIG_KEY_FILE = "watch-key";
/** Made here and nowhere else. It goes into the hashed IDs and is never sent. */
export const ID_SECRET_FILE = "watch-id-secret";

const RIG_KEY = /^tvw_[A-Za-z0-9_-]{43}$/;
const ID_SECRET = /^[A-Za-z0-9_-]{43,}$/;

const refused = (message: string) => new CliError(EXIT.auth, message);

/** On Windows: throws unless the home's access list passes (`private-files.ts`). */
function requirePrivateHome(home: string, options: PrivateOptions): void {
  const problem = privateHomeProblem(home, options);
  if (problem !== undefined) throw refused(problem);
}

export function storeRigKey(
  home: string,
  key: string,
  platform: string = process.platform,
  run?: RunPowerShell,
): void {
  if (!RIG_KEY.test(key)) {
    throw refused(`Not a rig key: it is not what ${RIG_KEY_FILE} takes (tvw_ and 43 characters)`);
  }
  // A new file, linked into place whole, and only where there is nothing: not over an older key,
  // and not through a link.
  const path = join(home, RIG_KEY_FILE);
  const temp = `${path}.${process.pid}.tmp`;
  // Looked up again right before: a person may take minutes to type the key.
  requirePrivateHome(home, { platform, run, fresh: true });
  rmSync(temp, { force: true });
  writeFileSync(temp, `${key}\n`, { mode: 0o600, flag: "wx" });
  try {
    linkSync(temp, path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    throw refused(`There is already a file at ${path}, so no key was stored`);
  } finally {
    rmSync(temp, { force: true });
  }
}

/**
 * What the key file holds, under the checks the engine makes of its tokens: a plain file of this
 * user, closed to others, and no link. The engine's own reading is not used, because it makes a
 * missing file, and a key made up here would be no rig's.
 */
function readKeyFile(path: string, platform: string): string {
  // Windows has no O_NOFOLLOW, and a file link there may name a path on the network.
  if (platform === "win32" && lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink()) {
    throw refused(`The key file ${path} is a symlink`);
  }
  let fd: number;
  try {
    // Without blocking, or a pipe in the file's place would hold the open.
    const noFollow = constants.O_NOFOLLOW ?? 0;
    fd = openSync(path, constants.O_RDONLY | noFollow | (constants.O_NONBLOCK ?? 0));
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (code === "ENOENT") throw refused(`No rig key at ${path}`);
    if (code === "ELOOP") throw refused(`The key file ${path} is a symlink`);
    throw error;
  }
  try {
    const stats = fstatSync(fd);
    if (!stats.isFile()) throw refused(`The key file ${path} is not a regular file`);
    requirePrivateHome(dirname(path), { platform });
    const uid = process.getuid?.();
    if (uid !== undefined && stats.uid !== uid) {
      throw refused(`The key file ${path} is owned by another user`);
    }
    if (platform !== "win32" && (stats.mode & 0o077) !== 0) {
      const mode = (stats.mode & 0o777).toString(8).padStart(3, "0");
      throw refused(`The key file ${path} has mode ${mode}; run: chmod 600 ${path}`);
    }
    return readFileSync(fd, "utf8").trim();
  } finally {
    closeSync(fd);
  }
}

export function readRigKey(home: string, platform: string = process.platform): string {
  const path = join(home, RIG_KEY_FILE);
  const key = readKeyFile(path, platform);
  if (!RIG_KEY.test(key)) throw refused(`The key file ${path} does not hold a rig key`);
  return key;
}

/** At least 32 random bytes, made the first time it is asked for. */
export function idSecret(home: string): Buffer {
  const path = join(home, ID_SECRET_FILE);
  const stored = loadOrCreateToken(path);
  if (!ID_SECRET.test(stored)) throw refused(`The ID secret file ${path} does not hold 32 bytes`);
  return Buffer.from(stored, "base64url");
}
