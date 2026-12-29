// Rig keys: 32 random bytes, told once and kept here only as a SHA-256. Web APIs only.

const PREFIX = "tvw_";

/** The whole of a key: the prefix and 32 bytes as unpadded base64url. */
export const RIG_KEY = /^tvw_[A-Za-z0-9_-]{43}$/;

const BEARER = /^Bearer\s+(\S+)$/i;

/** The rig key an `Authorization` header carries, or undefined where it cannot be one. */
export function keyIn(authorization: string | null): string | undefined {
  const key = BEARER.exec(authorization ?? "")?.[1];
  return key !== undefined && RIG_KEY.test(key) ? key : undefined;
}

export function newRigKey(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  const base64 = btoa(String.fromCharCode(...bytes));
  return PREFIX + base64.replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

export async function digestOf(key: string): Promise<string> {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(key));
  return [...new Uint8Array(hash)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** Whose digest it is. Every one is compared, so the time does not say which one matched. */
export function holderOf<T extends { sha256: string }>(
  list: readonly T[],
  digest: string,
): T | undefined {
  let found: T | undefined;
  for (const one of list) {
    if (sameDigest(one.sha256, digest)) found = one;
  }
  return found;
}

/** Takes the same time wherever two digests differ, so a wrong one teaches nothing. */
export function sameDigest(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let difference = 0;
  for (let i = 0; i < a.length; i++) difference |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return difference === 0;
}
