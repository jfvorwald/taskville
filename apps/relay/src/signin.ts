// Who is signed in, and until when. The check itself is the staging Worker's Access verifier, used
// as it is. Anything missing or wrong means signed out, settings included.

import { createAccessVerifier } from "@taskville/staging-worker/access";

export interface AccessOptions {
  /** `<team>.cloudflareaccess.com`, and the Access application's audience tag. */
  teamDomain?: string | undefined;
  audience?: string | undefined;
  /** Where the signing keys come from. It has to be given: the verifier's own default goes out to
   * Cloudflare, which this relay must not do before G10. */
  fetch: (url: string, init?: { signal?: AbortSignal }) => Promise<Response>;
}

export interface SignedIn {
  email: string;
  /** When the sign-in's time is over, in milliseconds. */
  until: number;
}

export function createSignIn(access: AccessOptions, now: () => number) {
  const verify = createAccessVerifier({ now, fetch: access.fetch });
  // The verifier reads these two of the Worker's bindings and no other.
  const env = {
    ACCESS_TEAM_DOMAIN: access.teamDomain,
    ACCESS_AUD: access.audience,
  } as Parameters<typeof verify>[1];

  /** Read from the header Access sets on every request it lets through, and nowhere else. */
  return async (request: Request): Promise<SignedIn | undefined> => {
    const jwt = request.headers.get("cf-access-jwt-assertion");
    if (jwt === null || jwt === "") return undefined;
    try {
      const identity = await verify(jwt, env);
      return identity === null ? undefined : { email: identity.email, until: identity.exp * 1000 };
    } catch {
      return undefined;
    }
  };
}
