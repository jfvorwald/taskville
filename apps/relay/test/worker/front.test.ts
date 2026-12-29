// The front of the hosted relay: every route there is, what it refuses before the Durable Object
// wakes, the sign-in in front of everything else, the page's files and the test mark.

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { WATCH_MAX_BYTES } from "@taskville/protocol";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { newRigKey } from "../../src/keys.ts";
import { ROUTES } from "../../src/worker/front.ts";
import { makeRelay, state, viewReader } from "../support.ts";
import {
  HOST,
  type Hosted,
  makeHosted,
  ORIGIN,
  PAGE,
  RELEASE_ID,
  SCRIPT,
  slowBody,
} from "./support.ts";

const METHODS = ["GET", "HEAD", "POST", "PUT", "DELETE", "PATCH", "OPTIONS"];
const PATHS = [
  "/",
  "/index.html",
  "/watch.html",
  "/assets/watch-abc123.js",
  "/assets/missing.js",
  "/assets/",
  "/favicon.ico",
  "/manifest.json",
  "/wrangler.jsonc",
  "/v1",
  "/v1/state",
  "/v1/state/",
  "/V1/STATE",
  "//v1/state",
  "/v1/view",
  "/v1/view/",
  "/v1/requests",
  "/cdn-cgi/access/certs",
  "/..%2f..%2fetc%2fpasswd",
];

// Written out: a change of the policy has to be made here too. The browser test of the rehearsal
// lives through the built page under this same policy.
const PAGE_CSP =
  "default-src 'none'; script-src 'self'; connect-src 'self'; " +
  "style-src 'self' 'sha256-38RhXrc7EdReTKsOm23ZPOCUgniTUUcjky8QOOrQx6o='; " +
  "img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

const headersOf = (response: Response) => Object.fromEntries(response.headers);

async function answerOf(response: Response) {
  return { status: response.status, headers: headersOf(response), body: await response.text() };
}

const isRigRoute = (method: string, path: string) =>
  path === "/v1/state" && (method === "PUT" || method === "DELETE");

describe("the routes", () => {
  it("are these and no others", () => {
    expect(ROUTES).toEqual([
      { path: "/v1/state", methods: ["PUT", "DELETE"], needs: "a rig key" },
      { path: "/v1/view", methods: ["GET"], needs: "the sign-in" },
      { path: "/", methods: ["GET", "HEAD"], needs: "the sign-in" },
      { path: "/assets/*", methods: ["GET", "HEAD"], needs: "the sign-in" },
    ]);
  });

  const strangers: [string, (hosted: Hosted) => Promise<Record<string, string>>][] = [
    ["nothing", async () => ({})],
    ["a rig key", async (h) => ({ authorization: `Bearer ${h.desk.key}` })],
    ["an empty sign-in", async () => ({ "cf-access-jwt-assertion": "" })],
    ["a wrong audience", (h) => h.signed({ aud: ["another"] })],
    ["an expired sign-in", (h) => h.signed({ exp: Math.floor(Date.now() / 1000) - 1 })],
    ["an address not on the list", (h) => h.signed({ email: "guest@example.invalid" })],
    ["a longer address", (h) => h.signed({ email: "owner@example.invalid.example" })],
    // What the edge adds for a machine's pass: no address at all.
    ["a machine's pass", (h) => h.signed({ email: undefined, common_name: "rig.access" })],
  ];

  it("give one and the same refusal to every path and method without the sign-in", async () => {
    const hosted = await makeHosted();
    const plain = await answerOf(await hosted.call("/"));
    expect(plain.status).toBe(403);
    expect(plain.body).toBe('{"error":"refused"}');
    for (const [name, headers] of strangers) {
      const sent = await headers(hosted);
      for (const path of PATHS) {
        for (const method of METHODS) {
          if (isRigRoute(method, path)) continue;
          const answer = await answerOf(await hosted.call(path, { method, headers: sent }));
          const at = `${name}: ${method} ${path}`;
          expect({ ...answer, body: "" }, at).toEqual({ ...plain, body: "" });
          expect(answer.body, at).toBe(method === "HEAD" ? "" : plain.body);
        }
      }
    }
    expect(hosted.woken).toEqual([]);
    expect(hosted.assets.fetch).not.toHaveBeenCalled();
  });

  it("answer 404 to everything else with the sign-in", async () => {
    const hosted = await makeHosted();
    const headers = await hosted.signed();
    const found = new Set(["GET /", "HEAD /", "GET /v1/view"]);
    found.add("GET /assets/watch-abc123.js").add("HEAD /assets/watch-abc123.js");
    for (const path of PATHS) {
      for (const method of METHODS) {
        if (isRigRoute(method, path) || found.has(`${method} ${path}`)) continue;
        const response = await hosted.call(path, { method, headers });
        expect(response.status, `${method} ${path}`).toBe(404);
      }
    }
    expect(hosted.woken).toEqual([]);
  });
});

describe("the address", () => {
  it("is its own host over https, and nothing else", async () => {
    const hosted = await makeHosted();
    const headers = await hosted.signed();
    const refused = [
      `http://${HOST}/`,
      "https://other.example.invalid/",
      `https://${HOST}:8443/`,
      `https://sub.${HOST}/v1/view`,
      `http://${HOST}/v1/state`,
    ];
    for (const address of refused) {
      for (const method of ["GET", "PUT"]) {
        const response = await hosted.call(address, { method, headers });
        expect(await response.text(), address).toBe('{"error":"forbidden_host"}');
        expect(response.status).toBe(403);
      }
    }
    const lying = await hosted.call("/", { headers: { ...headers, host: "other.example" } });
    expect(lying.status).toBe(403);
    expect(hosted.woken).toEqual([]);
    expect(hosted.rate.limit).not.toHaveBeenCalled();
  });

  it("is nobody's without the host's name", async () => {
    const hosted = await makeHosted({ RELAY_HOST: "" });
    expect((await hosted.call("/", { headers: await hosted.signed() })).status).toBe(403);
  });
});

/** The rate limit as the config sets it, within one window. Returns what it counted. */
function countingRate(hosted: Hosted) {
  const counts = new Map<string, number>();
  hosted.rate.limit.mockImplementation(async ({ key }) => {
    counts.set(key, (counts.get(key) ?? 0) + 1);
    return { success: (counts.get(key) as number) <= 40 };
  });
  return counts;
}

/** Holds the first request at the rate limit until it is let go. `held` says it is there. */
function holdFirst(hosted: Hosted) {
  let release = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let arrived = () => {};
  const held = new Promise<void>((resolve) => {
    arrived = resolve;
  });
  let first = true;
  hosted.rate.limit.mockImplementation(async () => {
    if (first) {
      first = false;
      arrived();
      await gate;
    }
    return { success: true };
  });
  return { release, held };
}

describe("a rig's request, before the Durable Object wakes", () => {
  it("is taken with a key of the right form", async () => {
    const hosted = await makeHosted();
    expect((await hosted.send(hosted.desk.key, state())).status).toBe(204);
    expect((await hosted.bye(hosted.desk.key)).status).toBe(204);
    expect(hosted.woken).toHaveLength(2);
  });

  it("is refused without one", async () => {
    const hosted = await makeHosted();
    const bad = [undefined, "Bearer nothing", `Basic ${hosted.desk.key}`, "Bearer tvw_short"];
    for (const authorization of [...bad, `Bearer ${hosted.desk.key}x`]) {
      const response = await hosted.call("/v1/state", {
        method: "PUT",
        headers: authorization === undefined ? {} : { authorization },
        body: "{}",
      });
      expect(await response.text(), authorization).toBe('{"error":"bad_key"}');
      expect(response.status).toBe(401);
    }
    expect(hosted.woken).toEqual([]);
  });

  it("is refused over the size it says", async () => {
    const hosted = await makeHosted();
    const long = "x".repeat(WATCH_MAX_BYTES + 1);
    for (const method of ["PUT", "DELETE"]) {
      const response = await hosted.call("/v1/state", {
        method,
        headers: {
          authorization: `Bearer ${hosted.desk.key}`,
          "content-length": String(long.length),
        },
        body: long,
      });
      expect(response.status, method).toBe(413);
      expect(await response.text()).toBe('{"error":"too_large"}');
    }
    expect(hosted.woken).toEqual([]);
  });

  const from = { "cf-connecting-ip": "192.0.2.7" };

  it("is held to a rate for the rig whose key it carries", async () => {
    const hosted = await makeHosted();
    hosted.rate.limit.mockResolvedValue({ success: false });
    const response = await hosted.send(hosted.desk.key, state(), from);
    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("10");
    expect(await response.text()).toBe('{"error":"too_fast"}');
    expect(hosted.rate.limit).toHaveBeenCalledWith({ key: hosted.desk.record.rig });
    expect(hosted.woken).toEqual([]);
  });

  it("is held to a rate for its address where no rig has the key, and ends here", async () => {
    const hosted = await makeHosted();
    for (const key of ["nonsense", newRigKey()]) {
      const response = await hosted.send(key, state(), from);
      expect(await response.text()).toBe('{"error":"bad_key"}');
      expect(response.status).toBe(401);
      expect(hosted.rate.limit).toHaveBeenLastCalledWith({ key: "192.0.2.7" });
    }
    expect(hosted.woken).toEqual([]);
  });

  it("is taken from a rig behind an address that wrong keys have used up", async () => {
    const hosted = await makeHosted();
    countingRate(hosted);
    const answers = [];
    for (let i = 0; i < 90; i++) answers.push((await hosted.send("nonsense", {}, from)).status);
    expect(answers).toContain(429);
    expect((await hosted.send(hosted.desk.key, state(), from)).status).toBe(204);
    expect(hosted.woken).toHaveLength(1);
  });

  it("is taken from nobody, and wakes nothing, where the rigs cannot be read", async () => {
    const hosted = await makeHosted({ RIGS: "{" });
    const response = await hosted.send(hosted.desk.key, state());
    expect(await response.text()).toBe('{"error":"unavailable"}');
    expect(response.status).toBe(503);
    expect(hosted.rate.limit).toHaveBeenCalledTimes(1);
    expect(hosted.woken).toEqual([]);
  });

  for (const [name, limit] of [
    ["is missing", undefined],
    ["fails", { limit: vi.fn(async () => Promise.reject(new Error("no limiter"))) }],
  ] as const) {
    it(`is refused where the rate limit ${name}`, async () => {
      const hosted = await makeHosted({ STATE_RATE: limit } as never);
      const response = await hosted.send(hosted.desk.key, state());
      expect(response.status).toBe(503);
      expect(await response.text()).toBe('{"error":"unavailable"}');
      expect(hosted.woken).toEqual([]);
    });
  }

  it("says try later where the Durable Object fails", async () => {
    const hosted = await makeHosted();
    hosted.env.RELAY.get = () => ({ fetch: () => Promise.reject(new Error("reset: a secret")) });
    const response = await hosted.send(hosted.desk.key, state());
    expect(response.status).toBe(503);
    expect(await response.text()).toBe('{"error":"unavailable"}');
  });

  it("leaves a machine's pass at the front, and says and keeps nothing of it", async () => {
    const hosted = await makeHosted();
    const logged = vi.spyOn(console, "log");
    const pass = {
      "cf-access-client-id": "pass-id-canary.access",
      "cf-access-client-secret": "pass-secret-canary",
      "cf-access-jwt-assertion": "pass-jwt-canary",
      cookie: "CF_Authorization=pass-cookie-canary",
    };
    const sent = await answerOf(await hosted.send(hosted.desk.key, state(), pass));
    const wrong = await answerOf(await hosted.send("nonsense", state(), pass));
    expect(sent.status).toBe(204);
    for (const request of hosted.woken) {
      expect([...request.headers.keys()].sort()).toEqual([
        "authorization",
        "content-length",
        "content-type",
        "host",
        "taskville-reached",
      ]);
    }
    const kept = JSON.stringify([sent, wrong, [...hosted.storage.map], logged.mock.calls]);
    expect(kept).not.toContain("canary");
    logged.mockRestore();
  });
});

const onlineOf = async (hosted: Hosted) => {
  const reader = viewReader(await hosted.view());
  const view = await reader.view();
  await reader.cancel();
  return view.rigs[0]?.online;
};

/** A state whose body has not all arrived, saying its length or not. */
function upload(hosted: Hosted, said = true) {
  const text = JSON.stringify(state());
  const slow = slowBody(text);
  const response = hosted.call("/v1/state", {
    method: "PUT",
    headers: {
      authorization: `Bearer ${hosted.desk.key}`,
      ...(said && { "content-length": String(Buffer.byteLength(text)) }),
    },
    body: slow.body,
    duplex: "half",
  });
  return { ...slow, response };
}

describe("a body and a goodbye", () => {
  for (const said of [true, false]) {
    const length = said ? "said" : "not said";
    it(`never undoes a goodbye sent after it, its length ${length}`, async () => {
      const hosted = await makeHosted();
      const slow = upload(hosted, said);
      await Promise.race([slow.reading, slow.response]);
      expect((await hosted.bye(hosted.desk.key)).status).toBe(204);
      slow.finish();
      const response = await slow.response;
      expect(await onlineOf(hosted)).toBe(false);
      expect(response.status).toBe(said ? 204 : 411);
      expect(await response.text()).toBe(said ? "" : '{"error":"length_required"}');
      // What does not say its length never wakes the relay.
      expect(hosted.woken.filter((r) => r.method === "PUT")).toHaveLength(said ? 1 : 0);
    });
  }

  it("is neither read nor passed on where it is the goodbye's", async () => {
    const hosted = await makeHosted();
    await hosted.send(hosted.desk.key, state());
    let pulled = 0;
    const endless = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          pulled++;
          controller.enqueue(new Uint8Array(1024));
        },
      },
      { highWaterMark: 0 },
    );
    const response = await hosted.call("/v1/state", {
      method: "DELETE",
      headers: { authorization: `Bearer ${hosted.desk.key}` },
      body: endless,
      duplex: "half",
    });
    expect(response.status).toBe(204);
    expect(pulled).toBe(0);
    expect(await onlineOf(hosted)).toBe(false);
  });
});

describe("a state and a goodbye, in the order they reached the front", () => {
  beforeEach(() => void vi.useFakeTimers({ toFake: ["Date"] }));
  afterEach(() => void vi.useRealTimers());
  const later = (ms: number) => vi.setSystemTime(Date.now() + ms);

  it("leaves the rig off where the state was held up and the goodbye passed it", async () => {
    const hosted = await makeHosted();
    const limiter = holdFirst(hosted);
    const late = hosted.send(hosted.desk.key, state());
    await limiter.held;
    // The publisher gives a state this long before it says goodbye.
    later(1_000);
    expect((await hosted.bye(hosted.desk.key)).status).toBe(204);
    limiter.release();
    expect((await late).status).toBe(204);
    expect(await onlineOf(hosted)).toBe(false);
  });

  it("leaves the rig on where the goodbye was held up and a new state passed it", async () => {
    const hosted = await makeHosted();
    await hosted.send(hosted.desk.key, state());
    const limiter = holdFirst(hosted);
    const late = hosted.bye(hosted.desk.key);
    await limiter.held;
    later(1_000);
    expect((await hosted.send(hosted.desk.key, state())).status).toBe(204);
    limiter.release();
    expect((await late).status).toBe(204);
    expect(await onlineOf(hosted)).toBe(true);
  });

  it("shows a state sent right after a goodbye at once", async () => {
    const hosted = await makeHosted();
    await hosted.send(hosted.desk.key, state());
    await hosted.bye(hosted.desk.key);
    later(1);
    await hosted.send(hosted.desk.key, state());
    expect(await onlineOf(hosted)).toBe(true);
  });

  it("counts the goodbye after a state of the same millisecond", async () => {
    const hosted = await makeHosted();
    const limiter = holdFirst(hosted);
    const late = hosted.send(hosted.desk.key, state());
    await limiter.held;
    await hosted.bye(hosted.desk.key);
    limiter.release();
    await late;
    expect(await onlineOf(hosted)).toBe(false);
  });

  it("takes that time from nobody but the front", async () => {
    const hosted = await makeHosted();
    await hosted.send(hosted.desk.key, state());
    await hosted.bye(hosted.desk.key);
    later(1_000);
    // A time that a client writes is written over, so this state is later than the goodbye.
    const claim = { "taskville-reached": "1" };
    expect((await hosted.send(hosted.desk.key, state(), claim)).status).toBe(204);
    expect(hosted.woken.at(-1)?.headers.get("taskville-reached")).toBe(String(Date.now()));
    expect(await onlineOf(hosted)).toBe(true);
  });

  it("is not read by the host on Node, which has no front", async () => {
    const made = await makeRelay();
    const key = await made.rigs.add("Desk");
    const headers = { authorization: `Bearer ${key}`, "taskville-reached": "9999999999999" };
    await made.call("/v1/state", { method: "DELETE", headers });
    await made.send(key, state());
    expect((await made.look()).rigs[0]?.online).toBe(true);
  });
});

describe("a goodbye and the rate", () => {
  beforeEach(() => void vi.useFakeTimers({ toFake: ["Date"] }));
  afterEach(() => void vi.useRealTimers());

  it("is not turned away because the states have used up the rig's rate", async () => {
    const hosted = await makeHosted();
    const counts = countingRate(hosted);
    for (let i = 0; i < 40; i++) {
      expect((await hosted.send(hosted.desk.key, state())).status).toBe(204);
      vi.setSystemTime(Date.now() + 250);
    }
    expect((await hosted.send(hosted.desk.key, state())).status).toBe(429);
    expect((await hosted.bye(hosted.desk.key)).status).toBe(204);
    expect(await onlineOf(hosted)).toBe(false);
    // And it spends nothing of theirs.
    expect(counts.get(hosted.desk.record.rig)).toBe(41);
    expect(counts.get(`${hosted.desk.record.rig}:goodbye`)).toBe(1);
  });

  it("is held to a rate of its own", async () => {
    const hosted = await makeHosted();
    hosted.rate.limit.mockResolvedValue({ success: false });
    expect((await hosted.bye(hosted.desk.key)).status).toBe(429);
    expect(hosted.rate.limit).toHaveBeenCalledWith({ key: `${hosted.desk.record.rig}:goodbye` });
    expect(hosted.woken).toEqual([]);
  });
});

describe("a body that stalls", () => {
  beforeEach(() => void vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }));
  afterEach(() => void vi.useRealTimers());

  it("is given up when Node's listener would, and the goodbye gets through", async () => {
    const hosted = await makeHosted();
    const both = [upload(hosted), upload(hosted)];
    await Promise.all(both.map((one) => one.reading));
    expect((await hosted.bye(hosted.desk.key)).status).toBe(429);
    await vi.advanceTimersByTimeAsync(9_999);
    expect((await hosted.bye(hosted.desk.key)).status).toBe(429);
    await vi.advanceTimersByTimeAsync(1);
    expect((await hosted.bye(hosted.desk.key)).status).toBe(204);
    for (const one of both) expect((await one.response).status).toBe(400);
    expect(await onlineOf(hosted)).toBe(false);
  });
});

describe("signed in", () => {
  it("shows the view, through the Durable Object", async () => {
    const hosted = await makeHosted();
    await hosted.send(hosted.desk.key, state());
    const reader = viewReader(await hosted.view());
    expect(await reader.view()).toEqual({
      rigs: [{ name: "Desk", online: true, state: state() }],
    });
    await reader.cancel();
  });

  it("hands the Durable Object the sign-in and nothing else of the browser's", async () => {
    const hosted = await makeHosted();
    const headers = { ...(await hosted.signed()), cookie: "CF_Authorization=x", origin: ORIGIN };
    const response = await hosted.call("/v1/view", { headers });
    expect([...(hosted.woken[0] as Request).headers.keys()].sort()).toEqual([
      "cf-access-jwt-assertion",
      "host",
      "origin",
    ]);
    await response.body?.cancel();
  });

  it("serves the page under its own policy, as it is built where it is live", async () => {
    const hosted = await makeHosted();
    const headers = await hosted.signed();
    for (const [path, body] of [
      ["/", PAGE],
      ["/assets/watch-abc123.js", SCRIPT],
    ] as const) {
      const response = await hosted.call(path, { headers });
      expect(await response.text(), path).toBe(body);
      expect(headersOf(response)).toMatchObject({
        "cache-control": "no-store",
        "content-security-policy": PAGE_CSP,
        "referrer-policy": "no-referrer",
        "strict-transport-security": "max-age=31536000",
        "x-content-type-options": "nosniff",
        "x-frame-options": "DENY",
        "cross-origin-resource-policy": "same-origin",
      });
      expect(response.headers.get("etag")).toBeNull();
    }
  });

  it("sends the headers that forbid on every other answer", async () => {
    const hosted = await makeHosted();
    const answers = [
      await hosted.call("/"),
      await hosted.call("http://elsewhere.example/"),
      await hosted.call("/nothing", { headers: await hosted.signed() }),
      await hosted.send(hosted.desk.key, state()),
      await hosted.send("nonsense", state()),
      await hosted.view(),
    ];
    for (const response of answers) {
      expect(headersOf(response)).toMatchObject({
        "cache-control": "no-store",
        "content-security-policy":
          "default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
        "referrer-policy": "no-referrer",
        "strict-transport-security": "max-age=31536000",
        "x-content-type-options": "nosniff",
      });
      expect(
        Object.keys(headersOf(response)).filter((n) => n.startsWith("access-control")),
      ).toEqual([]);
    }
    await answers.at(-1)?.body?.cancel();
  });

  it("asks the files with nothing of the browser's", async () => {
    const hosted = await makeHosted();
    const headers = { ...(await hosted.signed()), "if-none-match": '"one"', range: "bytes=0-1" };
    await hosted.call("/?x=1", { headers });
    const asked = hosted.assets.fetch.mock.calls[0]?.[0] as Request;
    expect(asked.url).toBe(`${ORIGIN}/index.html`);
    expect([...asked.headers]).toEqual([]);
  });

  it("has no sign-in while its settings are missing", async () => {
    for (const missing of ["ACCESS_TEAM_DOMAIN", "ACCESS_AUD", "ACCESS_ALLOWED_EMAILS"]) {
      const hosted = await makeHosted({ [missing]: "" });
      expect((await hosted.call("/", { headers: await hosted.signed() })).status, missing).toBe(
        403,
      );
    }
  });
});

describe("a view asked for from elsewhere", () => {
  const asked = async (hosted: Hosted, site?: string) =>
    hosted.call("/v1/view", {
      headers: {
        ...(await hosted.signed()),
        ...(site !== undefined && { "sec-fetch-site": site }),
      },
    });

  // A page elsewhere could open views with the owner's cookie and take every viewer's place.
  it("is refused as a stranger is, before the relay wakes", async () => {
    const hosted = await makeHosted();
    for (const site of ["cross-site", "same-site", "none", ""]) {
      const response = await asked(hosted, site);
      expect(await response.text(), site).toBe('{"error":"refused"}');
      expect(response.status).toBe(403);
    }
    expect(hosted.woken).toEqual([]);
  });

  it("is not one that the page's own origin asks for, or one that does not say", async () => {
    const hosted = await makeHosted();
    for (const site of ["same-origin", undefined]) {
      const response = await asked(hosted, site);
      expect(response.status, String(site)).toBe(200);
      await response.body?.cancel();
    }
  });
});

describe("the test mark", () => {
  const pageOf = async (bindings: Record<string, unknown>) => {
    const hosted = await makeHosted(bindings);
    return (await hosted.call("/", { headers: await hosted.signed() })).text();
  };
  const marked = (mark: string) => PAGE.replace("<html", `<html ${mark}`);

  it("is written on the test version, with its release", async () => {
    expect(await pageOf({ RELAY_STAGE: "test" })).toBe(
      marked(`data-stage="test" data-release="${RELEASE_ID}"`),
    );
  });

  it("is not on the live one", async () => {
    expect(await pageOf({ RELAY_STAGE: "live" })).toBe(PAGE);
  });

  it("is written where the stage is not said to be live", async () => {
    for (const stage of [undefined, "", "Live", "production"]) {
      expect(await pageOf({ RELAY_STAGE: stage }), String(stage)).toContain('data-stage="test"');
    }
  });

  it("carries only a release ID that is one", async () => {
    for (const id of [undefined, "", "0123456789ABCDEF", '"><script>', `${RELEASE_ID}0`]) {
      expect(await pageOf({ RELAY_STAGE: "test", RELEASE_ID: id }), String(id)).toBe(
        marked('data-stage="test"'),
      );
    }
  });
});

describe("the Worker's code", () => {
  const SRC = join(import.meta.dirname, "../../src/worker");
  const codeOf = (file: string) =>
    readFileSync(join(SRC, file), "utf8").replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, "");
  const files = readdirSync(SRC).filter((file) => file.endsWith(".ts"));

  it("uses nothing of Node's", () => {
    expect(files.length).toBeGreaterThan(2);
    for (const file of files) {
      expect(codeOf(file), file).not.toMatch(
        /from "node:|\.\.\/node\/|\bprocess\.|\bBuffer\b|\brequire\(|\beval\(|new Function|\bimport\(/,
      );
    }
  });

  it("asks one thing of anybody else, in one place: the sign-in's keys", () => {
    const calls = files.flatMap((file) =>
      [...codeOf(file).matchAll(/(?<![.\w])fetch\((?!request[:,)])/g)].map(() => file),
    );
    expect(calls).toEqual(["object.ts"]);
  });
});
