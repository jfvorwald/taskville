// What is Node's alone in running the relay: the listener, the rigs file and the clock.

import type { Server } from "node:http";
import { serve } from "@hono/node-server";
import { type Clock, createRelay, type Relay, type RelayCode } from "../relay.ts";
import type { AccessOptions } from "../signin.ts";
import { rigsFile } from "./rigs-file.ts";

/** IPv4 loopback only, and deliberately not configurable: nothing leaves this computer. */
export const LOOPBACK_ADDRESS = "127.0.0.1";

/** A request has to arrive whole within this long, its body too. */
const REQUEST_MS = 10_000;
/** A connection that moves nothing is closed. An open view moves a comment every 15 seconds. */
const IDLE_MS = 60_000;
// Strangers could hold all of these. On loopback there are none, and a hosted relay stands behind a
// front that deals with them; what one rig key can hold is bounded in the relay itself.
const MAX_CONNECTIONS = 64;

export const systemClock: Clock = {
  now: () => Date.now(),
  every(ms, run) {
    const timer = setInterval(run, ms);
    return () => clearInterval(timer);
  },
};

export interface ServeOptions {
  rigsPath: string;
  /** 0 takes a free one. */
  port: number;
  access: AccessOptions;
  allowed: () => readonly string[];
  log?: (code: RelayCode, count: number) => void;
  clock?: Clock;
  requestMs?: number;
  idleMs?: number;
}

export interface RunningRelay {
  address: string;
  port: number;
  viewers(): number;
  /** The listener's bounds, as the server has them. */
  limits: { connections: number; headersMs: number; requestMs: number; idleMs: number };
  close(): Promise<void>;
}

/**
 * Starts the relay on 127.0.0.1. Resolves once listening; rejects on a listen error, or when the
 * rigs file cannot be read or trusted.
 */
export async function serveRelay(options: ServeOptions): Promise<RunningRelay> {
  const requestMs = options.requestMs ?? REQUEST_MS;
  await rigsFile(options.rigsPath).list();
  return new Promise((resolve, reject) => {
    let relay: Relay | undefined;
    const server = serve(
      {
        // Set before the first request: listening is reported before a connection is read.
        fetch: (request) => (relay as Relay).fetch(request),
        hostname: LOOPBACK_ADDRESS,
        port: options.port,
        serverOptions: {
          requestTimeout: requestMs,
          headersTimeout: Math.min(requestMs, 10_000),
          // How often the two above are looked at, so how late a cut may come.
          connectionsCheckingInterval: Math.min(requestMs, 1000),
        },
      },
      ({ address, port }) => {
        server.off("error", reject);
        const hosts = [`127.0.0.1:${port}`, `localhost:${port}`];
        const made = createRelay({
          rigs: rigsFile(options.rigsPath),
          clock: options.clock ?? systemClock,
          hosts: new Set(hosts),
          origins: new Set(hosts.map((host) => `http://${host}`)),
          access: options.access,
          allowed: options.allowed,
          ...(options.log && { log: options.log }),
        });
        relay = made;
        resolve({
          address,
          port,
          viewers: made.viewers,
          limits: {
            connections: (server as Server).maxConnections,
            headersMs: (server as Server).headersTimeout,
            requestMs: (server as Server).requestTimeout,
            idleMs: (server as Server).timeout,
          },
          async close() {
            await made.close();
            await new Promise<void>((done, fail) => {
              server.close((error) => (error ? fail(error) : done()));
              (server as Server).closeAllConnections();
            });
          },
        });
      },
    ) as Server;
    server.maxConnections = MAX_CONNECTIONS;
    server.timeout = options.idleMs ?? IDLE_MS;
    server.once("error", reject);
  });
}
