// The view: who may see it, what it says, and what a viewer who is slow or gone costs.

import { describe, expect, it } from "vitest";
import { sign } from "../../../deploy/staging/test/access-support.ts";
import { LIMITS } from "../src/limits.ts";
import {
  AUDIENCE,
  fakeClock,
  makeRelay,
  memoryRigs,
  OWNER,
  START,
  signInKey,
  state,
  TEAM,
  viewReader,
} from "./support.ts";

const SECOND = 1000;
const SIGNED_OUT = [401, '{"error":"signed_out"}'];
const NOT_ALLOWED = [403, '{"error":"not_allowed"}'];
const NOW = START / 1000;

const failure = async (response: Response) => [response.status, await response.text()];

describe("the sign-in", () => {
  const refused: [string, (made: Awaited<ReturnType<typeof makeRelay>>) => Promise<string>][] = [
    ["nothing", async () => ""],
    ["no token", async () => "not.a.jwt"],
    ["expired", (m) => m.signIn.token({ exp: NOW - 1 })],
    ["for another audience", (m) => m.signIn.token({ aud: ["another"] })],
    ["from another team", (m) => m.signIn.token({ iss: "https://other.cloudflareaccess.com" })],
    ["not yet good", (m) => m.signIn.token({ nbf: NOW + 600 })],
    ["without an address", (m) => m.signIn.token({ email: "" })],
    ["without an end", (m) => m.signIn.token({ exp: undefined })],
    [
      "signed by somebody else",
      async () => {
        const other = await crypto.subtle.generateKey(
          {
            name: "RSASSA-PKCS1-v1_5",
            modulusLength: 2048,
            publicExponent: new Uint8Array([1, 0, 1]),
            hash: "SHA-256",
          },
          true,
          ["sign", "verify"],
        );
        const claims = { iss: `https://${TEAM}`, aud: [AUDIENCE], email: OWNER, exp: NOW + 60 };
        return sign(other.privateKey, claims);
      },
    ],
  ];
  for (const [what, make] of refused) {
    it(`that is ${what} shows nothing`, async () => {
      const made = await makeRelay();
      expect(await failure(await made.open(await make(made)))).toEqual(SIGNED_OUT);
      expect(made.relay.viewers()).toBe(0);
    });
  }

  it("is read from the header Access sets, not from a cookie or the address", async () => {
    const { call, signIn } = await makeRelay();
    const token = await signIn.token();
    const response = await call(`/v1/view?jwt=${token}`, {
      headers: { cookie: `CF_Authorization=${token}`, authorization: `Bearer ${token}` },
    });
    expect(await failure(response)).toEqual(SIGNED_OUT);
  });

  it("cannot be replaced by a rig key", async () => {
    const { call, rigs } = await makeRelay();
    const key = await rigs.add("Desk");
    const headers = { authorization: `Bearer ${key}`, "cf-access-jwt-assertion": key };
    expect(await failure(await call("/v1/view", { headers }))).toEqual(SIGNED_OUT);
  });

  for (const [what, access] of [
    ["no team", { audience: AUDIENCE }],
    ["no audience", { teamDomain: TEAM }],
    ["neither", {}],
    ["an empty audience", { teamDomain: TEAM, audience: "" }],
  ] as const) {
    it(`lets nobody in when there is ${what} set`, async () => {
      const keys = await signInKey();
      const made = await makeRelay({ access: { ...access, fetch: keys.fetch } });
      expect(await failure(await made.open())).toEqual(SIGNED_OUT);
    });
  }
});

describe("who is allowed", () => {
  it("is a list, on top of a good sign-in", async () => {
    const { open, signIn, allowed } = await makeRelay();
    const other = await signIn.token({ email: "guest@example.invalid" });
    expect(await failure(await open(other))).toEqual(NOT_ALLOWED);
    allowed.push("Guest@Example.Invalid");
    expect((await open(other)).status).toBe(200);
  });

  it("is nobody while the list is empty", async () => {
    const { open, allowed } = await makeRelay();
    allowed.length = 0;
    expect(await failure(await open())).toEqual(NOT_ALLOWED);
    allowed.push("", " ");
    expect(await failure(await open())).toEqual(NOT_ALLOWED);
  });

  it("is looked at again while a stream is open", async () => {
    const { open, allowed, clock, relay } = await makeRelay();
    const reader = viewReader(await open());
    await reader.view();
    allowed.length = 0;
    await clock.advance(60 * SECOND);
    expect(await reader.poll()).toBe("end");
    expect(relay.viewers()).toBe(0);
  });
});

describe("an address", () => {
  const shown = async (email: string, list: string[]) => {
    const made = await makeRelay();
    made.allowed.length = 0;
    made.allowed.push(...list);
    return (await made.open(await made.signIn.token({ email }))).status;
  };

  it("has to be the whole of one on the list", async () => {
    for (const email of [
      "notowner@example.invalid",
      "owner@example.invalid.example",
      "wner@example.invalid",
      "owner@example.invali",
      "owner",
      "@example.invalid",
    ]) {
      expect(await shown(email, [OWNER]), email).toBe(403);
      expect(await shown(OWNER, [email]), email).toBe(403);
    }
  });

  it("is ASCII, in the token and in the list", async () => {
    // The Kelvin sign is a small k once it is lowered.
    const kelvin = "\u212Aate@example.invalid";
    const kate = "kate@example.invalid";
    expect(await shown(kelvin, [kate])).toBe(403);
    expect(await shown(kate, [kelvin])).toBe(403);
    expect(await shown(kelvin, [kelvin])).toBe(403);
    expect(await shown("kat\u00e9@example.invalid", ["kat\u00e9@example.invalid"])).toBe(403);
    expect(await shown(kate, [` ${kate.toUpperCase()} `])).toBe(200);
  });
});

describe("two sign-ins on one request", () => {
  it("are none, whichever comes first", async () => {
    const { call, signIn, relay } = await makeRelay();
    const good = await signIn.token();
    for (const pair of [
      [good, "not.a.jwt"],
      ["not.a.jwt", good],
      [good, good],
    ]) {
      const headers = new Headers();
      for (const token of pair) headers.append("cf-access-jwt-assertion", token);
      expect(await failure(await call("/v1/view", { headers }))).toEqual(SIGNED_OUT);
    }
    expect(relay.viewers()).toBe(0);
  });
});

describe("a view stream", () => {
  it("ends after ten minutes, however long the sign-in still holds", async () => {
    const { open, signIn, clock, relay, send, rigs } = await makeRelay();
    const token = await signIn.token({ exp: NOW + 24 * 3600 });
    const reader = viewReader(await open(token));
    await reader.view();
    await clock.advance(10 * 60 * SECOND - SECOND);
    expect(await reader.poll()).toBe(": keep-alive");
    expect(relay.viewers()).toBe(1);
    // Also between two looks: nothing is sent once the time is over.
    clock.set(START + 10 * 60 * SECOND);
    await send(await rigs.add("Desk"), state());
    expect(await reader.poll()).toBe("end");
    expect(relay.viewers()).toBe(0);
    // The page comes back through the sign-in.
    expect((await open(token)).status).toBe(200);
  });

  it("ends when the sign-in's time is over", async () => {
    const { open, signIn, clock, relay } = await makeRelay();
    const reader = viewReader(await open(await signIn.token({ exp: NOW + 30 })));
    await reader.view();
    await clock.advance(29 * SECOND);
    expect(await reader.poll()).toBe(": keep-alive");
    expect(await reader.poll()).toBeUndefined();
    expect(relay.viewers()).toBe(1);
    await clock.advance(SECOND);
    expect(await reader.poll()).toBe("end");
    expect(relay.viewers()).toBe(0);
  });

  it("sends nothing after that time, also before the next look", async () => {
    const { open, signIn, clock, send, rigs } = await makeRelay();
    const key = await rigs.add("Desk");
    const reader = viewReader(await open(await signIn.token({ exp: NOW + 30 })));
    await reader.view();
    expect(await reader.poll()).toBeUndefined();
    clock.set(START + 30 * SECOND);
    await send(key, state());
    expect(await reader.poll()).toBe("end");
  });

  it("shows every rig, the ones never heard without a time", async () => {
    const { rigs, look } = await makeRelay();
    await rigs.add("Desk");
    await rigs.add("Attic");
    expect(await look()).toEqual({
      rigs: [
        { name: "Desk", online: false },
        { name: "Attic", online: false },
      ],
    });
  });

  it("sends a new view when something changed and not otherwise", async () => {
    const { open, send, rigs, clock } = await makeRelay();
    const key = await rigs.add("Desk");
    const reader = viewReader(await open());
    await reader.view();
    await send(key, state("Lantern Shoal"));
    expect((await reader.view()).rigs[0]?.online).toBe(true);
    await send(key, state("Lantern Shoal"));
    await clock.advance(SECOND);
    expect(await reader.poll()).toBeUndefined();
    await send(key, state("Copper Reef"));
    expect(await reader.view()).toEqual({
      rigs: [{ name: "Desk", online: true, state: state("Copper Reef") }],
    });
    expect(await reader.poll()).toBeUndefined();
  });

  it("is kept open by a comment every 15 seconds", async () => {
    const { open, clock } = await makeRelay();
    const reader = viewReader(await open());
    await reader.view();
    for (let i = 0; i < 3; i++) {
      await clock.advance(LIMITS.commentMs - SECOND);
      expect(await reader.poll()).toBeUndefined();
      await clock.advance(SECOND);
      expect(await reader.poll()).toBe(": keep-alive");
    }
  });
});

describe("a silent rig", () => {
  it("is offline after 45 seconds by the relay's clock, and its state is gone", async () => {
    const { open, send, rigs, clock, look } = await makeRelay();
    const key = await rigs.add("Desk");
    const other = await rigs.add("Attic");
    await send(key, state());
    const reader = viewReader(await open());
    await reader.view();
    await clock.advance(30 * SECOND);
    await send(other, state("Copper Reef"));
    await reader.view();
    await clock.advance(14 * SECOND);
    expect((await look()).rigs[0]?.online).toBe(true);
    await clock.advance(SECOND);
    const after = {
      rigs: [
        { name: "Desk", online: false, lastHeard: "2026-12-27T12:00:00Z" },
        { name: "Attic", online: true, state: state("Copper Reef") },
      ],
    };
    expect(await reader.view()).toEqual(after);
    // The state is not merely left out: turning the clock back does not bring it back.
    clock.set(START);
    expect((await look()).rigs[0]?.online).toBe(false);
  });

  it("is offline on time also between two looks", async () => {
    const { send, rigs, clock, look } = await makeRelay();
    await send(await rigs.add("Desk"), state());
    clock.set(START + LIMITS.silentMs - 1);
    expect((await look()).rigs[0]?.online).toBe(true);
    clock.set(START + LIMITS.silentMs);
    expect((await look()).rigs[0]?.online).toBe(false);
  });

  it("comes back with its next state", async () => {
    const { send, rigs, clock, look } = await makeRelay();
    const key = await rigs.add("Desk");
    await send(key, state());
    await clock.advance(LIMITS.silentMs);
    await send(key, state());
    expect((await look()).rigs[0]?.online).toBe(true);
  });
});

describe("after a restart", () => {
  it("every rig is there, offline until it is heard", async () => {
    const rigs = memoryRigs();
    const clock = fakeClock();
    const before = await makeRelay({ rigs, clock });
    const key = await rigs.add("Desk");
    await rigs.add("Attic");
    await before.send(key, state());
    await before.relay.close();

    const after = await makeRelay({ rigs, clock });
    await clock.advance(SECOND);
    expect(await after.look()).toEqual({
      rigs: [
        { name: "Desk", online: false, lastHeard: "2026-12-27T12:00:00Z" },
        { name: "Attic", online: false },
      ],
    });
    await after.send(key, state());
    expect((await after.look()).rigs[0]?.online).toBe(true);
  });

  it("closing ends the open streams", async () => {
    const { open, relay } = await makeRelay();
    const reader = viewReader(await open());
    await reader.view();
    expect(await reader.poll()).toBeUndefined();
    await relay.close();
    expect(await reader.poll()).toBe("end");
    expect(relay.viewers()).toBe(0);
  });
});

describe("a slow viewer", () => {
  it("gets the newest view and holds nobody else up", async () => {
    const { open, send, rigs, clock } = await makeRelay();
    const key = await rigs.add("Desk");
    const slow = viewReader(await open());
    const quick = viewReader(await open());
    await slow.view();
    await quick.view();
    for (let i = 0; i < 15; i++) {
      await send(key, state(`Project ${i}`));
      expect((await quick.view()).rigs[0]).toMatchObject({ state: state(`Project ${i}`) });
    }
    await clock.advance(LIMITS.commentMs * 2);
    await send(key, state("Newest"));
    // Everything it missed is gone: one view, the newest, and at most one comment.
    expect((await slow.view()).rigs[0]).toMatchObject({ state: state("Newest") });
    expect(await slow.poll()).toBe(": keep-alive");
    expect(await slow.poll()).toBeUndefined();
  });

  it("makes no view until it asks for one", async () => {
    const { open, send, rigs } = await makeRelay();
    const key = await rigs.add("Desk");
    await open();
    rigs.list.mockClear();
    for (let i = 0; i < 5; i++) await send(key, state(`Project ${i}`));
    // Two reads for each send: the key before the body and again after it.
    expect(rigs.list).toHaveBeenCalledTimes(10);
  });
});

describe("viewers", () => {
  it("are bounded, and a place is free again when one leaves", async () => {
    const { open, relay } = await makeRelay();
    const streams: Response[] = [];
    for (let i = 0; i < LIMITS.viewers; i++) streams.push(await open());
    const refused = await open();
    expect(refused.headers.get("retry-after")).toBe("15");
    expect(await failure(refused)).toEqual([429, '{"error":"too_many"}']);
    expect(relay.viewers()).toBe(LIMITS.viewers);

    await streams[0]?.body?.cancel();
    expect(relay.viewers()).toBe(LIMITS.viewers - 1);
    expect((await open()).status).toBe(200);
  });

  it("who abort their request leave their place", async () => {
    const { open, relay } = await makeRelay();
    const gone = new AbortController();
    const response = await open(undefined, { signal: gone.signal });
    const reader = viewReader(response);
    await reader.view();
    gone.abort();
    expect(relay.viewers()).toBe(0);
    expect(await reader.poll()).toBe("end");
  });

  it("who left while their sign-in was checked take no place", async () => {
    const { open, relay } = await makeRelay();
    const gone = new AbortController();
    gone.abort();
    await open(undefined, { signal: gone.signal });
    expect(relay.viewers()).toBe(0);
  });

  it("who are not let in take no place", async () => {
    const { open, call, relay, allowed } = await makeRelay();
    allowed.length = 0;
    for (let i = 0; i < LIMITS.viewers + 1; i++) await open();
    for (let i = 0; i < LIMITS.viewers + 1; i++) await call("/v1/view", { method: "HEAD" });
    expect(relay.viewers()).toBe(0);
  });
});
