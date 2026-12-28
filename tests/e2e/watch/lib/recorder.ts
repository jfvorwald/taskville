// Stands between the publisher and the relay and keeps every byte in both directions, headers too.
// The one change it makes on the way through is the `Host` line, which the relay checks against its
// own port, as a front in front of a real relay would set it. The bytes kept are the publisher's
// own, as it sent them.

import { connect, createServer, type Socket } from "node:net";
import type { Stack } from "./proc.ts";

export interface Recorded {
  method: string;
  path: string;
  /** Header names in lower case, in the order sent. */
  headers: [string, string][];
  body: string;
  /** Head and body together, in bytes. */
  bytes: number;
  at: number;
}

export async function recorder(stack: Stack, target: () => number) {
  const up: Buffer[] = [];
  const down: { at: number; data: Buffer }[] = [];
  const requests: Recorded[] = [];
  let hung = false;
  let held: (() => void)[] | undefined;
  const sockets = new Set<Socket>();

  const server = createServer((client) => {
    sockets.add(client);
    let upstream: Socket | undefined;
    let pending = Buffer.alloc(0);
    client.on("error", () => {});
    client.on("close", () => {
      sockets.delete(client);
      upstream?.destroy();
    });
    const relay = () => {
      if (upstream !== undefined) return upstream;
      upstream = connect({ host: "127.0.0.1", port: target() });
      upstream.on("error", () => client.destroy());
      /** Held answers hold the closing of the connection too, or the sender would see no answer. */
      const inTurn = (pass: () => void) => {
        if (held !== undefined) held.push(pass);
        else pass();
      };
      upstream.on("data", (data: Buffer) =>
        inTurn(() => {
          down.push({ at: performance.now(), data });
          client.write(data);
        }),
      );
      upstream.on("end", () => inTurn(() => client.end()));
      return upstream;
    };
    client.on("data", (chunk: Buffer) => {
      up.push(chunk);
      pending = Buffer.concat([pending, chunk]);
      for (;;) {
        const end = pending.indexOf("\r\n\r\n");
        if (end === -1) return;
        const head = pending.subarray(0, end).toString("latin1");
        const [first = "", ...lines] = head.split("\r\n");
        const headers = lines.map((line): [string, string] => {
          const colon = line.indexOf(":");
          return [line.slice(0, colon).toLowerCase(), line.slice(colon + 1).trim()];
        });
        const length = Number(headers.find(([name]) => name === "content-length")?.[1] ?? 0);
        const whole = end + 4 + length;
        if (pending.length < whole) return;
        const body = pending.subarray(end + 4, whole);
        const [method = "", path = ""] = first.split(" ");
        requests.push({
          method,
          path,
          headers,
          body: body.toString("utf8"),
          bytes: whole,
          at: performance.now(),
        });
        pending = pending.subarray(whole);
        if (hung) continue;
        const host = `Host: 127.0.0.1:${target()}`;
        const forwarded = head.replace(/^Host: .*$/im, host);
        relay().write(Buffer.concat([Buffer.from(`${forwarded}\r\n\r\n`, "latin1"), body]));
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const port = typeof address === "object" && address !== null ? address.port : 0;
  stack.add(() => {
    for (const socket of sockets) socket.destroy();
    server.close();
  });

  return {
    port,
    url: `http://127.0.0.1:${port}`,
    requests,
    /** Everything the publisher sent, as it sent it. */
    sent: () => Buffer.concat(up).toString("latin1"),
    /** Everything that came back to it. */
    answered: () => Buffer.concat(down.map((one) => one.data)).toString("latin1"),
    answeredBytes: (from = 0, to = Number.POSITIVE_INFINITY) =>
      down
        .filter((one) => one.at >= from && one.at < to)
        .reduce((sum, one) => sum + one.data.length, 0),
    states: () => requests.filter((r) => r.method === "PUT" && r.path === "/v1/state"),
    /** Takes what is sent and never answers, as a relay that hangs does. */
    hang(): void {
      hung = true;
    },
    /** Holds every answer until `release`, so a send stays under way. */
    hold(): void {
      held ??= [];
    },
    release(): void {
      const waiting = held ?? [];
      held = undefined;
      for (const pass of waiting) pass();
    },
  };
}
export type Recorder = Awaited<ReturnType<typeof recorder>>;
