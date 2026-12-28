import type { CityStore } from "../data/city.ts";
import type { CitySource } from "../data/citySource.ts";
import { readSseFrames } from "../data/sse.ts";
import { createFeed, type RigLine } from "./feed.ts";
import { EVENT_MAX_BYTES, watched } from "./stream.ts";
import { readView } from "./view.ts";

// M12.06: the relay's view stream as the city's source. It reads one address of the page's own
// origin and asks nothing else of anybody. `fetch` and not `EventSource`, because the page tells a
// sign-in that is gone and too many viewers apart from no connection.

const VIEW = "/v1/view";
/** A stream that moves nothing for this long is gone: the relay says something every 15 s. */
export const SILENCE_MS = 25_000;
/** How long a new stream may take before the page says it has none. */
const GRACE_MS = 5_000;
const RETRY_MS = [1_000, 2_000, 4_000, 8_000, 16_000, 30_000];
const RETRY_MAX_MS = 30_000;
/** A stream that showed something is followed at once, but not two within this of each other. */
const AT_ONCE_MS = 2_000;

export type Lost = "offline" | "signed_out" | "busy";

export type Link =
  | { readonly state: "connecting" }
  | { readonly state: "live" }
  /** `since` is when the relay was last heard, or else when the page began to ask. */
  | { readonly state: "lost"; readonly why: Lost; readonly since: number };

export interface WatchStatus {
  readonly link: Link;
  readonly rigs: readonly RigLine[];
}

export interface ViewSource extends CitySource {
  /** How the page stands and which rigs there are, for the header, the foot and the panel. */
  readonly status: {
    subscribe(listener: () => void): () => void;
    getSnapshot(): WatchStatus;
  };
}

export interface ViewSourceOptions {
  readonly fetch?: typeof fetch;
  readonly now?: () => number;
  /** Calls `run` when the tab is shown again or the network is back; returns the way to stop. */
  readonly onWake?: (run: () => void) => () => void;
}

function shownOrOnline(run: () => void): () => void {
  const shown = () => {
    if (document.visibilityState === "visible") run();
  };
  document.addEventListener("visibilitychange", shown);
  window.addEventListener("online", run);
  return () => {
    document.removeEventListener("visibilitychange", shown);
    window.removeEventListener("online", run);
  };
}

export function viewSource({
  fetch = (input, init) => globalThis.fetch(input, init),
  now = Date.now,
  onWake = shownOrOnline,
}: ViewSourceOptions = {}): ViewSource {
  let status: WatchStatus = { link: { state: "connecting" }, rigs: [] };
  const listeners = new Set<() => void>();
  function say(next: WatchStatus): void {
    if (JSON.stringify(next) === JSON.stringify(status)) return;
    status = next;
    for (const listener of [...listeners]) listener();
  }

  function follow(store: CityStore) {
    const feed = createFeed(now);
    const began = now();
    let heardAt: number | undefined;
    let attempt: AbortController | undefined;
    let failures = 0;
    let atOnce = Number.NEGATIVE_INFINITY;
    let stopped = false;
    /** Until when the relay asked not to be asked again. */
    let held = 0;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let grace: ReturnType<typeof setTimeout> | undefined;
    let silence: ReturnType<typeof setTimeout> | undefined;

    const toStore = () => {
      const { link } = status;
      if (link.state === "live") {
        store.getState().setStream({ mode: "city", connection: "live", error: null });
        return;
      }
      const lost = link.state === "lost";
      const since = lost ? link.since : undefined;
      for (const projectId of store.getState().projects.keys()) {
        if (lost) store.getState().setProjectConnection(projectId, "stale", undefined, since);
      }
      const connection = lost ? "stale" : "connecting";
      store.getState().setStream({ mode: "city", connection, contactAt: since });
    };

    function lose(why: Lost): void {
      clearTimeout(grace);
      grace = undefined;
      const { link } = status;
      const since = link.state === "lost" ? link.since : (heardAt ?? began);
      if (why === "signed_out") feed.clear(store);
      const rigs = why === "signed_out" ? [] : status.rigs;
      say({ link: { state: "lost", why, since }, rigs });
      toStore();
    }

    /** Says after a while that there is no connection, unless a view comes first. */
    function expect(): void {
      if (grace !== undefined || status.link.state === "lost") return;
      grace = setTimeout(() => lose("offline"), GRACE_MS);
    }

    /** Drops the stream where nothing comes of it for too long. */
    function listen(controller: AbortController): void {
      clearTimeout(silence);
      silence = setTimeout(() => {
        lose("offline");
        controller.abort();
      }, SILENCE_MS);
    }

    function schedule(ms: number): void {
      clearTimeout(retry);
      retry = setTimeout(open, ms);
    }

    async function open(): Promise<void> {
      clearTimeout(retry);
      const controller = new AbortController();
      attempt = controller;
      let shown = false;
      let why: Lost = "offline";
      let asked = 0;
      listen(controller);
      try {
        const response = await fetch(VIEW, {
          headers: { accept: "text/event-stream" },
          mode: "same-origin",
          credentials: "same-origin",
          // A sign-in that is gone redirects to where one signs in: that is not followed.
          redirect: "manual",
          cache: "no-store",
          signal: controller.signal,
        });
        const { status: code, type, body } = response;
        if (type === "opaqueredirect" || code === 401 || code === 403) why = "signed_out";
        else if (code === 429) {
          why = "busy";
          asked = Number(response.headers.get("retry-after")) * 1000 || 0;
        } else if (
          response.ok &&
          body !== null &&
          response.headers.get("content-type")?.startsWith("text/event-stream")
        ) {
          const bytes = watched(body, EVENT_MAX_BYTES, () => {
            if (controller !== attempt) return;
            heardAt = now();
            listen(controller);
          });
          for await (const frame of readSseFrames(bytes, controller.signal)) {
            if (controller !== attempt) break;
            if (frame.event !== "view" || frame.data === undefined) continue;
            const rigs = readView(frame.data);
            if (rigs === undefined) break;
            shown = true;
            failures = 0;
            clearTimeout(grace);
            grace = undefined;
            const lines = feed.show(store, rigs);
            say({ link: { state: "live" }, rigs: lines });
            toStore();
          }
        }
      } catch {
        // No connection, or a stream that broke: `why` stands.
      }
      // Another has taken its place, or nothing follows any more.
      if (stopped || controller !== attempt) return;
      clearTimeout(silence);
      controller.abort();
      attempt = undefined;
      if (why === "signed_out") return lose(why);
      if (why === "offline" && shown && now() - atOnce >= AT_ONCE_MS) {
        atOnce = now();
        expect();
        void open();
        return;
      }
      if (why === "busy") {
        held = now() + Math.min(RETRY_MAX_MS, asked);
        lose(why);
      } else if (status.link.state === "lost") lose(why);
      else expect();
      const wait = RETRY_MS[Math.min(failures, RETRY_MS.length - 1)] as number;
      failures += 1;
      schedule(Math.min(RETRY_MAX_MS, Math.max(wait, asked)));
    }

    const offWake = onWake(() => {
      // The relay's wait holds: the retry it asked for is under way.
      if (now() < held) return;
      const quiet = now() - (heardAt ?? began) >= SILENCE_MS;
      // A stream that still talks is left alone.
      if (attempt !== undefined && status.link.state === "live" && !quiet) return;
      if (status.link.state === "live") lose("offline");
      failures = 0;
      const old = attempt;
      void open();
      old?.abort();
    });

    toStore();
    expect();
    void open();

    return () => {
      stopped = true;
      offWake();
      clearTimeout(retry);
      clearTimeout(grace);
      clearTimeout(silence);
      attempt?.abort();
    };
  }

  return {
    status: {
      subscribe(listener) {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
      getSnapshot: () => status,
    },
    start(store) {
      // A page that starts again has heard nothing yet.
      say({ link: { state: "connecting" }, rigs: [] });
      const stop = follow(store);
      return { stop, setAudience: () => {} };
    },
  };
}
