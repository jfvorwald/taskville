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
  macListProblem,
  type PrivateOptions,
  privateHomeProblem,
  type ReadAcl,
  type RunPowerShell,
  readMacList,
} from "@taskville/engine/src/config/private-files.ts";
import { replaceFile } from "@taskville/engine/src/config/replace-file.ts";
import { homeUnusable, visible } from "../context.ts";
import { CliError, EXIT } from "../errors.ts";
import { type RelayAddress, relayAddress } from "./address.ts";

/**
 * The rig's key, made at the relay (`relay add`). It can write this rig's state there. For a
 * hosted relay the line holds the key and then the pass for machines that the edge in front of it
 * asks for. The file's second line is the relay they were given for.
 */
export const RIG_KEY_FILE = "watch-key";
/** Made here and nowhere else. It goes into the hashed IDs and is never sent. */
export const ID_SECRET_FILE = "watch-id-secret";

const RIG_LINE = /^(tvw_[A-Za-z0-9_-]{43})(?:,([0-9a-f]{32}\.access),([0-9a-f]{64}))?$/;
const ID_SECRET = /^[A-Za-z0-9_-]{43,}$/;

const refused = (message: string) => new CliError(EXIT.auth, message);

/** On Windows: throws unless the home's access list passes (`private-files.ts`). */
function requirePrivateHome(home: string, options: PrivateOptions): void {
  const problem = privateHomeProblem(home, options);
  if (problem !== undefined) throw refused(problem);
}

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

/** Keeps the line with the relay it is for. `replace` puts it in another relay's place. */
export function storeRigKey(
  home: string,
  line: string,
  to: RelayAddress,
  {
    replace = false,
    platform,
    run,
    acl = readMacList,
  }: {
    replace?: boolean;
    platform?: string;
    run?: RunPowerShell;
    /** Reads a Mac's access list; none on another system. */
    acl?: ReadAcl | undefined;
  } = {},
): void {
  if (rigLine(line) === undefined) {
    throw refused(
      `Not a rig key: it is not what ${RIG_KEY_FILE} takes (tvw_ and 43 characters, alone or followed by a comma, the pass's client ID, a comma and its secret)`,
    );
  }
  // A new file, put in place whole. Unless told to replace, only where there is nothing: not over
  // an older key, and not through a link.
  const path = join(home, RIG_KEY_FILE);
  const temp = `${path}.${process.pid}.tmp`;
  // Looked up again right before: a person may take minutes to type the key.
  requirePrivateHome(home, { platform, run, fresh: true });
  const open = macListProblem(home, acl, { shut: true });
  if (open !== undefined) throw refused(open);
  rmSync(temp, { force: true });
  try {
    writeFileSync(temp, `${line}\n${to.url}\n`, { mode: 0o600, flag: "wx" });
  } catch (error) {
    // No part of the key stays behind on a full disk. What was there already is not this one's.
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") rmSync(temp, { force: true });
    throw error;
  }
  try {
    // A rename replaces what is at the path, a link too, and follows none.
    if (replace) replaceFile(temp, path);
    else linkSync(temp, path);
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
    return readFileSync(fd, "utf8");
  } finally {
    closeSync(fd);
  }
}

/** A key file that the system could not read, in one sentence. A read of an open file names none. */
function unread(home: string, path: string, error: unknown): unknown {
  const { code } = error as NodeJS.ErrnoException;
  if (error instanceof CliError || code === undefined) return error;
  const why =
    homeUnusable(home, { code, path }) ??
    `${visible(path)} cannot be read (${code}): try again, or move that file away and give the rig key once more`;
  return new CliError(EXIT.auth, why);
}

/** The stored line and the relay it is for, both checked. An older file names no relay. */
function readStored(home: string, platform: string = process.platform) {
  const path = join(home, RIG_KEY_FILE);
  let text: string;
  try {
    text = readKeyFile(path, platform).replace(/\n$/, "");
  } catch (error) {
    throw unread(home, path, error);
  }
  const [line = "", address, ...more] = text.split("\n");
  if (rigLine(line) === undefined) throw refused(`The key file ${path} does not hold a rig key`);
  // A second line that cannot be read is not taken for none: none would count on this computer.
  if (more.length > 0 || (address !== undefined && relayAddress(address)?.url !== address)) {
    throw refused(
      `The key file ${path} does not say which relay its key is for: remove it and give the line again`,
    );
  }
  return { line, address };
}

/** Why the stored key is not sent to `to`, or undefined where it was given for that relay. */
function notFor(stored: { address: string | undefined }, to: RelayAddress): string | undefined {
  const { address } = stored;
  if (address === undefined) {
    return to.tls
      ? `was kept without an address, which counts for a relay on this computer only, so it is not sent to ${to.url}`
      : undefined;
  }
  return address === to.url
    ? undefined
    : `was given for ${address}, so it is not sent to ${to.url}`;
}

/** As `notFor`, of the key file in the home. */
export function keyOfAnotherRelay(
  home: string,
  to: RelayAddress,
  platform?: string,
): string | undefined {
  return notFor(readStored(home, platform), to);
}

/**
 * The stored line for this relay, checked: `rigLine` takes it apart. One given for another relay
 * is refused here, before anything connects.
 */
export function readRigKey(home: string, to: RelayAddress, platform?: string): string {
  const stored = readStored(home, platform);
  const why = notFor(stored, to);
  if (why !== undefined) {
    throw refused(
      `The rig key in ${join(home, RIG_KEY_FILE)} ${why}. To give the line for that relay, run \`taskville watch on --relay ${to.url}\``,
    );
  }
  return stored.line;
}

/** At least 32 random bytes, made the first time it is asked for. */
export function idSecret(home: string): Buffer {
  const path = join(home, ID_SECRET_FILE);
  const stored = loadOrCreateToken(path);
  if (!ID_SECRET.test(stored)) throw refused(`The ID secret file ${path} does not hold 32 bytes`);
  return Buffer.from(stored, "base64url");
}
