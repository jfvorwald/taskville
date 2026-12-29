import { SESSION_HEADER } from "../pairing/pair.ts";
import type { Surface } from "./capabilities.ts";
import type { CityStore } from "./city.ts";
import { startCitySync } from "./citySync.ts";
import type { CityAudience } from "./cityTypes.ts";
import type { ProjectSummary } from "./project.ts";

// M12.02: where the city's projects come from. The engine is one source; a page that is fed
// otherwise brings its own.

/**
 * A source writes what it knows into the city's store and nowhere else: the projects it has
 * (`addProject`, `removeProject`), each one's state and recent events (`loadProject`,
 * `applyEvent`), how current each is (`setProjectConnection`) and how it stands itself
 * (`setStream`). Whatever it needs to get there, such as a pairing, is its own.
 */
export interface CitySource {
  /**
   * Keeps `store` in step until stopped. `audience` is what the window says of itself first.
   * Say the stream is live only after the first projects are in the store: the page then lets go
   * of a saved filter whose project is not among them.
   */
  start(store: CityStore, audience: CityAudience): CityFeed;
}

/** What the page asks of a source that is running. */
export interface CityFeed {
  /** Ends it. Nothing is written to the store after. */
  stop(): void;
  /** What the window says of itself has changed. */
  setAudience(audience: CityAudience): void;
  /**
   * Every project with when it last did something, undefined where it cannot be told. Absent
   * where the source has no list beyond what the store holds.
   */
  listed?(signal: AbortSignal): Promise<readonly ProjectSummary[] | undefined>;
}

/**
 * The time of a request whose source was not told since when it waits. Every request must have
 * one; this one is after all others, and whoever shows a wait says none for it.
 */
export const UNTIMED = "9999-12-31T23:59:59Z";

/**
 * Marks a record whose source was told less than the reducer's shape asks for: of a request not
 * what kind it is, of a running call only that somebody works.
 */
export interface Untold {
  readonly untold?: true;
  /** Of a request: its time was sent, whatever it reads; it is not the stand-in for none. */
  readonly timed?: true;
}

/** On an agent a source was fed by several computers: the one it runs on, which its card says. */
export interface Fed {
  readonly rig?: string;
}

/** The local engine, under the page's pairing: one city stream and the reads it asks for. */
export function engineSource({
  secret,
  surface,
}: {
  secret: string;
  surface: Surface;
}): CitySource {
  return {
    start(store, audience) {
      const sync = startCitySync({ store, secret, surface, audience });
      return {
        stop: () => void sync.stop(),
        setAudience: (next) => sync.setAudience(next),
        // One read, of 5 s at most.
        async listed(signal) {
          try {
            const response = await globalThis.fetch("/v1/projects", {
              headers: { [SESSION_HEADER]: secret },
              signal: AbortSignal.any([signal, AbortSignal.timeout(5_000)]),
            });
            if (!response.ok) return undefined;
            return ((await response.json()) as { projects: ProjectSummary[] }).projects;
          } catch {
            return undefined;
          }
        },
      };
    },
  };
}
