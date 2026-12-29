// TLS servers on this computer for the publisher's tests (M12.08). The tests reach them by a name
// that resolves nowhere, so the client is told where it is: nothing leaves this computer.

import { createServer as createHttps } from "node:https";
import type { LookupFunction } from "node:net";
import { createServer as createTls, type TLSSocket, type TlsOptions } from "node:tls";
import { authority, type Pair, RELAY_NAME } from "./certs.ts";
import type { Received, Reply } from "./helpers.ts";

/** Every name is this computer. A parameter of the client's that no command reaches. */
export const toThisComputer: LookupFunction = (_name, options, callback) => {
  if (options.all) callback(null, [{ address: "127.0.0.1", family: 4 }]);
  else callback(null, "127.0.0.1", 4);
};

async function listen(server: ReturnType<typeof createTls>) {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  return typeof address === "object" && address !== null ? address.port : 0;
}

/**
 * A TLS server that keeps every byte that reaches it after the handshake, HTTP or not, and answers
 * 204 to whatever it is sent.
 */
export async function tlsListener(pair: Pair, options: TlsOptions = {}) {
  const sockets = new Set<TLSSocket>();
  const seen = { connections: 0, open: 0, bytes: "", refused: [] as string[] };
  const server = createTls({ ...pair, ...options }, (socket) => {
    sockets.add(socket);
    socket.on("error", () => {});
    socket.on("data", (chunk: Buffer) => {
      seen.bytes += chunk.toString("latin1");
      socket.end("HTTP/1.1 204 No Content\r\nConnection: close\r\n\r\n");
    });
  });
  server.on("connection", (socket) => {
    seen.connections++;
    seen.open++;
    socket.on("error", () => {});
    socket.on("close", () => seen.open--);
  });
  server.on("tlsClientError", (error: NodeJS.ErrnoException) => {
    seen.refused.push(error.code ?? error.message);
  });
  const port = await listen(server);
  return {
    seen,
    port,
    url: `https://${RELAY_NAME}:${port}`,
    close: async () => {
      for (const socket of sockets) socket.destroy();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

/** A relay behind TLS with a certificate of an authority of its own. */
export async function tlsRelay() {
  const ca = authority();
  const received: Received[] = [];
  /** For each request, whether its connection went on from an earlier one without a new check. */
  const resumed: boolean[] = [];
  let answer: (request: Received) => Reply | "cut" = () => ({ status: 204 });
  const server = createHttps(ca.issue(RELAY_NAME), (req, res) => {
    resumed.push((req.socket as TLSSocket).isSessionReused());
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const entry: Received = {
        method: req.method ?? "",
        path: req.url ?? "",
        headers: req.headers,
        body: Buffer.concat(chunks).toString("utf8"),
        at: performance.now(),
      };
      received.push(entry);
      const reply = answer(entry);
      if (reply === "cut") req.socket.destroy();
      else res.writeHead(reply.status, reply.headers).end(reply.body);
    });
  });
  const port = await listen(server);
  return {
    port,
    url: `https://${RELAY_NAME}:${port}`,
    /** What a client needs to reach it, in the tests only. */
    trust: { ca: ca.cert, lookup: toThisComputer },
    received,
    resumed,
    states: () => received.filter((entry) => entry.method === "PUT").map((entry) => entry.body),
    reply(with_: typeof answer): void {
      answer = with_;
    },
    close: async () => {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}
