// The watch relay: it takes each rig's state and shows them together to whoever is allowed to
// look. It only shows. No route answers a request, reads code or opens anything.
//
// Only what Node and a Worker both have is used here. The listener, the store of the rigs and the
// clock come from outside.

import {
  WATCH_MAX_BYTES,
  type WatchState,
  watchStateSchema,
  watchViewSchema,
} from "@taskville/protocol";
import { Hono } from "hono";
import { digestOf, holderOf, keyIn } from "./keys.ts";
import { LIMITS } from "./limits.ts";
import type { Rig, Rigs } from "./rigs.ts";
import { type AccessOptions, createSignIn, isListed, type SignedIn } from "./signin.ts";

export interface Clock {
  now(): number;
  /** Runs `run` every `ms` until the function it returns is called. */
  every(ms: number, run: () => void): () => void;
}

/** All that is ever logged, each with a count. The first ones are also what is answered. */
export type RelayCode =
  | "bad_key"
  | "bad_state"
  | "too_large"
  | "too_fast"
  | "signed_out"
  | "not_allowed"
  | "too_many"
  | "forbidden_host"
  | "forbidden_origin"
  | "not_found"
  | "method_not_allowed"
  | "unavailable"
  | "internal"
  | "rigs_unreadable"
  | "rigs_unwritable"
  | "bad_view";

export interface RelayOptions {
  rigs: Rigs;
  clock: Clock;
  /** The `Host` values and Origins it answers to, checked as the engine checks its own. */
  hosts: ReadonlySet<string>;
  origins: ReadonlySet<string>;
  access: AccessOptions;
  /** The addresses that may see the view. None means nobody. */
  allowed: () => readonly string[];
  log?: (code: RelayCode, count: number) => void;
  /** A goodbye is written at once, unless a host's every write counts against a daily limit: then
   * it waits as any other does, and the tick writes it. */
  spaceGoodbyes?: boolean;
  /** When a request reached what stands in front of this host, in milliseconds. Requests of a rig
   * then count in that order, so that one held up on the way does not undo a later one. Without it
   * the order of arrival here counts. */
  reachedFront?: (request: Request) => number | undefined;
}

/** What is held of one rig in memory. The state goes with the process. */
/** Requests that may still be sent, and when that was last counted. */
interface Allowance {
  tokens: number;
  refilled: number;
}

interface Live {
  state?: WatchState | undefined;
  /** When it was last heard, what of that is written down, and when writing was last tried. */
  at?: number;
  saved?: number;
  tried?: number;
  /** Its requests in flight. */
  busy: number;
  /** Which request set the above: when it reached the front, a goodbye counted as later than a
   * state of its millisecond, and then by arrival here. */
  reached: number;
  order: number;
  /** What it may still send. Goodbyes have their own, so that states never cost it the last word. */
  states: Allowance;
  goodbyes: Allowance;
}

interface Viewer extends SignedIn {
  /** The view this stream last got. */
  sent?: string;
  commentAt: number;
  ended: boolean;
  /** Set while the stream waits for something to send. */
  wake?: (() => void) | undefined;
  end(): void;
}

// Nothing may frame, sniff or keep an answer, and no answer loads anything. The watch page's files
// have a policy of their own, in the Worker that serves them (`worker/front.ts`).
export const SECURITY_HEADERS = {
  "cache-control": "no-store",
  "content-security-policy":
    "default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  "cross-origin-resource-policy": "same-origin",
  "referrer-policy": "no-referrer",
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
};

/** UTC, to the second, as the view has it. */
const second = (at: number): string => `${new Date(at).toISOString().slice(0, 19)}Z`;

/**
 * The body, or undefined when it is over the bound. A declared length over it is refused without
 * reading; otherwise it is counted as it comes and dropped as soon as it is too long.
 */
async function readBody(request: Request): Promise<Uint8Array | undefined> {
  if (Number(request.headers.get("content-length") ?? 0) > WATCH_MAX_BYTES) return undefined;
  const bytes = new Uint8Array(WATCH_MAX_BYTES);
  let length = 0;
  const reader = request.body?.getReader();
  if (reader === undefined) return bytes.subarray(0, 0);
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return bytes.subarray(0, length);
    if (length + value.byteLength > WATCH_MAX_BYTES) {
      await reader.cancel().catch(() => {});
      return undefined;
    }
    bytes.set(value, length);
    length += value.byteLength;
  }
}

export function createRelay(options: RelayOptions) {
  const { rigs, clock } = options;
  const signIn = createSignIn(options.access, () => clock.now());
  const live = new Map<string, Live>();
  const viewers = new Set<Viewer>();
  let arrivals = 0;

  // Refusals are counted and logged once a minute, so that a flood cannot flood the log.
  const counts = new Map<RelayCode, number>();
  let logged = clock.now();
  const note = (code: RelayCode): void => void counts.set(code, (counts.get(code) ?? 0) + 1);
  function flushLog(): void {
    for (const [code, count] of counts) options.log?.(code, count);
    counts.clear();
    logged = clock.now();
  }

  /** An error says a code and nothing else: a schema's own words quote what was sent. */
  function refuse(status: number, code: RelayCode, headers?: Record<string, string>): Response {
    note(code);
    return Response.json({ error: code }, { status, ...(headers && { headers }) });
  }

  // --- The rigs ---

  /** The rig whose key the request carries, read from the store at this moment. */
  async function rigOf(request: Request): Promise<Rig | undefined> {
    const key = keyIn(request.headers.get("authorization"));
    if (key === undefined) return undefined;
    const digest = await digestOf(key);
    return holderOf(await rigs.list(), digest);
  }

  function liveOf(rig: string): Live {
    let found = live.get(rig);
    if (found === undefined) {
      const full = (): Allowance => ({ tokens: LIMITS.burst, refilled: clock.now() });
      found = { reached: 0, order: 0, states: full(), goodbyes: full(), busy: 0 };
      live.set(rig, found);
    }
    return found;
  }

  /** Takes one request from an allowance, or says how many seconds it has to wait. */
  function spend(from: Allowance): number | undefined {
    const now = clock.now();
    const gained = (Math.max(0, now - from.refilled) / 1000) * LIMITS.perSecond;
    from.tokens = Math.min(LIMITS.burst, from.tokens + gained);
    from.refilled = now;
    if (from.tokens < 1) return Math.max(1, Math.ceil((1 - from.tokens) / LIMITS.perSecond));
    from.tokens -= 1;
    return undefined;
  }

  /** Writes down when the rig was last heard. After a failure it waits as long as after a write. */
  async function save(id: string, rig: Live, atOnce: boolean): Promise<void> {
    const { at, saved, tried } = rig;
    if (at === undefined || at === saved) return;
    const now = clock.now();
    if (!atOnce && tried !== undefined && now - tried < LIMITS.savedMs) return;
    rig.tried = now;
    try {
      await rigs.heard(id, second(at));
      rig.saved = at;
    } catch {
      note("rigs_unwritable");
    }
  }

  /** The connection goes too, so that a body nobody will read does not hold it. */
  const tooFast = (seconds: number): Response =>
    refuse(429, "too_fast", { "retry-after": String(seconds), connection: "close" });

  /** A state, or with none a goodbye. */
  async function hear(request: Request, goodbye: boolean): Promise<Response> {
    // Counted before anything is awaited: a goodbye beats a state whose body is still arriving.
    const order = ++arrivals;
    let rig: Rig | undefined;
    try {
      rig = await rigOf(request);
    } catch {
      return refuse(503, "unavailable");
    }
    if (rig === undefined) return refuse(401, "bad_key");
    const held = liveOf(rig.rig);
    const wait = spend(goodbye ? held.goodbyes : held.states);
    if (wait !== undefined) return tooFast(wait);
    // Without this, one key could hold every connection with bodies it never ends.
    if (held.busy >= LIMITS.atOnce) return tooFast(1);
    held.busy++;
    try {
      return await take(request, rig.rig, held, order, goodbye);
    } finally {
      held.busy--;
    }
  }

  async function take(
    request: Request,
    id: string,
    held: Live,
    order: number,
    goodbye: boolean,
  ): Promise<Response> {
    let state: WatchState | undefined;
    try {
      const body = await readBody(request);
      if (body === undefined) return refuse(413, "too_large");
      // A goodbye says nothing: its body is bounded like any other and then dropped.
      if (!goodbye) {
        const text = new TextDecoder("utf-8", { fatal: true }).decode(body);
        state = watchStateSchema.parse(JSON.parse(text));
      }
    } catch {
      return refuse(400, "bad_state");
    }
    // It may have been cancelled while the body was arriving.
    try {
      if ((await rigOf(request)) === undefined) return refuse(401, "bad_key");
    } catch {
      return refuse(503, "unavailable");
    }

    const front = options.reachedFront?.(request);
    const reached = front === undefined ? 0 : front + (goodbye ? 0.5 : 0);
    if (reached > held.reached || (reached === held.reached && order > held.order)) {
      held.reached = reached;
      held.order = order;
      // The goodbye of a rig that is off says nothing new, and would be a write each time.
      if (!goodbye || held.state !== undefined) {
        held.state = state;
        held.at = clock.now();
        changed();
        await save(id, held, goodbye && !options.spaceGoodbyes);
      }
    }
    return new Response(null, { status: 204 });
  }

  // --- The view ---

  let revision = 0;

  /** The view as it is now, from the parsed states alone, and checked before it goes out. */
  async function buildView(): Promise<string | undefined> {
    let list: readonly Rig[] = [];
    try {
      list = (await rigs.list()).slice(0, LIMITS.rigs);
    } catch {
      // Who has been cancelled cannot be known, so nobody is shown.
      note("rigs_unreadable");
    }
    const now = clock.now();
    const view = watchViewSchema.safeParse({
      rigs: list.map((rig) => {
        const held = live.get(rig.rig);
        if (held?.state !== undefined && now - (held.at ?? 0) < LIMITS.silentMs) {
          return { name: rig.name, online: true, state: held.state };
        }
        const heard = held?.at === undefined ? undefined : second(held.at);
        const lastHeard = [rig.lastHeard, heard]
          .filter((at) => at !== undefined)
          .sort()
          .at(-1);
        return { name: rig.name, online: false, ...(lastHeard !== undefined && { lastHeard }) };
      }),
    });
    if (view.success) return JSON.stringify(view.data);
    note("bad_view");
    return undefined;
  }

  function changed(): void {
    revision++;
    for (const viewer of viewers) viewer.wake?.();
  }

  /** Whether the sign-in still counts and its address is still on the list. */
  function mayStill(viewer: SignedIn): boolean {
    try {
      return clock.now() < viewer.until && isListed(viewer.email, options.allowed());
    } catch {
      return false;
    }
  }

  /**
   * One stream. A view is made only when the viewer asks for more, so a slow one gets the newest,
   * nothing queues up for it and nobody else waits.
   */
  function stream(request: Request, who: SignedIn): Response {
    let out: ReadableStreamDefaultController<Uint8Array>;
    const viewer: Viewer = {
      ...who,
      until: Math.min(who.until, clock.now() + LIMITS.viewMs),
      commentAt: clock.now(),
      ended: false,
      end() {
        if (viewer.ended) return;
        viewer.ended = true;
        viewers.delete(viewer);
        viewer.wake?.();
        try {
          out.close();
        } catch {
          // The reader cancelled it: there is nothing left to close.
        }
      },
    };
    const encoder = new TextEncoder();

    async function next(): Promise<void> {
      while (!viewer.ended) {
        const seen = revision;
        const view = mayStill(viewer) ? await buildView() : undefined;
        if (viewer.ended) return;
        // Asked again: the time may have run out while the view was made.
        if (!mayStill(viewer)) return viewer.end();
        if (view !== undefined && view !== viewer.sent) {
          viewer.sent = view;
          out.enqueue(encoder.encode(`event: view\ndata: ${view}\n\n`));
          return;
        }
        if (clock.now() - viewer.commentAt >= LIMITS.commentMs) {
          viewer.commentAt = clock.now();
          out.enqueue(encoder.encode(": keep-alive\n\n"));
          return;
        }
        if (seen !== revision) continue;
        await new Promise<void>((resolve) => {
          viewer.wake = resolve;
        });
        viewer.wake = undefined;
      }
    }

    const body = new ReadableStream<Uint8Array>(
      {
        start(controller) {
          out = controller;
        },
        pull: () =>
          next().catch(() => {
            // Never an errored stream: a host would print the error.
            note("internal");
            viewer.end();
          }),
        cancel: () => viewer.end(),
      },
      // Nothing is read ahead: a view is made when it can be taken.
      { highWaterMark: 0 },
    );
    viewers.add(viewer);
    request.signal.addEventListener("abort", () => viewer.end(), { once: true });
    // Gone already, while the sign-in was checked: no event will come.
    if (request.signal.aborted) viewer.end();
    return new Response(body, { headers: { "content-type": "text/event-stream" } });
  }

  async function view(request: Request): Promise<Response> {
    const who = await signIn(request);
    if (who === undefined) return refuse(401, "signed_out");
    if (!mayStill(who)) return refuse(403, "not_allowed");
    if (viewers.size >= LIMITS.viewers) {
      return refuse(429, "too_many", { "retry-after": String(LIMITS.commentMs / 1000) });
    }
    return stream(request, who);
  }

  // --- Time ---

  /** Drops what is held of cancelled rigs, whether or not anybody watches. */
  async function forget(): Promise<void> {
    let list: readonly Rig[];
    try {
      list = await rigs.list();
    } catch {
      note("rigs_unreadable");
      return;
    }
    for (const id of live.keys()) {
      if (!list.some((rig) => rig.rig === id)) live.delete(id);
    }
  }

  const stop = clock.every(LIMITS.tickMs, () => {
    for (const viewer of viewers) {
      if (!mayStill(viewer)) viewer.end();
    }
    const now = clock.now();
    for (const [id, rig] of live) {
      if (rig.state === undefined) {
        // After a goodbye or silence no request comes to try a failed write again.
        void save(id, rig, false);
      } else if (now - (rig.at ?? 0) >= LIMITS.silentMs) {
        rig.state = undefined;
        void save(id, rig, true);
      }
    }
    if (now - logged >= LIMITS.logMs) flushLog();
    void forget();
    // Silence, and a cancel made by another process, change the view without a request.
    changed();
  });

  // --- The routes ---

  const app = new Hono();
  const only = (allow: string) => () => refuse(405, "method_not_allowed", { allow });
  app.on("PUT", "/v1/state", (c) => hear(c.req.raw, false));
  app.on("DELETE", "/v1/state", (c) => hear(c.req.raw, true));
  app.all("/v1/state", only("PUT, DELETE"));
  // Hono answers HEAD with the GET handler, which here would open a stream nobody reads.
  app.get("/v1/view", (c) => (c.req.method === "GET" ? view(c.req.raw) : only("GET")()));
  app.all("/v1/view", only("GET"));
  // The watch page's files (#688) go here, behind the same sign-in and list as the view.
  app.notFound(() => refuse(404, "not_found"));
  app.onError(() => refuse(500, "internal"));

  /** `Host` and `Origin` before anything else, and the same headers on every answer. */
  async function handle(request: Request): Promise<Response> {
    const host = request.headers.get("host")?.toLowerCase();
    const origin = request.headers.get("origin");
    let response: Response;
    if (host === undefined || !options.hosts.has(host)) {
      response = refuse(403, "forbidden_host");
    } else if (origin !== null && !options.origins.has(origin.toLowerCase())) {
      response = refuse(403, "forbidden_origin");
    } else {
      response = await app.fetch(request);
    }
    const headers = new Headers(response.headers);
    for (const [name, value] of Object.entries(SECURITY_HEADERS)) headers.set(name, value);
    return new Response(response.body, { status: response.status, headers });
  }

  return {
    fetch: handle,
    routes: app.routes.map(({ method, path }) => ({ method, path })),
    viewers: (): number => viewers.size,
    /** Whether anything waits on the tick: a view to keep open, a rig whose silence counts, or a
     * "last heard" still to be written. A host that wants to be put away when idle runs it only
     * then. */
    needsTick: (): boolean =>
      viewers.size > 0 ||
      [...live.values()].some((rig) => rig.state !== undefined || rig.at !== rig.saved),
    async close(): Promise<void> {
      stop();
      for (const viewer of viewers) viewer.end();
      for (const [id, rig] of live) await save(id, rig, true);
      flushLog();
    },
  };
}
export type Relay = ReturnType<typeof createRelay>;
