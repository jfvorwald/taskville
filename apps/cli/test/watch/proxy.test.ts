// M12.03 (#685): no proxy from the environment, neither for the relay, which would be given the
// rig's key, nor for the engine, which would be given the CLI token. The proxy variables are set,
// and so is Node's own switch that makes the standard library obey them. The same for a relay over
// TLS (M12.08, #733).

import { type ChildProcess, spawn } from "node:child_process";
import { createServer } from "node:http";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { putKey, rigKey, testEngine, testRelay } from "./helpers.ts";
import { tlsRelay } from "./tls-helpers.ts";

const cleanup: (() => unknown)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

const WAIT = { timeout: 30_000, interval: 50 };

/** A proxy that notes what it is asked for and answers nothing useful. */
async function proxy() {
  const asked: string[] = [];
  const server = createServer((req, res) => {
    asked.push(`${req.method} ${req.url}`);
    res.writeHead(502).end();
  });
  server.on("connect", (req, socket) => {
    asked.push(`CONNECT ${req.url}`);
    socket.end("HTTP/1.1 502 Bad Gateway\r\n\r\n");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  cleanup.push(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });
  const address = server.address();
  return { asked, url: `http://127.0.0.1:${typeof address === "object" ? address?.port : 0}` };
}

const exited = (child: ChildProcess) =>
  new Promise<number | null>((resolve) => child.on("exit", resolve));

describe("with a proxy named in the environment", { timeout: 90_000 }, () => {
  it.each([
    ["NODE_USE_ENV_PROXY", { NODE_USE_ENV_PROXY: "1" }, [], "plain"],
    ["--use-env-proxy", {}, ["--use-env-proxy"], "plain"],
    ["NODE_USE_ENV_PROXY, to a relay over TLS", { NODE_USE_ENV_PROXY: "1" }, [], "tls"],
    ["--use-env-proxy, to a relay over TLS", {}, ["--use-env-proxy"], "tls"],
  ])("the publisher goes past it, with %s set", async (_name, variables, flags, kind) => {
    const engine = await testEngine();
    cleanup.push(() => engine.remove());
    await engine.project("kite-fen", "Kite Fen");
    const away = kind === "tls" ? await tlsRelay() : undefined;
    const relay = away ?? (await testRelay());
    cleanup.push(() => relay.close());
    const caught = await proxy();
    putKey(engine.home, rigKey(), away?.url);

    const proxied = Object.fromEntries(
      ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY"].flatMap((name) => [
        [name, caught.url],
        [name.toLowerCase(), caught.url],
      ]),
    );
    const publisher = pathToFileURL(join(import.meta.dirname, "../../src/watch/publisher.ts")).href;
    let errors = "";
    // The test's authority, for the child to hand to the client as a parameter.
    const ca = away === undefined ? [] : [away.trust.ca];
    const child = spawn(
      process.execPath,
      [
        ...flags,
        join(import.meta.dirname, "proxy-child.mjs"),
        publisher,
        engine.home,
        relay.url,
        ...ca,
      ],
      {
        env: { PATH: process.env.PATH, HOME: engine.home, ...proxied, ...variables },
        stdio: ["pipe", "ignore", "pipe"],
      },
    );
    cleanup.push(() => child.kill());
    child.stderr?.on("data", (chunk: Buffer) => {
      errors += chunk.toString();
    });
    const done = exited(child);

    await vi.waitFor(() => expect(relay.states(), errors).not.toEqual([]), WAIT);
    child.stdin?.end();
    expect(await done, errors).toBe(0);
    // The switch was on: the ordinary request went to the proxy. Nothing of the publisher's did.
    const control =
      away === undefined ? `GET ${relay.url}/control` : `CONNECT ${new URL(relay.url).host}`;
    expect(caught.asked).toEqual([control]);
    expect(relay.received.map((entry) => `${entry.method} ${entry.path}`)).toEqual([
      "PUT /v1/state",
      "DELETE /v1/state",
    ]);
  });
});
