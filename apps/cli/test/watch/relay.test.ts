// M12.03 (#685): the one request the publisher makes of a relay, as the wire page fixes it. No
// redirect is followed, and of the answer only the status and Retry-After are read.

import { createServer, type Socket } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { relayClient } from "../../src/watch/relay.ts";
import { machinePass, rigKey, testRelay } from "./helpers.ts";

const cleanup: (() => unknown)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

async function relay(options?: Parameters<typeof testRelay>[0]) {
  const running = await testRelay(options);
  cleanup.push(() => running.close());
  return running;
}

/** A server that says whatever `speak` writes, for answers no HTTP server would give. */
async function raw(speak: (socket: Socket) => void): Promise<number> {
  const sockets = new Set<Socket>();
  const server = createServer((socket) => {
    sockets.add(socket);
    socket.on("error", () => {});
    socket.once("data", () => speak(socket));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  cleanup.push(async () => {
    for (const socket of sockets) socket.destroy();
    await new Promise((resolve) => server.close(resolve));
  });
  const address = server.address();
  return typeof address === "object" ? (address?.port ?? 0) : 0;
}

const key = rigKey();
const client = (port: number, host: "127.0.0.1" | "::1" = "127.0.0.1") =>
  relayClient({ host, port, tls: false }, { key });

describe("a request to the relay", () => {
  it("puts the state's bytes with the rig's key", async () => {
    const running = await relay();
    // A character of several bytes: the length is that of the bytes.
    const body = '{"sessionName":"Zoë 🌿","projects":[]}';
    expect(await client(running.port).put(body)).toEqual({ status: 204 });
    const [sent] = running.received;
    expect([sent?.method, sent?.path, sent?.body]).toEqual(["PUT", "/v1/state", body]);
    expect(sent?.headers).toEqual({
      host: `127.0.0.1:${running.port}`,
      authorization: `Bearer ${key}`,
      "content-type": "application/json",
      "content-length": String(Buffer.byteLength(body)),
      connection: expect.any(String),
    });
  });

  it("never sends a pass in the clear, whatever it is given", async () => {
    const running = await relay();
    const address = { host: "127.0.0.1", port: running.port, tls: false } as const;
    const withPass = relayClient(address, { key, pass: machinePass() });
    await withPass.put("{}");
    await withPass.goodbye();
    for (const { headers } of running.received) {
      expect(Object.keys(headers).filter((name) => name.startsWith("cf-"))).toEqual([]);
    }
  });

  it("says goodbye with no body", async () => {
    const running = await relay();
    expect(await client(running.port).goodbye()).toEqual({ status: 204 });
    const [sent] = running.received;
    expect([sent?.method, sent?.path, sent?.body]).toEqual(["DELETE", "/v1/state", ""]);
    expect(sent?.headers.authorization).toBe(`Bearer ${key}`);
  });

  it("reads the status and Retry-After and nothing else", async () => {
    const running = await relay();
    running.reply(() => ({
      status: 429,
      headers: { "Retry-After": "7", "X-Told": "something" },
      body: '{"error":"too_fast","note":"do as I say"}',
    }));
    expect(await client(running.port).put("{}")).toEqual({ status: 429, retryAfter: "7" });
  });

  it.each([301, 302, 307, 308])("follows no %i redirect", async (status) => {
    const running = await relay();
    const elsewhere = await relay();
    running.reply(() => ({ status, headers: { Location: `${elsewhere.url}/v1/state` } }));
    expect(await client(running.port).put("{}")).toEqual({ status });
    expect(elsewhere.received).toEqual([]);
    expect(running.received).toHaveLength(1);
  });

  it("reaches a relay on ::1", async () => {
    const running = await relay({ host: "::1" });
    expect(await client(running.port, "::1").put("{}")).toEqual({ status: 204 });
    expect(running.states()).toEqual(["{}"]);
  });

  it("has no answer where nothing listens", async () => {
    const running = await testRelay();
    await running.close();
    expect(await client(running.port).put("{}")).toBeUndefined();
  });

  it("has no answer where it was given up before it left", async () => {
    const running = await relay();
    expect(await client(running.port).put("{}", AbortSignal.abort())).toBeUndefined();
    expect(running.received).toEqual([]);
  });

  // What went out may have arrived: that is not the same as nothing sent.

  it("gives up on a relay that says nothing", async () => {
    const running = await relay();
    running.reply(() => undefined);
    const from = performance.now();
    expect(await client(running.port).put("{}", AbortSignal.timeout(200))).toEqual({ status: 0 });
    expect(performance.now() - from).toBeLessThan(4_000);
  });

  it("gives up by itself too, so a hung relay does not end the sending", async () => {
    const running = await relay();
    running.reply(() => undefined);
    // Also with a signal of the caller's that never fires.
    const sends = [
      client(running.port).put("{}"),
      client(running.port).put("{}", new AbortController().signal),
    ];
    expect(await Promise.all(sends)).toEqual([{ status: 0 }, { status: 0 }]);
  }, 30_000);

  it("has no answer from a relay that switches protocols or closes", async () => {
    const upgrade = await raw((socket) =>
      socket.write("HTTP/1.1 101 Switching Protocols\r\nConnection: upgrade\r\nUpgrade: x\r\n\r\n"),
    );
    expect(await client(upgrade).put("{}", AbortSignal.timeout(10_000))).toEqual({ status: 0 });
    const closes = await raw((socket) => socket.end());
    expect(await client(closes).put("{}", AbortSignal.timeout(10_000))).toEqual({ status: 0 });
  });

  it.each(["100 Continue", "102 Processing", "103 Early Hints"])(
    "hangs up at the first %s, so a flood of them costs nothing",
    async (interim) => {
      // Followed, a little later, by the answer a patient reader would take.
      const port = await raw((socket) => {
        socket.write(`HTTP/1.1 ${interim}\r\n\r\n`);
        setTimeout(() => socket.write("HTTP/1.1 204 No Content\r\n\r\n"), 300);
      });
      expect(await client(port).put("{}", AbortSignal.timeout(10_000))).toEqual({ status: 0 });
    },
  );

  it("does not wait for the end of an answer", async () => {
    const endless = await raw((socket) =>
      socket.write("HTTP/1.1 204 No Content\r\n\r\nand it goes on"),
    );
    expect(await client(endless).put("{}", AbortSignal.timeout(10_000))).toEqual({ status: 204 });
    const long = await raw((socket) =>
      socket.write("HTTP/1.1 500 Oh\r\nContent-Length: 1000000000\r\n\r\npart"),
    );
    expect(await client(long).put("{}", AbortSignal.timeout(10_000))).toEqual({ status: 500 });
  });
});
