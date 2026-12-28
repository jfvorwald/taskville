// The sign-in keys from a local file, in the shape Access publishes them: {"keys": [...]}. Before
// G10 the relay may reach nothing outside this computer, so it fetches none. The code that does
// comes after the owner's answer.

import { readOwn, UntrustedError } from "./owned.ts";

/** Its message is for the owner's terminal. */
export class KeysError extends Error {}

function holdsKeys(text: string): boolean {
  try {
    const { keys } = JSON.parse(text) as { keys?: unknown };
    return (
      Array.isArray(keys) && keys.some((key) => key?.kty === "RSA" && typeof key.kid === "string")
    );
  } catch {
    return false;
  }
}

function readKeys(path: string): string {
  let text: string | undefined;
  try {
    // They are public keys, so others may read them. Who can write them can sign in as anybody.
    text = readOwn(path, 0o022);
  } catch (error) {
    throw new KeysError(
      error instanceof UntrustedError ? error.message : `${path} cannot be read.`,
    );
  }
  if (text === undefined) throw new KeysError(`${path} does not exist.`);
  if (!holdsKeys(text)) throw new KeysError(`${path} holds no signing keys.`);
  return text;
}

/**
 * What the verifier asks for the keys with, in place of `fetch`: whatever address it names, the
 * answer is the file. Throws at once when the file cannot be used.
 */
export function keysFile(path: string): (url: string) => Promise<Response> {
  readKeys(path);
  return async () => new Response(readKeys(path));
}
