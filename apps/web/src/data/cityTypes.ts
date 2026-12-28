import type { ViewerContext } from "./capabilities.ts";
import type { CityStore } from "./city.ts";
import type {
  Agent,
  AgentActivity,
  Attention,
  PendingRequest,
  ProjectState,
  Session,
  StoredEnvelope,
  ToolCall,
} from "./domain.ts";
import type { Connection, SyncError } from "./store.ts";
import type { Sync, SyncOptions } from "./sync.ts";

// The shapes of the all-project view: what `city.ts` holds and `citySync.ts` is asked to do.

/** What this window says about itself on the city stream (contracts/http-api.md "Viewers"). */
export interface CityAudience {
  /** The project the window has selected, where it can hold a Codex request. */
  readonly selected?: string;
  /** True while the window cannot answer, as when it replays history. */
  readonly observer: boolean;
}

export interface CitySyncOptions {
  readonly store: CityStore;
  /** The paired session secret, sent as `X-Taskville-Session` on every request. */
  readonly secret: string;
  /** A watch is always an observer, reads no timelines and keeps no events. */
  readonly surface: ViewerContext["surface"];
  readonly audience?: CityAudience;
  /** Default `globalThis.fetch`. */
  readonly fetch?: typeof fetch;
  /** Waits `ms`, or rejects/returns early on abort. Default is an abortable timer. */
  readonly sleep?: SyncOptions["sleep"];
}

export interface CitySync extends Sync {
  setAudience(audience: CityAudience): void;
}

/** A project's latest events. An empty `complete` tail is a known quiet project. */
export interface RecentEvents {
  /**
   * `complete` reaches sequence 1 and `clipped` has older events. Both others hold none: `loading`
   * is being read for the first time, `unavailable` could not be read, or is not for this surface.
   */
  readonly status: "loading" | "unavailable" | "complete" | "clipped";
  readonly events: readonly StoredEnvelope[];
}

export interface ProjectView {
  readonly projectId: string;
  readonly name: string;
  readonly builtin: boolean;
  readonly connection: "loading" | "live" | "stale" | "failed";
  readonly error: SyncError | null;
  /** Until when it was last known to be up to date, by the page's clock. Kept only while it is not
   * live: while it is, that is now. Its requests' waits stop here (M11.45). */
  readonly knownAt?: number;
  /** Ingest sequence of the last applied event or snapshot; 0 before any. */
  readonly cursor: number;
  /** Engine time of the last applied event or snapshot; null before. */
  readonly observedAt: string | null;
  /** Null until the first snapshot: nothing about the project is known then, not even zero. */
  readonly state: ProjectState | null;
  readonly attention: readonly Attention[];
  readonly recent: RecentEvents;
  // The three below are for telling what the page missed from what was there to be read.
  /** Set while events known to exist are still to be read into `state`: the number of the latest
   * city stream that found the project behind, or 0 where no new stream did. */
  readonly catchingUp?: number;
  /** How often the state was found to be read from another log than before. */
  readonly log?: number;
  /** The last whole list of projects did not have it, so its whole log is new. */
  readonly born?: true;
}

export interface CitySnapshot {
  /** `single` is an engine without the city view, which is refused. */
  readonly mode: "connecting" | "city" | "single";
  readonly connection: Connection;
  readonly error: SyncError | null;
  /** When the engine was last heard before contact was lost, by the page's own clock. */
  readonly contactAt?: number | undefined;
  readonly projects: ReadonlyMap<string, ProjectView>;
  /** True while any listed project is not live. */
  readonly partial: boolean;
}

export interface ScopedAgent {
  /** `JSON.stringify([projectId, agentId])`. Never parsed: actions use the IDs. */
  readonly key: string;
  readonly projectId: string;
  readonly agentId: string;
  readonly agent: Agent;
  readonly session?: Session;
  readonly activity?: AgentActivity;
  /** The agent's calls the state holds: the running ones and the latest finished one. */
  readonly tools: readonly ToolCall[];
  /** The agent's open requests. */
  readonly requests: readonly PendingRequest[];
  /** It finished, or it owns sessions and all of them ended. A helper owns none. */
  readonly closed?: true;
}

export interface ScopedRequest {
  readonly key: string;
  readonly projectId: string;
  readonly requestId: string;
  readonly request: PendingRequest;
}
