// The front of the hosted relay. It does what needs no memory: the address, a rig's request before
// that wakes the relay, the sign-in in front of everything else, and the page's files. It trusts
// nothing that the edge before it did.

import { WATCH_MAX_BYTES } from "@taskville/protocol";
import { digestOf, holderOf, keyIn } from "../keys.ts";
import { SECURITY_HEADERS } from "../relay.ts";
import { type AccessOptions, addresses, createSignIn, isListed } from "../signin.ts";
import { type Env, isOwnAddress, REACHED, refusal } from "./env.ts";
import { parseRigs, publicKeys } from "./object.ts";

interface Route {
  /** `/*` at the end is every file under the folder. */
  path: string;
  methods: readonly string[];
  needs: "a rig key" | "the sign-in";
}

/** Every route there is. Without the sign-in every other request gets one and the same refusal. */
export const ROUTES: readonly Route[] = [
  { path: "/v1/state", methods: ["PUT", "DELETE"], needs: "a rig key" },
  { path: "/v1/view", methods: ["GET"], needs: "the sign-in" },
  { path: "/", methods: ["GET", "HEAD"], needs: "the sign-in" },
  { path: "/assets/*", methods: ["GET", "HEAD"], needs: "the sign-in" },
];

const routeOf = (method: string, path: string): Route | undefined =>
  ROUTES.find(
    (route) =>
      route.methods.includes(method) &&
      (route.path.endsWith("/*")
        ? path.length >= route.path.length && path.startsWith(route.path.slice(0, -1))
        : path === route.path),
  );

/** The page loads its own files and nothing else, and nobody frames it. */
const PAGE_CSP = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data: blob:",
  "font-src 'self'",
  "media-src 'self' blob:",
  "worker-src 'self' blob:",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join("; ");

/** How long somebody over the rate is asked to wait: the limit's period. */
const RETRY_SECONDS = "10";

// What goes on to the Durable Object, and nothing more: not a machine's pass, not a cookie.
const GOODBYE_HEADERS = ["authorization", "host", "origin"];
const STATE_HEADERS = [...GOODBYE_HEADERS, "content-length", "content-type"];
const VIEW_HEADERS = ["cf-access-jwt-assertion", "host", "origin"];

const only = (headers: Headers, names: readonly string[]): [string, string][] =>
  names.flatMap((name) => {
    const value = headers.get(name);
    return value === null ? [] : [[name, value] as [string, string]];
  });

const RELEASE = /^[0-9a-f]{16}$/;

/** The mark of a test version, written where the page reads it. Its files stay the same bytes. */
function marked(html: string, env: Env): string {
  const id = env.RELEASE_ID ?? "";
  const release = RELEASE.test(id) ? ` data-release="${id}"` : "";
  return html.replace("<html", `<html data-stage="test"${release}`);
}

async function toRelay(env: Env, request: Request): Promise<Response> {
  try {
    return await env.RELAY.get(env.RELAY.idFromName("relay") as never).fetch(request);
  } catch {
    // Restarting, or a new version on its way. Its words are not passed on.
    return refusal(503, "unavailable");
  }
}

/**
 * A rig's request. Its key is looked up here too, so that a rig is counted on its own, whatever else
 * comes from its address, and only a rig wakes the relay. That checks the key again for itself.
 * `reached` is when the request arrived here: the object goes by it, not by who got through first.
 */
async function fromRig(request: Request, env: Env, reached: number): Promise<Response> {
  const state = request.method === "PUT";
  const rigs = parseRigs(env.RIGS);
  const key = keyIn(request.headers.get("authorization"));
  const rig = rigs && key ? holderOf(rigs, await digestOf(key))?.rig : undefined;
  let within: boolean | undefined;
  try {
    // A rig's goodbye is counted apart: states that used up the rate must not turn it away.
    const counted =
      rig === undefined
        ? (request.headers.get("cf-connecting-ip") ?? "unknown")
        : state
          ? rig
          : `${rig}:goodbye`;
    within = (await env.STATE_RATE?.limit({ key: counted }))?.success;
  } catch {
    // As with no limit at all.
  }
  if (within === undefined) return refusal(503, "unavailable");
  if (!within) return refusal(429, "too_fast", { "retry-after": RETRY_SECONDS });
  if (rigs === undefined) return refusal(503, "unavailable");
  if (rig === undefined) return refusal(401, "bad_key");

  const declared = request.headers.get("content-length");
  if (Number(declared ?? 0) > WATCH_MAX_BYTES) return refusal(413, "too_large");
  // No body is read here: a state read first would reach the relay after a goodbye sent later, and
  // undo it. So one that does not say its length is refused, as it could only be bounded by reading
  // it; the publisher always says it. A goodbye says nothing, and its body stays here.
  if (state && declared === null && request.body !== null) return refusal(411, "length_required");
  return toRelay(
    env,
    new Request(request.url, {
      method: request.method,
      headers: [
        ...only(request.headers, state ? STATE_HEADERS : GOODBYE_HEADERS),
        [REACHED, String(reached)],
      ],
      body: state ? request.body : null,
      duplex: "half",
    }),
  );
}

/** A file of the page. The binding is asked with nothing of the browser's but the method. */
async function fromPage(request: Request, env: Env, url: URL): Promise<Response> {
  const path = url.pathname === "/" ? "/index.html" : url.pathname;
  const asked = new Request(new URL(path, url), { method: request.method });
  const file = await env.ASSETS.fetch(asked);
  if (file.status !== 200) return refusal(404, "not_found");
  const mark = path === "/index.html" && request.method === "GET" && env.RELAY_STAGE !== "live";
  return new Response(mark ? marked(await file.text(), env) : file.body, {
    headers: {
      "content-type": file.headers.get("content-type") ?? "application/octet-stream",
      "content-security-policy": PAGE_CSP,
    },
  });
}

export function createFront({
  accessKeys = publicKeys,
}: {
  accessKeys?: AccessOptions["fetch"];
} = {}) {
  const signIns = new WeakMap<Env, ReturnType<typeof createSignIn>>();
  /** One for each set of bindings, so that the keys are kept between requests. */
  function signInOf(env: Env) {
    let signIn = signIns.get(env);
    if (signIn === undefined) {
      const { ACCESS_TEAM_DOMAIN: teamDomain, ACCESS_AUD: audience } = env;
      signIn = createSignIn({ teamDomain, audience, fetch: accessKeys }, () => Date.now());
      signIns.set(env, signIn);
    }
    return signIn;
  }

  async function answer(request: Request, env: Env, reached: number): Promise<Response> {
    if (!isOwnAddress(request, env)) return refusal(403, "forbidden_host");
    const url = new URL(request.url);
    const route = routeOf(request.method, url.pathname);
    if (route?.needs === "a rig key") return fromRig(request, env, reached);
    // Before anything says whether there is such a path.
    const who = await signInOf(env)(request);
    if (who === undefined || !isListed(who.email, addresses(env.ACCESS_ALLOWED_EMAILS))) {
      return refusal(403, "refused");
    }
    if (route === undefined) return refusal(404, "not_found");
    if (route.path !== "/v1/view") return fromPage(request, env, url);
    // A page elsewhere can make the owner's browser ask, with their sign-in. It could read nothing,
    // but its streams would take every viewer's place. A browser says where the asking page is.
    const site = request.headers.get("sec-fetch-site");
    if (site !== null && site !== "same-origin") return refusal(403, "refused");
    const headers = only(request.headers, VIEW_HEADERS);
    return toRelay(env, new Request(request.url, { headers }));
  }

  return {
    async fetch(request: Request, env: Env): Promise<Response> {
      // Before anything is awaited. The runtime's clock stands at the request's arrival until then.
      const reached = Date.now();
      let response: Response;
      try {
        response = await answer(request, env, reached);
      } catch {
        response = refusal(500, "internal");
      }
      const headers = new Headers(response.headers);
      for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
        // The page's files come with their own policy.
        if (name !== "content-security-policy" || !headers.has(name)) headers.set(name, value);
      }
      headers.set("strict-transport-security", "max-age=31536000");
      const body = request.method === "HEAD" ? null : response.body;
      return new Response(body, { status: response.status, headers });
    },
  };
}
