// The engine's proof that it is the one its record names (contracts/http-api.md, `/health`). The
// key is made at each start, is in `engine.json` and serves nothing else: it grants no access, and
// is never logged or printed.
import { createHmac } from "node:crypto";

/** 32 random bytes in base64url: the key in the record, and a caller's challenge. */
export const PROOF_BYTES = /^[A-Za-z0-9_-]{43}$/;

/** What only a holder of `key` can answer to `challenge` for the engine at `origin`. */
export const engineProof = (key: string, origin: string, challenge: string): string =>
  createHmac("sha256", Buffer.from(key, "base64url"))
    .update(`taskville-engine\n${origin}\n${challenge}`)
    .digest("base64url");
