// Who is signed in, and until when. The check itself is the staging Worker's Access verifier, used
// as it is. Anything missing or wrong means signed out, settings included.

import { createAccessVerifier } from "../../../deploy/staging/src/access.ts";
import type { Env } from "../../../deploy/staging/src/env.ts";

export interface AccessOptions {
  /** `<team>.cloudflareaccess.com`, and the Access application's audience tag. */
  teamDomain?: string | undefined;
  audience?: string | undefined;
  /** Where the signing keys are fetched from; the real ones by default. */
  fetch?: (url: string, init?: { signal?: AbortSignal }) => Promise<Response>;
}

export interface SignedIn {
  email: string;
  /** When the sign-in's time is over, in milliseconds. */
  until: number;
}

/** The end of a token that has verified. The verifier checks it but does not hand it back. */
function endOf(jwt: string): number | undefined {
  const payload = (jwt.split(".")[1] ?? "").replaceAll("-", "+").replaceAll("_", "/");
  const { exp } = JSON.parse(atob(payload)) as { exp?: unknown };
  return typeof exp === "number" ? exp * 1000 : undefined;
}

export function createSignIn(access: AccessOptions, now: () => number) {
  const verify = createAccessVerifier({ now, ...(access.fetch && { fetch: access.fetch }) });
  // The verifier reads these two of the Worker's bindings and no other.
  const env = { ACCESS_TEAM_DOMAIN: access.teamDomain, ACCESS_AUD: access.audience } as Env;

  /** Read from the header Access sets on every request it lets through, and nowhere else. */
  return async (request: Request): Promise<SignedIn | undefined> => {
    const jwt = request.headers.get("cf-access-jwt-assertion");
    if (jwt === null || jwt === "") return undefined;
    try {
      const identity = await verify(jwt, env);
      const until = identity === null ? undefined : endOf(jwt);
      return identity === null || until === undefined ? undefined : { ...identity, until };
    } catch {
      return undefined;
    }
  };
}
