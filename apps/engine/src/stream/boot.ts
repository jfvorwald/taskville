import type { Hono } from "hono";
import type { Logger } from "pino";
import type { PairingStore } from "../auth/pairing.ts";
import type { AppEnv } from "../http/app.ts";
import {
  type CommittedBatch,
  domainReducer,
  IngestPipeline,
  registerIngestRoute,
} from "../ingest/index.ts";
import {
  ensureUnsortedProject,
  openStorage,
  rebuildStaleProjections,
  type Storage,
} from "../storage/index.ts";
import { registerTimelineRoutes } from "../timelines/index.ts";
import { ATTENTION_TICK_MS, AttentionFeed, registerAttentionRoute } from "./attention.ts";
import { bootSeen, type Computer, computerNow } from "./computer.ts";
import { type ExpiredRequest, expireOpenRequests } from "./expire.ts";
import { StreamHub } from "./hub.ts";
import { CUTOFF_DRAIN_TIMEOUT_MS, MAX_SSE_STREAMS, registerStreamRoutes } from "./routes.ts";

export interface BootOptions {
  /** The app from `createApp`, so every route gets its security middleware. */
  app: Hono<AppEnv>;
  /** `$TASKVILLE_HOME/taskville.db` (config `homePaths(home).db`). */
  dbPath: string;
  /** The same PairingStore passed to `createApp`, so `unpair` ends browser streams. */
  pairing: PairingStore;
  now?: () => Date;
  logger?: Logger;
  heartbeatMs?: number;
  /** How often the global attention feed recomputes against the clock (default 30000). */
  attentionTickMs?: number;
  queueLimit?: number;
  maxStreams?: number;
  drainTimeoutMs?: number;
  /** The computer this engine starts on. A test says its own. */
  computer?: () => Computer;
}

export interface Engine {
  storage: Storage;
  hub: StreamHub;
  pipeline: IngestPipeline;
  /** Broadcasts committed batches to project streams and the global attention feed. */
  onCommit(batch: CommittedBatch): void;
  /** Tells the all-project streams that a project's creation has committed. */
  announceProject(projectId: string): void;
  /** Projects whose projection was rebuilt at boot (missing or another reducer version). */
  rebuilt: string[];
  /** Requests that were still open and got `request.expired` at this boot. */
  expired: ExpiredRequest[];
  queueLimit: number;
  maxStreams: number;
  drainTimeoutMs: number;
  attentionTickMs: number;
  /** For `createApp({ health })`: every table of the database readable, and WAL mode. */
  health(): { db: "ok" | "error"; walMode: boolean };
  /** Ends every open stream, then closes the database. Call before closing the HTTP server. */
  close(): void;
}

/**
 * Engine composition for `taskville serve` (#16), run before the server
 * listens: open storage (owner-only files, WAL, migrations), make sure the
 * built-in Unsorted project exists, rebuild every stale projection from the
 * event log, expire every request still open (its hook connection died with
 * the old process; whether it still waits is said with it), then register ingest and the read and stream routes on `app`,
 * with ingest broadcasting to the stream hub only after COMMIT.
 */
export function bootEngine(options: BootOptions): Engine {
  const now = options.now ?? (() => new Date());
  const storage = openStorage(options.dbPath, { now });
  let closed = false;
  try {
    ensureUnsortedProject(storage, { now });
    const rebuilt = rebuildStaleProjections(storage, domainReducer, {
      ...(options.logger ? { logger: options.logger } : {}),
    });
    if (rebuilt.length > 0) options.logger?.info({ rebuilt }, "projections rebuilt");
    const boot = bootSeen(options.dbPath, (options.computer ?? computerNow)(), now);
    const expired = expireOpenRequests(storage, domainReducer, {
      now,
      restartedSince: boot.since,
    });
    try {
      boot.remember();
    } catch (error) {
      // The next start goes by the uptime instead, or closes what this one closed.
      options.logger?.warn({ err: error }, "boot not recorded");
    }
    if (expired.length > 0)
      options.logger?.info({ count: expired.length }, "open requests expired");
    const hub = new StreamHub();
    const attentionTickMs = options.attentionTickMs ?? ATTENTION_TICK_MS;
    const attentionFeed = new AttentionFeed({
      storage,
      now,
      tickMs: attentionTickMs,
      ...(options.logger ? { logger: options.logger } : {}),
    });
    const onCommit = (batch: CommittedBatch): void => {
      hub.publish(batch);
      attentionFeed.publish(batch);
    };
    const pipeline = new IngestPipeline({
      storage,
      now,
      onCommit,
      ...(options.logger ? { logger: options.logger } : {}),
    });
    const queueLimit = options.queueLimit ?? 1000;
    const maxStreams = options.maxStreams ?? MAX_SSE_STREAMS;
    const drainTimeoutMs = options.drainTimeoutMs ?? CUTOFF_DRAIN_TIMEOUT_MS;
    registerIngestRoute(options.app, pipeline);
    registerStreamRoutes(options.app, {
      storage,
      hub,
      pairing: options.pairing,
      now,
      queueLimit,
      maxStreams,
      drainTimeoutMs,
      ...(options.heartbeatMs === undefined ? {} : { heartbeatMs: options.heartbeatMs }),
    });
    registerAttentionRoute(options.app, {
      feed: attentionFeed,
      storage,
      now,
      hub,
      pairing: options.pairing,
      maxStreams,
      queueLimit,
      drainTimeoutMs,
      ...(options.heartbeatMs === undefined ? {} : { heartbeatMs: options.heartbeatMs }),
    });
    registerTimelineRoutes(options.app, {
      storage,
      now,
      ...(options.logger ? { logger: options.logger } : {}),
    });
    return {
      storage,
      hub,
      pipeline,
      onCommit,
      announceProject: hub.announceProject,
      rebuilt,
      expired,
      queueLimit,
      maxStreams,
      drainTimeoutMs,
      attentionTickMs,
      health: () => {
        if (closed) return { db: "error", walMode: false };
        try {
          const wal = storage.journalMode() === "wal";
          storage.readEveryTable();
          return { db: "ok", walMode: wal };
        } catch {
          return { db: "error", walMode: false };
        }
      },
      close: () => {
        if (closed) return;
        closed = true;
        attentionFeed.close();
        hub.close();
        storage.close();
      },
    };
  } catch (error) {
    storage.close();
    throw error;
  }
}
