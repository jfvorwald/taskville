// What the hosted relay is given, declared by shape so that no package of Workers types is needed,
// and the two things its front and its Durable Object both do.

export interface Env {
  /** The watch page's files. */
  ASSETS: { fetch(request: Request): Promise<Response> };
  /** The one Durable Object. */
  RELAY: {
    idFromName(name: string): unknown;
    get(id: never): { fetch(request: Request): Promise<Response> };
  };
  /** Requests to `/v1/state` of one rig, or of one address without a rig's key. Without it none is
   * taken. */
  STATE_RATE?: { limit(of: { key: string }): Promise<{ success: boolean }> } | undefined;
  /** The one host name it answers to. */
  RELAY_HOST?: string | undefined;
  /** `live` shows no test mark. */
  RELAY_STAGE?: string | undefined;
  RELEASE_ID?: string | undefined;
  ACCESS_TEAM_DOMAIN?: string | undefined;
  ACCESS_AUD?: string | undefined;
  /** Who may look, with commas. */
  ACCESS_ALLOWED_EMAILS?: string | undefined;
  /** The rigs as `relay export` prints them. */
  RIGS?: string | undefined;
}

/** How the front tells the object when a request reached it. It is nobody's word but the front's,
 * which passes on no header of this name from outside and writes its own. */
export const REACHED = "taskville-reached";

/** Its one host, over TLS. Without the name nothing is its own. */
export function isOwnAddress(request: Request, env: Env): boolean {
  const own = env.RELAY_HOST?.toLowerCase();
  const url = new URL(request.url);
  const host = request.headers.get("host")?.toLowerCase() ?? own;
  return !!own && url.protocol === "https:" && url.host === own && host === own;
}

/** A code and nothing else. */
export const refusal = (
  status: number,
  code: string,
  headers: Record<string, string> = {},
): Response => Response.json({ error: code }, { status, headers });
