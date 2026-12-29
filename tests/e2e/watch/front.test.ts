// M12.07: the small front does on loopback what the security review asks of the real one. What
// reaches the relay is seen by a stand-in that records it.

import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer, type IncomingHttpHeaders, request } from "node:http";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { WatchView } from "../../../packages/protocol/src/watch.ts";
import { FRONT_LIMITS, type Front, normalPath, startFront } from "./front.ts";
import { Stack, throwaway, until } from "./lib/proc.ts";
import { type Relay, rigIn, type Signer, signer, startRelay, viewer } from "./lib/relay.ts";
import { exampleState, put } from "./lib/rigs.ts";

const stack = new Stack();
let front: Front;
let relayPort = 0;
const logged: string[] = [];
const received: { method: string; path: string; headers: IncomingHttpHeaders }[] = [];
/** What the front's sign-in gives, which a test may hold back. */
let signIn = async () => "the-local-sign-in";
/** The requests the stand-in got to the end of. */
let whole = 0;
/** Streams the stand-in holds open, as the relay's view does. */
let streams = 0;

beforeAll(async () => {
  const dir = throwaway(stack);
  const page = join(dir, "page");
  mkdirSync(page);
  writeFileSync(join(page, "index.html"), "the page");
  writeFileSync(join(dir, "secret.txt"), "outside the page");
  symlinkSync(join(dir, "secret.txt"), join(page, "link.txt"));
  const relay = createServer((req, res) => {
    received.push({ method: req.method ?? "", path: req.url ?? "", headers: req.headers });
    req.resume();
    if (req.url === "/v1/view") {
      streams++;
      res.on("close", () => streams--);
      res.writeHead(200, { "content-type": "text/event-stream" });
      // One frame, and then the stream stays open.
      res.write("event: view\ndata: {}\n\n");
    } else {
      req.on("end", () => {
        whole++;
        res.writeHead(204).end();
      });
    }
  });
  await new Promise<void>((resolve) => relay.listen(0, "127.0.0.1", resolve));
  const address = relay.address();
  relayPort = typeof address === "object" && address !== null ? address.port : 0;
  stack.add(() => {
    relay.closeAllConnections();
    relay.close();
  });
  front = await startFront({
    relayPort: () => relayPort,
    signIn: () => signIn(),
    page,
    log: (code) => logged.push(code),
  });
  stack.add(() => front.close());
});

afterAll(() => stack.close());

interface Answer {
  status: number;
  body: string;
}

/** A request with the path exactly as written; a stream is left after its first bytes. */
function ask(
  path: string,
  options: { method?: string; headers?: Record<string, string>; body?: string } = {},
): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const req = request(
      {
        host: "127.0.0.1",
        port: front.port,
        path,
        method: options.method ?? "GET",
        headers: options.headers ?? {},
        agent: false,
      },
      (res) => {
        let body = "";
        res.on("data", (chunk) => {
          body += chunk;
          if (res.headers["content-type"] === "text/event-stream") {
            resolve({ status: res.statusCode ?? 0, body });
            req.destroy();
          }
        });
        res.on("end", () => resolve({ status: res.statusCode ?? 0, body }));
      },
    );
    req.on("error", reject);
    req.end(options.body);
  });
}

const OUTSIDE = {
  "cf-access-jwt-assertion": "from-outside",
  "cf-access-authenticated-user-email": "owner@example.invalid",
  cookie: "CF_Authorization=from-outside",
};

describe("sign-in headers", () => {
  it("are taken out of a view, which gets the local sign-in and no key", async () => {
    const answer = await ask("/v1/view", {
      headers: { ...OUTSIDE, authorization: "Bearer tvw_key" },
    });
    expect(answer.status).toBe(200);
    const seen = received.at(-1)?.headers ?? {};
    expect(seen["cf-access-jwt-assertion"]).toBe("the-local-sign-in");
    expect(seen["cf-access-authenticated-user-email"]).toBeUndefined();
    expect(seen.cookie).toBeUndefined();
    expect(seen.authorization).toBeUndefined();
  });

  it("are taken off the rigs' path, which keeps its key and needs no sign-in", async () => {
    const answer = await ask("/v1/state", {
      method: "PUT",
      headers: { ...OUTSIDE, authorization: "Bearer tvw_key", "content-type": "application/json" },
      body: "{}",
    });
    expect(answer.status).toBe(204);
    const seen = received.at(-1)?.headers ?? {};
    expect(seen.authorization).toBe("Bearer tvw_key");
    expect(Object.keys(seen).filter((name) => name.startsWith("cf-") || name === "cookie")).toEqual(
      [],
    );
  });
});

describe("paths", () => {
  it.each([
    "/v1/state/../view",
    "/v1/%76iew",
    "/v1/%73tate/%2e%2e/view",
    "//v1//view",
    "/x/../v1/./view?as=this",
  ])("%s is the view", async (path) => {
    const count = received.length;
    expect((await ask(path)).status).toBe(200);
    expect(received.slice(count).map((r) => r.path)).toEqual(["/v1/view"]);
    expect(received.at(-1)?.headers["cf-access-jwt-assertion"]).toBe("the-local-sign-in");
  });

  it.each(["/v1%2fview", "/v1/%zz", "/v1\\view"])(
    "%s is read by no rule and goes nowhere",
    async (path) => {
      const count = received.length;
      expect((await ask(path)).status).toBe(400);
      expect(received.length).toBe(count);
    },
  );

  it("serves the page's files and nothing outside its folder", async () => {
    expect(await ask("/")).toEqual({ status: 200, body: "the page" });
    for (const path of ["/link.txt", "/../secret.txt", "/%2e%2e/secret.txt", "/v1/other"]) {
      expect((await ask(path)).status).toBe(404);
    }
  });

  it("serves watch.html for / where there is no index.html", async () => {
    const dir = throwaway(stack);
    writeFileSync(join(dir, "watch.html"), "the watch page");
    const other = await startFront({ relayPort: () => relayPort, signIn, page: dir });
    stack.add(() => other.close());
    expect(await (await fetch(`${other.url}/`)).text()).toBe("the watch page");
  });

  it("gives the page's files a policy that allows nothing by default", async () => {
    const response = await fetch(`${front.url}/`);
    const policy = (response.headers.get("content-security-policy") ?? "").split("; ");
    expect(policy).toEqual(
      expect.arrayContaining([
        "default-src 'none'",
        "script-src 'self'",
        "connect-src 'self'",
        "base-uri 'none'",
        "form-action 'none'",
        "frame-ancestors 'none'",
      ]),
    );
    expect(policy.join(" ")).not.toMatch(/unsafe-|\*|https?:/);
  });

  it("are read the same way whatever way they are written", () => {
    expect(normalPath("/v1/view/.")).toBe("/v1/view");
    expect(normalPath("/../../v1/view")).toBe("/v1/view");
    expect(normalPath("v1/view")).toBeUndefined();
  });
});

describe("what goes on to the relay", () => {
  it("has the Host the relay expects, and its own name alone is answered", async () => {
    await ask("/v1/view");
    expect(received.at(-1)?.headers.host).toBe(`127.0.0.1:${relayPort}`);
    const count = received.length;
    expect((await ask("/v1/view", { headers: { host: "elsewhere.example.invalid" } })).status).toBe(
      403,
    );
    const foreign = { headers: { origin: "http://elsewhere.example.invalid" } };
    expect((await ask("/v1/view", foreign)).status).toBe(403);
    expect(received.length).toBe(count);
  });

  it("is streamed as it comes, and ends when the viewer leaves", async () => {
    // The stand-in never ends the stream, so the first frame came before the end.
    expect((await ask("/v1/view")).body).toBe("event: view\ndata: {}\n\n");
    await until("the stream closed at the relay", () => streams === 0);
  });

  it("is bounded on the rigs' path: size and rate", async () => {
    const big = { method: "PUT", body: "x".repeat(70_000), headers: { "content-length": "70000" } };
    expect((await ask("/v1/state", big)).status).toBe(413);
    const many = await Promise.all(
      Array.from({ length: FRONT_LIMITS.perSecond * 2 }, () =>
        ask("/v1/state", { method: "DELETE" }),
      ),
    );
    expect(many.filter((answer) => answer.status === 429).length).toBeGreaterThan(0);
  });

  /** A state sent without a declared length, in pieces, with `more` headers. */
  const inPieces = (size: number, headers: Record<string, string> = {}): Promise<number> =>
    new Promise((resolve, reject) => {
      const req = request(
        {
          host: "127.0.0.1",
          port: front.port,
          path: "/v1/state",
          method: "PUT",
          agent: false,
          headers,
        },
        (res) => {
          res.resume();
          resolve(res.statusCode ?? 0);
        },
      );
      req.on("error", reject);
      for (let sent = 0; sent < size; sent += 10_000) req.write("x".repeat(10_000));
      req.end();
    });

  it("refuses a state over the bound that declares no length, as one that does", async () => {
    await sleep(1_100);
    const before = whole;
    logged.length = 0;
    expect(await inPieces(70_000)).toBe(413);
    expect(logged).toEqual(["too_large"]);
    // The relay was cut off before the end.
    await sleep(200);
    expect(whole).toBe(before);
    expect(await inPieces(60_000)).toBe(204);
    expect(whole).toBe(before + 1);
  });

  it("passes on a state that names a trailer", async () => {
    expect(await inPieces(20_000, { trailer: "x-checksum" })).toBe(204);
  });

  it("asks the relay for nothing where the viewer left while signing in", async () => {
    let release = () => {};
    let asking = false;
    signIn = () =>
      new Promise((resolve) => {
        asking = true;
        release = () => resolve("late");
      });
    const count = received.length;
    const req = request({ host: "127.0.0.1", port: front.port, path: "/v1/view", agent: false });
    req.on("error", () => {});
    req.end();
    await until("the sign-in asked", () => asking);
    req.destroy();
    await sleep(100);
    release();
    await sleep(300);
    expect(received.length).toBe(count);
    signIn = async () => "the-local-sign-in";
  });

  it("is logged by code alone: no header, no key", () => {
    expect(logged.length).toBeGreaterThan(0);
    for (const line of logged) expect(line).toMatch(/^[a-z_]+$/);
  });
});

describe("the order of a rig's requests through the front", () => {
  let relay: Relay;
  let signing: Signer;
  let through: Front;

  beforeAll(async () => {
    const dir = throwaway(stack);
    signing = await signer(dir);
    relay = await startRelay(stack, dir, signing);
    await relay.start();
    through = await startFront({
      relayPort: () => relay.port,
      signIn: () => signing.token(),
      page: dir,
    });
    stack.add(() => through.close());
  }, 60_000);

  const onlineAtTheRelay = async (name: string): Promise<boolean | undefined> => {
    const seen = await viewer(stack, through.url);
    await seen.next("a view", () => true);
    seen.close();
    return rigIn(seen.latest() as WatchView, name)?.online;
  };

  it.each(["with its length declared", "in pieces"])(
    "keeps a goodbye after a state still on its way, %s",
    async (how) => {
      const name = how === "in pieces" ? "Slow Pieces" : "Slow Length";
      const key = await relay.add(name);
      const body = exampleState("Spool Heron", "Heron");
      const slow = request(`${through.url}/v1/state`, {
        method: "PUT",
        agent: false,
        headers: {
          authorization: `Bearer ${key}`,
          "content-type": "application/json",
          ...(how === "in pieces" ? {} : { "content-length": Buffer.byteLength(body) }),
        },
      });
      const answered = new Promise<number>((resolve, reject) => {
        slow.on("response", (res) => {
          res.resume();
          resolve(res.statusCode ?? 0);
        });
        slow.on("error", reject);
      });
      slow.write(body.slice(0, 100));
      await sleep(300);
      expect(await put(through.url, key, undefined)).toBe(204);
      slow.end(body.slice(100));
      expect(await answered).toBe(204);
      expect(await onlineAtTheRelay(name)).toBe(false);
      // And a state after the goodbye brings it back.
      expect(await put(through.url, key, body)).toBe(204);
      expect(await onlineAtTheRelay(name)).toBe(true);
    },
  );
});
