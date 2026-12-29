// The Durable Object: it holds the relay, checks for itself what it can, takes the rigs from one
// secret, keeps only when each was last heard, and runs its tick only while something waits on it.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LIMITS } from "../../src/limits.ts";
import type { Env } from "../../src/worker/env.ts";
import { WatchRelay } from "../../src/worker/object.ts";
import { signInKey, state, viewReader } from "../support.ts";
import {
  AUDIENCE,
  fakeStorage,
  HOST,
  ORIGIN,
  OWNER,
  rig,
  secretOf,
  TEAM,
  type TestRig,
} from "./support.ts";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
  vi.setSystemTime(new Date("2026-12-28T12:00:00Z"));
});
afterEach(() => vi.useRealTimers());

const later = (ms: number) => vi.advanceTimersByTimeAsync(ms);

async function makeObject(secret?: (rigs: TestRig[]) => string | undefined) {
  const signIn = await signInKey();
  const desk = await rig("Desk");
  const laptop = await rig("Laptop");
  const storage = fakeStorage();
  const env = {
    RELAY_HOST: HOST,
    ACCESS_TEAM_DOMAIN: TEAM,
    ACCESS_AUD: AUDIENCE,
    ACCESS_ALLOWED_EMAILS: ` ${OWNER} ,guest@example.invalid`,
    RIGS: secret === undefined ? secretOf(desk, laptop) : secret([desk, laptop]),
  } as Env;
  let object = new WatchRelay({ storage }, env, signIn.fetch);

  const call = (path: string, init: RequestInit = {}) => {
    const headers = new Headers(init.headers);
    if (!headers.has("host")) headers.set("host", HOST);
    const address = path.includes("://") ? path : `${ORIGIN}${path}`;
    return object.fetch(new Request(address, { ...init, headers }));
  };
  const send = (key: string) =>
    call("/v1/state", {
      method: "PUT",
      headers: { authorization: `Bearer ${key}` },
      body: JSON.stringify(state()),
    });
  const bye = (key: string) =>
    call("/v1/state", { method: "DELETE", headers: { authorization: `Bearer ${key}` } });
  const open = async (claims: Record<string, unknown> = {}) =>
    call("/v1/view", {
      headers: { "cf-access-jwt-assertion": await signIn.token(claims, Date.now()) },
    });
  const look = async () => {
    const reader = viewReader(await open());
    const view = await reader.view();
    await reader.cancel();
    return view;
  };
  const restart = () => {
    object = new WatchRelay({ storage }, env, signIn.fetch);
  };
  return { env, storage, desk, laptop, call, send, bye, open, look, restart };
}

describe("it checks again itself", () => {
  it("its address", async () => {
    const hosted = await makeObject();
    for (const address of [`http://${HOST}/v1/view`, "https://other.example/v1/view"]) {
      const response = await hosted.call(address);
      expect(await response.text(), address).toBe('{"error":"forbidden_host"}');
    }
    const lying = await hosted.call("/v1/view", { headers: { host: "other.example" } });
    expect(lying.status).toBe(403);
    const elsewhere = await hosted.call("/v1/view", {
      headers: { origin: "https://other.example" },
    });
    expect(await elsewhere.text()).toBe('{"error":"forbidden_origin"}');
  });

  it("the key and the sign-in", async () => {
    const hosted = await makeObject();
    expect((await hosted.send("tvw_wrong")).status).toBe(401);
    expect((await hosted.call("/v1/view")).status).toBe(401);
    expect((await hosted.open({ aud: ["another"] })).status).toBe(401);
    expect((await hosted.open({ email: "other@example.invalid" })).status).toBe(403);
    expect((await hosted.open({ email: undefined, common_name: "rig.access" })).status).toBe(401);
  });

  it("takes each address of the list", async () => {
    const hosted = await makeObject();
    for (const email of [OWNER, "Guest@Example.invalid"]) {
      const response = await hosted.open({ email });
      expect(response.status, email).toBe(200);
      await response.body?.cancel();
    }
  });

  it("has no route for anything else", async () => {
    const hosted = await makeObject();
    for (const path of ["/", "/v1/rigs", "/v1/allowed"]) {
      for (const method of ["GET", "POST", "PUT"]) {
        expect((await hosted.call(path, { method })).status, `${method} ${path}`).toBe(404);
      }
    }
  });
});

describe("the rigs of the secret", () => {
  it("are taken and shown, offline until heard", async () => {
    const hosted = await makeObject();
    expect((await hosted.look()).rigs).toEqual([
      { name: "Desk", online: false },
      { name: "Laptop", online: false },
    ]);
  });

  const record = (one: TestRig, more: object = {}) => ({ ...one.record, ...more });
  const unreadable: [string, (rigs: TestRig[]) => string | undefined][] = [
    ["missing", () => undefined],
    ["empty", () => ""],
    ["not JSON", () => "{"],
    ["a list alone", ([a]) => JSON.stringify([record(a as TestRig)])],
    ["a field more", ([a]) => JSON.stringify({ rigs: [record(a as TestRig)], allowed: [] })],
    ["a key in a rig", ([a]) => JSON.stringify({ rigs: [record(a as TestRig, { key: a?.key })] })],
    ["a short digest", ([a]) => JSON.stringify({ rigs: [record(a as TestRig, { sha256: "ab" })] })],
    [
      "a name with a break",
      ([a]) => JSON.stringify({ rigs: [record(a as TestRig, { name: "a\nb" })] }),
    ],
    [
      "one ID twice",
      ([a, b]) =>
        JSON.stringify({
          rigs: [record(a as TestRig), record(b as TestRig, { rig: a?.record.rig })],
        }),
    ],
    [
      "one key twice",
      ([a, b]) =>
        JSON.stringify({
          rigs: [record(a as TestRig), record(b as TestRig, { sha256: a?.record.sha256 })],
        }),
    ],
    [
      "more rigs than there may be",
      ([a]) =>
        JSON.stringify({
          rigs: Array.from({ length: LIMITS.rigs + 1 }, (_, i) =>
            record(a as TestRig, {
              rig: i.toString(16).padStart(16, "0"),
              sha256: i.toString(16).padStart(64, "0"),
            }),
          ),
        }),
    ],
  ];
  for (const [name, secret] of unreadable) {
    it(`take and show nobody where it is ${name}`, async () => {
      const hosted = await makeObject(secret);
      const sent = await hosted.send(hosted.desk.key);
      expect(sent.status).toBe(503);
      expect(await sent.text()).toBe('{"error":"unavailable"}');
      expect(await hosted.look()).toEqual({ rigs: [] });
      expect([...hosted.storage.map]).toEqual([]);
    });
  }
});

describe("what is stored", () => {
  it("is when each rig was last heard, and nothing else", async () => {
    const hosted = await makeObject();
    await hosted.send(hosted.desk.key);
    expect([...hosted.storage.map]).toEqual([
      [`heard:${hosted.desk.record.rig}`, "2026-12-28T12:00:00Z"],
    ]);
  });

  it("is what a restarted relay says of a rig not heard again", async () => {
    const hosted = await makeObject();
    await hosted.send(hosted.desk.key);
    hosted.restart();
    expect((await hosted.look()).rigs[0]).toEqual({
      name: "Desk",
      online: false,
      lastHeard: "2026-12-28T12:00:00Z",
    });
  });

  it("goes with a rig that is no longer in the secret", async () => {
    const hosted = await makeObject();
    await hosted.send(hosted.desk.key);
    await hosted.send(hosted.laptop.key);
    hosted.env.RIGS = secretOf(hosted.laptop);
    hosted.restart();
    expect((await hosted.send(hosted.desk.key)).status).toBe(401);
    expect((await hosted.look()).rigs.map((r) => r.name)).toEqual(["Laptop"]);
    expect([...hosted.storage.map.keys()]).toEqual([`heard:${hosted.laptop.record.rig}`]);
  });

  it("stays while the secret cannot be read", async () => {
    const hosted = await makeObject();
    await hosted.send(hosted.desk.key);
    hosted.env.RIGS = "{";
    hosted.restart();
    await hosted.look();
    expect([...hosted.storage.map.keys()]).toEqual([`heard:${hosted.desk.record.rig}`]);
  });
});

describe("what a rig can make it write", () => {
  it("is nothing where it says goodbye while off", async () => {
    const hosted = await makeObject();
    for (let i = 0; i < 12; i++) {
      expect((await hosted.bye(hosted.desk.key)).status).toBe(204);
      await later(1_000);
    }
    expect(hosted.storage.put).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  // Each write counts against a daily limit of the whole account.
  it("is one write in 10 seconds however it comes and goes, the last word included", async () => {
    const hosted = await makeObject();
    for (let i = 0; i < 8; i++) {
      await hosted.send(hosted.desk.key);
      await later(500);
      expect((await hosted.bye(hosted.desk.key)).status).toBe(204);
      await later(500);
    }
    expect(hosted.storage.put).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(1);
    await later(LIMITS.savedMs);
    expect(hosted.storage.put).toHaveBeenCalledTimes(2);
    expect(hosted.storage.map.get(`heard:${hosted.desk.record.rig}`)).toBe("2026-12-28T12:00:07Z");
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("the tick", () => {
  const running = () => vi.getTimerCount();

  it("does not run while nobody looks and no rig is on", async () => {
    const hosted = await makeObject();
    expect(running()).toBe(0);
    await hosted.call("/v1/view");
    await hosted.send("tvw_wrong");
    expect(running()).toBe(0);
  });

  it("runs while a rig is on, notices its silence and stops", async () => {
    const hosted = await makeObject();
    await hosted.send(hosted.desk.key);
    await later(20_000);
    await hosted.send(hosted.desk.key);
    expect(running()).toBe(1);
    await later(LIMITS.silentMs + LIMITS.tickMs);
    expect(running()).toBe(0);
    expect(hosted.storage.map.get(`heard:${hosted.desk.record.rig}`)).toBe("2026-12-28T12:00:20Z");
    expect((await hosted.look()).rigs[0]).toMatchObject({ name: "Desk", online: false });
  });

  it("stops after a goodbye that is written", async () => {
    const hosted = await makeObject();
    await hosted.send(hosted.desk.key);
    await later(LIMITS.savedMs);
    await hosted.bye(hosted.desk.key);
    await later(LIMITS.tickMs);
    expect(running()).toBe(0);
  });

  it("runs while somebody looks, and keeps the stream open", async () => {
    const hosted = await makeObject();
    const reader = viewReader(await hosted.open());
    await reader.view();
    expect(running()).toBe(1);
    await later(LIMITS.commentMs + LIMITS.tickMs);
    expect(await reader.poll()).toBe(": keep-alive");
    await reader.cancel();
    await later(LIMITS.tickMs);
    expect(running()).toBe(0);
  });

  it("ends a view after its time and stops", async () => {
    const hosted = await makeObject();
    const reader = viewReader(await hosted.open({ exp: Math.floor(Date.now() / 1000) + 30 }));
    await reader.view();
    await later(31_000);
    let frame = await reader.poll();
    while (frame?.startsWith(":")) frame = await reader.poll();
    expect(frame).toBe("end");
    expect(running()).toBe(0);
  });

  it("goes on until a 'last heard' that could not be saved is saved", async () => {
    const hosted = await makeObject();
    await hosted.send(hosted.desk.key);
    await later(LIMITS.savedMs);
    hosted.storage.put.mockRejectedValueOnce(new Error("no storage"));
    await hosted.bye(hosted.desk.key);
    expect(running()).toBe(1);
    await later(LIMITS.savedMs + LIMITS.tickMs);
    expect(running()).toBe(0);
    hosted.restart();
    expect((await hosted.look()).rigs[0]).toMatchObject({ lastHeard: "2026-12-28T12:00:10Z" });
  });

  it("starts again when a rig comes back", async () => {
    const hosted = await makeObject();
    await hosted.send(hosted.desk.key);
    await later(LIMITS.silentMs + LIMITS.tickMs);
    await hosted.send(hosted.desk.key);
    expect(running()).toBe(1);
  });
});
