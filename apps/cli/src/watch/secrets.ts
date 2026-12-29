// The publisher's two secrets, in the Taskville home, mode 0600, written and checked as the
// engine writes its tokens. The publisher reads them itself, so no caller has to pass one in an
// argument, an environment or a message. No error here says what a file holds.

import {
  closeSync,
  constants,
  fstatSync,
  linkSync,
  openSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { loadOrCreateToken } from "@taskville/engine/src/auth/token-file.ts";
import { privateFilesProblem } from "@taskville/engine/src/config/private-files.ts";
import { CliError, EXIT } from "../errors.ts";

/**
 * The rig's key, made at the relay (`relay add`). It can write this rig's state there. For a
 * hosted relay the line holds the key and then the pass for machines that the edge in front of it
 * asks for.
 */
export const RIG_KEY_FILE = "watch-key";
/** Made here and nowhere else. It goes into the hashed IDs and is never sent. */
export const ID_SECRET_FILE = "watch-id-secret";

const RIG_LINE = /^(tvw_[A-Za-z0-9_-]{43})(?:,([0-9a-f]{32}\.access),([0-9a-f]{64}))?$/;
const ID_SECRET = /^[A-Za-z0-9_-]{43,}$/;

const refused = (message: string) => new CliError(EXIT.auth, message);

export interface RigLine {
  key: string;
  /** A Cloudflare Access service token: it opens the way to the relay, and nothing else. */
  pass?: { id: string; secret: string };
}

/** The key, and the pass where there is one, or undefined where the line is not one of the two. */
export function rigLine(line: string): RigLine | undefined {
  const [, key, id, secret] = RIG_LINE.exec(line) ?? [];
  if (key === undefined) return undefined;
  return id === undefined || secret === undefined ? { key } : { key, pass: { id, secret } };
}

/** A line with a pass goes to a relay over TLS only, or the pass would go in the clear. */
export function passInTheClear(where: string): CliError {
  return refused(
    `A line with a pass for machines is only for a relay over https: ${where} for a relay on this computer`,
  );
}

/** Throws where private files cannot be checked, so that no key is kept there. */
function requirePrivateFiles(platform: string | undefined): void {
  const problem = privateFilesProblem(platform);
  if (problem !== undefined) throw refused(problem);
}

export function storeRigKey(home: string, line: string, platform?: string): void {
  requirePrivateFiles(platform);
  if (rigLine(line) === undefined) {
    throw refused(
      `Not a rig key: it is not what ${RIG_KEY_FILE} takes (tvw_ and 43 characters, alone or followed by a comma, the pass's client ID, a comma and its secret)`,
    );
  }
  // A new file, linked into place whole, and only where there is nothing: not over an older key,
  // and not through a link.
  const path = join(home, RIG_KEY_FILE);
  const temp = `${path}.${process.pid}.tmp`;
  rmSync(temp, { force: true });
  writeFileSync(temp, `${line}\n`, { mode: 0o600, flag: "wx" });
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
function readKeyFile(path: string, platform: string | undefined): string {
  requirePrivateFiles(platform);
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
    const uid = process.getuid?.();
    if (uid !== undefined && stats.uid !== uid) {
      throw refused(`The key file ${path} is owned by another user`);
    }
    if ((stats.mode & 0o077) !== 0) {
      const mode = (stats.mode & 0o777).toString(8).padStart(3, "0");
      throw refused(`The key file ${path} has mode ${mode}; run: chmod 600 ${path}`);
    }
    return readFileSync(fd, "utf8").trim();
  } finally {
    closeSync(fd);
  }
}

/** The stored line, checked: `rigLine` takes it apart. */
export function readRigKey(home: string, platform?: string): string {
  const path = join(home, RIG_KEY_FILE);
  const line = readKeyFile(path, platform);
  if (rigLine(line) === undefined) throw refused(`The key file ${path} does not hold a rig key`);
  return line;
}

/** At least 32 random bytes, made the first time it is asked for. */
export function idSecret(home: string): Buffer {
  const path = join(home, ID_SECRET_FILE);
  const stored = loadOrCreateToken(path);
  if (!ID_SECRET.test(stored)) throw refused(`The ID secret file ${path} does not hold 32 bytes`);
  return Buffer.from(stored, "base64url");
}
