// The publisher's two secrets, in the Taskville home, mode 0600, written and checked as the
// engine writes its tokens. The publisher reads them itself, so no caller has to pass one in an
// argument, an environment or a message. No error here says what a file holds.

import { existsSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { loadOrCreateToken } from "@taskville/engine/src/auth/token-file.ts";
import { CliError, EXIT } from "../errors.ts";

/** The rig's key, made at the relay (`relay add`). It can write this rig's state there. */
export const RIG_KEY_FILE = "watch-key";
/** Made here and nowhere else. It goes into the hashed IDs and is never sent. */
export const ID_SECRET_FILE = "watch-id-secret";

const RIG_KEY = /^tvw_[A-Za-z0-9_-]{43}$/;
const ID_SECRET = /^[A-Za-z0-9_-]{43,}$/;

const refused = (message: string) => new CliError(EXIT.auth, message);

export function storeRigKey(home: string, key: string): void {
  if (!RIG_KEY.test(key)) {
    throw refused(`Not a rig key: it is not what ${RIG_KEY_FILE} takes (tvw_ and 43 characters)`);
  }
  // A new file renamed into place: an older one, or a link, is replaced and never written into.
  const path = join(home, RIG_KEY_FILE);
  const temp = `${path}.${process.pid}.tmp`;
  rmSync(temp, { force: true });
  writeFileSync(temp, `${key}\n`, { mode: 0o600, flag: "wx" });
  renameSync(temp, path);
}

export function readRigKey(home: string): string {
  const path = join(home, RIG_KEY_FILE);
  // Asked first, because the read below would make a missing file.
  if (!existsSync(path)) throw refused(`No rig key at ${path}`);
  const key = loadOrCreateToken(path);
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
