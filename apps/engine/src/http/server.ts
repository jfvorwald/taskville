import type { Server } from "node:http";
import { serve } from "@hono/node-server";
import type { Hono } from "hono";
import type { AppEnv } from "./middleware.ts";

/** The engine listens on IPv4 loopback only. Deliberately not configurable. */
export const LOOPBACK_ADDRESS = "127.0.0.1";

/** How long an answer that is on its way may take once the server closes. */
const CLOSE_GRACE_MS = 500;

export interface RunningServer {
  address: string;
  port: number;
  /** Takes no new connection and ends the open ones: a page that stays open never holds it up. */
  close(): Promise<void>;
}

/** Starts the app on 127.0.0.1:`port`. Resolves once listening; rejects on a listen error. */
export function startServer(opts: { app: Hono<AppEnv>; port: number }): Promise<RunningServer> {
  return new Promise((resolve, reject) => {
    // Once it closes, the port is anybody's while old connections may still ask. Nothing is answered
    // on them then, least of all with the engine's proof, which a stranger on the port would pass on.
    let closing = false;
    const fetch: typeof opts.app.fetch = (...asked) =>
      closing
        ? new Response(null, { status: 503, headers: { Connection: "close" } })
        : opts.app.fetch(...asked);
    // Plain HTTP/1.1, as no other server is asked for.
    const server = serve({ fetch, hostname: LOOPBACK_ADDRESS, port: opts.port }, (info) => {
      server.off("error", reject);
      resolve({
        address: info.address,
        port: info.port,
        close: () =>
          new Promise<void>((done, fail) => {
            closing = true;
            const cut = setTimeout(() => server.closeAllConnections(), CLOSE_GRACE_MS);
            server.close((err) => {
              clearTimeout(cut);
              if (err) fail(err);
              else done();
            });
          }),
      });
    }) as Server;
    server.once("error", reject);
  });
}
