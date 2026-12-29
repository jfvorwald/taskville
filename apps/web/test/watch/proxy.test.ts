// M12.06: what the watch page's development server forwards to the relay. Loopback only, on free
// ports, with a stand-in that keeps what reaches it. All values are invented.
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { createServer as createViteServer, type ViteDevServer } from "vite";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const web = join(import.meta.dirname, "../..");
const reached: { url: string; headers: IncomingHttpHeaders }[] = [];
let relay: Server;
let dev: ViteDevServer;
let origin = "";

beforeAll(async () => {
  relay = createServer((request, response) => {
    reached.push({ url: request.url ?? "", headers: request.headers });
    response.writeHead(200, { "content-type": "text/event-stream" });
    // Left open, as a view stream is.
    response.write("event: view\ndata: {}\n\n");
  });
  await new Promise<void>((done) => relay.listen(0, "127.0.0.1", done));
  vi.stubEnv("TASKVILLE_RELAY_URL", `http://127.0.0.1:${(relay.address() as AddressInfo).port}`);
  dev = await createViteServer({
    root: web,
    configFile: join(web, "vite.watch.config.ts"),
    logLevel: "silent",
    optimizeDeps: { noDiscovery: true, include: [] },
    server: { port: 0, strictPort: false, ws: false, watch: null },
  });
  await dev.listen();
  origin = new URL(dev.resolvedUrls?.local[0] ?? "").origin;
});
afterAll(async () => {
  await dev.close();
  relay.closeAllConnections();
  relay.close();
  vi.unstubAllEnvs();
});

/** The first piece of an answer, and no wait for its end. */
async function first(path: string, headers: Record<string, string> = {}): Promise<string> {
  const abort = new AbortController();
  const response = await fetch(`${origin}${path}`, { headers, signal: abort.signal });
  const { value } = (await response.body?.getReader().read()) ?? {};
  abort.abort();
  return new TextDecoder().decode(value);
}

describe("the watch page's development server", () => {
  it("forwards the view stream without the browser's cookies", async () => {
    const answer = await first("/v1/view", {
      cookie: "session=invented",
      "cf-access-jwt-assertion": "invented.sign.in",
    });
    expect(answer).toContain("event: view");
    const [sent] = reached;
    expect(sent?.url).toBe("/v1/view");
    expect(sent?.headers.cookie).toBeUndefined();
    // What the sign-in check needs goes through.
    expect(sent?.headers["cf-access-jwt-assertion"]).toBe("invented.sign.in");
  });

  it("forwards that one address and nothing beside it", async () => {
    const before = reached.length;
    for (const path of ["/v1/viewer", "/v1/view/other", "/v1/view.json", "/v1/state"]) {
      await first(path);
    }
    expect(reached.slice(before).map((one) => one.url)).toEqual([]);
  });
});
