import { request } from "node:http";
import { connect, createServer, type Socket } from "node:net";
import { Hono } from "hono";
import pino from "pino";
import { afterEach, describe, expect, it } from "vitest";
import { PairingStore } from "../../src/auth/pairing.ts";
import { createApp } from "../../src/http/app.ts";
import type { AppEnv } from "../../src/http/middleware.ts";
import { startServer } from "../../src/http/server.ts";
import { BRIDGE_TOKEN, CLI_TOKEN } from "./helpers.ts";

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const address = srv.address();
      srv.close(() => resolve(typeof address === "object" && address ? address.port : 0));
    });
  });
}

function rawGet(port: number, headers: Record<string, string>): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = request(
      { host: "127.0.0.1", port, path: "/health", method: "GET", headers },
      (res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      },
    );
    req.once("error", reject);
    req.end();
  });
}

let close: (() => Promise<void>) | undefined;

afterEach(async () => {
  await close?.();
  close = undefined;
});

describe("startServer (real socket)", () => {
  it("binds 127.0.0.1 only and enforces Host and token over the wire", async () => {
    const port = await freePort();
    const app = createApp({
      port,
      cliToken: CLI_TOKEN,
      bridgeToken: BRIDGE_TOKEN,
      pairing: new PairingStore(),
      logger: pino({ level: "silent" }),
    });
    const server = await startServer({ app, port });
    close = server.close;
    expect(server.address).toBe("127.0.0.1");
    expect(server.port).toBe(port);

    const auth = { Authorization: `Bearer ${CLI_TOKEN}` };
    expect(await rawGet(port, { ...auth, Host: `127.0.0.1:${port}` })).toBe(200);
    expect(await rawGet(port, { ...auth, Host: `evil.example:${port}` })).toBe(403);
    expect(await rawGet(port, { Host: `127.0.0.1:${port}` })).toBe(401);
  });
});

describe("closing", () => {
  const sockets: Socket[] = [];
  afterEach(() => {
    for (const socket of sockets.splice(0)) socket.destroy();
  });

  /** What a client got until its connection ended, sending `text` once it is open. */
  function client(port: number, text = ""): { open: Promise<void>; ended: Promise<string> } {
    const socket = connect(port, "127.0.0.1");
    sockets.push(socket);
    let got = "";
    socket.on("data", (chunk) => {
      got += chunk;
    });
    const open = new Promise<void>((resolve) =>
      socket.once("connect", () => socket.write(text, () => resolve())),
    );
    const ended = new Promise<string>((resolve) => {
      socket.once("close", () => resolve(got));
      socket.on("error", () => {});
    });
    return { open, ended };
  }

  const get = (path: string) => `GET ${path} HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n`;
  const forever = () =>
    new Response(new ReadableStream({ start: (c) => c.enqueue(Buffer.from("on")) }));

  async function serverOf(app: Hono<AppEnv>) {
    const server = await startServer({ app, port: await freePort() });
    const closed = async () => {
      const from = performance.now();
      await server.close();
      return performance.now() - from;
    };
    return { port: server.port, closed };
  }

  it("does not wait for a connection a browser keeps ready and never used", async () => {
    const { port, closed } = await serverOf(new Hono<AppEnv>());
    const spare = client(port);
    await spare.open;
    expect(await closed()).toBeLessThan(2000);
    await spare.ended;
  });

  it("does not wait for a stream that goes on", async () => {
    const { port, closed } = await serverOf(new Hono<AppEnv>().get("/stream", forever));
    const page = client(port, get("/stream"));
    await page.open;
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(await closed()).toBeLessThan(2000);
    expect(await page.ended).toContain("on");
  });

  it("lets an answer that is on its way arrive", async () => {
    const app = new Hono<AppEnv>().get("/slow", async (c) => {
      await new Promise((resolve) => setTimeout(resolve, 200));
      return c.text("here it is");
    });
    const { port, closed } = await serverOf(app);
    const asker = client(port, get("/slow"));
    await asker.open;
    await new Promise((resolve) => setTimeout(resolve, 50));
    await closed();
    expect(await asker.ended).toContain("here it is");
  });
});
