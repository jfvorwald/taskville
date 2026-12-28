// The sign-in keys from a local file, in the shape Access publishes them: {"keys": [...]}. Before
// G10 the relay may reach nothing outside this computer, so it fetches none. The code that does
// comes after the owner's answer.

import { readOwn, UntrustedError } from "./owned.ts";

/** Its message is for the owner's terminal. */
export class KeysError extends Error {}

/** Imported as the verifier does it (staging's `access.ts`): one key it cannot take, and it has none. */
async function usable(text: string): Promise<boolean> {
  try {
    const { keys } = JSON.parse(text) as { keys: { kty?: unknown; kid?: unknown }[] };
    let taken = 0;
    for (const jwk of keys) {
      if (jwk.kty !== "RSA" || typeof jwk.kid !== "string") continue;
      await crypto.subtle.importKey(
        "jwk",
        jwk as never,
        { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
        false,
        ["verify"],
      );
      taken++;
    }
    return taken > 0;
  } catch {
    return false;
  }
}

async function readKeys(path: string): Promise<string> {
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
  if (!(await usable(text))) throw new KeysError(`${path} holds no signing keys that can be used.`);
  return text;
}

/**
 * What the verifier asks for the keys with, in place of `fetch`: whatever address it names, the
 * answer is the file as it was now. The verifier keeps a key for an hour, so a file read again would
 * seem to take a key away and not do it: a change takes a restart. Rejects a file that cannot be used.
 */
export async function keysFile(path: string): Promise<(url: string) => Promise<Response>> {
  const text = await readKeys(path);
  return async () => new Response(text);
}
