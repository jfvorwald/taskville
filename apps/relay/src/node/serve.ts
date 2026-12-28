// What is Node's alone in running the relay: the listener, the rigs file and the clock.

import type { Server } from "node:http";
import { serve } from "@hono/node-server";
import { type Clock, createRelay, type Relay, type RelayCode } from "../relay.ts";
import type { AccessOptions } from "../signin.ts";
import { rigsFile } from "./rigs-file.ts";

/** IPv4 loopback only, and deliberately not configurable: nothing leaves this computer. */
export const LOOPBACK_ADDRESS = "127.0.0.1";

/** A request has to arrive whole within this long. */
const REQUEST_MS = 30_000;
/** A connection that moves nothing is closed. An open view moves a comment every 15 seconds. */
const IDLE_MS = 60_000;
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
  close(): Promise<void>;
}

/** Starts the relay on 127.0.0.1. Resolves once listening; rejects on a listen error. */
export function serveRelay(options: ServeOptions): Promise<RunningRelay> {
  const requestMs = options.requestMs ?? REQUEST_MS;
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
          connectionsCheckingInterval: Math.min(requestMs, 5000),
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
