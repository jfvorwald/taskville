// What a rig's publisher can do: write its own state, say goodbye, and nothing else.

import { WATCH_MAX_BYTES } from "@taskville/protocol";
import { describe, expect, it } from "vitest";
import { LIMITS } from "../src/limits.ts";
import { HOST, makeRelay, ORIGIN, START, state, viewReader } from "./support.ts";

const SECOND = 1000;

async function desk() {
  const made = await makeRelay();
  const key = await made.rigs.add("Desk");
  return { ...made, key };
}

/** A body whose end waits until `finish` is called. `reading` says the relay is waiting for it. */
function slowBody(text: string) {
  let finish = () => {};
  const done = new Promise<void>((resolve) => {
    finish = resolve;
  });
  let waiting = () => {};
  const reading = new Promise<void>((resolve) => {
    waiting = resolve;
  });
  let sent = false;
  const body = new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        if (!sent) {
          sent = true;
          controller.enqueue(new TextEncoder().encode(text));
          return;
        }
        waiting();
        await done;
        controller.close();
      },
    },
    { highWaterMark: 0 },
  );
  return { body, finish, reading };
}

const failure = async (response: Response) => [response.status, await response.text()];
const BAD_KEY = [401, '{"error":"bad_key"}'];
const BAD_STATE = [400, '{"error":"bad_state"}'];
const TOO_LARGE = [413, '{"error":"too_large"}'];

describe("a state", () => {
  it("is taken with 204 and shown", async () => {
    const { key, send, look } = await desk();
    const response = await send(key, state());
    expect(response.status).toBe(204);
    expect(await response.text()).toBe("");
    expect(await look()).toEqual({ rigs: [{ name: "Desk", online: true, state: state() }] });
  });

  it("may name a request without a time, and a kind nobody recorded", async () => {
    const { key, send, look } = await desk();
    const asked = state();
    asked.projects[0]?.agents.push({
      id: "00000000000000aa",
      kind: "unknown",
      activity: "needs_you",
    });
    expect((await send(key, asked)).status).toBe(204);
    expect(await look()).toEqual({ rigs: [{ name: "Desk", online: true, state: asked }] });
  });

  it("is passed on as parsed, never as sent", async () => {
    const { key, send, open } = await desk();
    const sent = `  { "projects" : [], "sessionName": "First", "sessionName": "Session" }\n`;
    expect((await send(key, sent)).status).toBe(204);
    const reader = viewReader(await open());
    expect(await reader.poll()).toBe(
      'event: view\ndata: {"rigs":[{"name":"Desk","online":true,"state":{"sessionName":"Session","projects":[]}}]}',
    );
  });

  const refused: [string, string | Uint8Array<ArrayBuffer>][] = [
    ["not JSON", "{"],
    ["empty", ""],
    ["no object", "[]"],
    ["not UTF-8", new Uint8Array([0x22, 0xff, 0x22])],
    ["an unknown field", JSON.stringify({ ...state(), path: "/home/secret-folder" })],
    ["a name of its own", JSON.stringify({ ...state(), name: "Attic" })],
    ["a field named __proto__", `{"sessionName":"S","projects":[],"__proto__":{"a":1}}`],
    [
      "an unknown field deep inside",
      JSON.stringify(state()).replace('"kind"', '"prompt":"secret","kind"'),
    ],
    ["a name that hides", JSON.stringify(state("a\u202eb"))],
    ["a very deep value", `{"sessionName":${"[".repeat(30_000)}${"]".repeat(30_000)}}`],
  ];
  for (const [what, body] of refused) {
    it(`is refused when it is ${what}, with a code and nothing else`, async () => {
      const { key, send, look } = await desk();
      await send(key, state());
      const response = await send(key, "", { body });
      expect(await failure(response)).toEqual(BAD_STATE);
      expect(await look()).toEqual({ rigs: [{ name: "Desk", online: true, state: state() }] });
    });
  }
});

describe("a body", () => {
  const padded = (length: number) => JSON.stringify(state()).padEnd(length, " ");

  it("may be as long as the contract allows and not a byte longer", async () => {
    const { key, send } = await desk();
    expect((await send(key, padded(WATCH_MAX_BYTES))).status).toBe(204);
    expect(await failure(await send(key, padded(WATCH_MAX_BYTES + 1)))).toEqual(TOO_LARGE);
  });

  it("is counted in bytes, not characters", async () => {
    const { key, send } = await desk();
    expect(await failure(await send(key, "\u00e9".repeat(WATCH_MAX_BYTES / 2 + 1)))).toEqual(
      TOO_LARGE,
    );
  });

  it("that says it is too long is not read", async () => {
    const { key, call } = await desk();
    let pulled = 0;
    const body = new ReadableStream<Uint8Array>(
      { pull: () => void pulled++ },
      { highWaterMark: 0 },
    );
    const response = await call("/v1/state", {
      method: "PUT",
      headers: { authorization: `Bearer ${key}`, "content-length": String(WATCH_MAX_BYTES + 1) },
      body,
      duplex: "half",
    });
    expect(await failure(response)).toEqual(TOO_LARGE);
    expect(pulled).toBe(0);
  });

  it("that says nothing is refused while it is read, not after", async () => {
    const { key, send } = await desk();
    let pulled = 0;
    let cancelled = false;
    // It never ends, so only a reader that counts as it goes can answer.
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled++;
        controller.enqueue(new Uint8Array(1024).fill(32));
      },
      cancel() {
        cancelled = true;
      },
    });
    expect(await failure(await send(key, "", { body, duplex: "half" }))).toEqual(TOO_LARGE);
    expect(pulled).toBeLessThan(70);
    expect(cancelled).toBe(true);
  });

  it("is not read before the key is checked", async () => {
    const { send } = await desk();
    let pulled = 0;
    const body = new ReadableStream<Uint8Array>(
      { pull: () => void pulled++ },
      { highWaterMark: 0 },
    );
    expect(await failure(await send("tvw_wrong", "", { body, duplex: "half" }))).toEqual(BAD_KEY);
    expect(pulled).toBe(0);
  });
});

describe("a rig key", () => {
  it("that is missing, wrong, or cancelled gets the same answer", async () => {
    const { key, send, call, rigs, signIn } = await desk();
    const body = JSON.stringify(state());
    const flipped = `${key.slice(0, -1)}${key.endsWith("A") ? "B" : "A"}`;
    const wrong: Record<string, string>[] = [
      {},
      { authorization: `Bearer ${flipped}` },
      { authorization: `Bearer ${key}x` },
      { authorization: `Bearer ${rigs.all()[0]?.sha256}` },
      { authorization: `Basic ${key}` },
      { authorization: key },
      { cookie: `key=${key}; Authorization=Bearer ${key}` },
      // A sign-in is no key.
      { "cf-access-jwt-assertion": await signIn.token() },
      { authorization: `Bearer ${await signIn.token()}` },
    ];
    const answers: string[] = [];
    for (const headers of wrong) {
      for (const method of ["PUT", "DELETE"]) {
        const response = await call(`/v1/state?key=${key}`, { method, headers, body });
        expect(response.status).toBe(401);
        answers.push(JSON.stringify([...response.headers, await response.text()]));
      }
    }
    rigs.cancel("Desk");
    const cancelled = await send(key, body);
    expect(cancelled.status).toBe(401);
    answers.push(JSON.stringify([...cancelled.headers, await cancelled.text()]));
    expect(new Set(answers).size).toBe(1);
    expect(rigs.heard).not.toHaveBeenCalled();
  });

  it("ends the rig's access and its place in the view as soon as it is cancelled", async () => {
    const { key, send, bye, rigs, open, clock } = await desk();
    await send(key, state());
    const reader = viewReader(await open());
    expect((await reader.view()).rigs).toHaveLength(1);
    rigs.cancel("Desk");
    expect(await failure(await send(key, state()))).toEqual(BAD_KEY);
    expect(await failure(await bye(key))).toEqual(BAD_KEY);
    await clock.advance(SECOND);
    expect(await reader.view()).toEqual({ rigs: [] });
  });

  it("that is cancelled leaves nothing of its rig in memory, also when nobody watches", async () => {
    const { key, send, rigs, look, clock, relay } = await desk();
    await send(key, state());
    const record = { ...(rigs.all()[0] as NonNullable<ReturnType<typeof rigs.all>[0]>) };
    delete record.lastHeard;
    rigs.cancel("Desk");
    expect(relay.viewers()).toBe(0);
    await clock.advance(SECOND);
    rigs.restore(record);
    expect(await look()).toEqual({ rigs: [{ name: "Desk", online: false }] });
  });

  it("that is cancelled while its body arrives stores nothing", async () => {
    const { key, send, rigs, look } = await desk();
    const { body, finish, reading } = slowBody(JSON.stringify(state()));
    const response = send(key, "", { body, duplex: "half" });
    await reading;
    rigs.cancel("Desk");
    finish();
    expect(await failure(await response)).toEqual(BAD_KEY);
    expect(await look()).toEqual({ rigs: [] });
  });

  it("writes its own rig and no other", async () => {
    const { key, send, bye, rigs, look } = await desk();
    const other = await rigs.add("Attic");
    await send(key, state("Lantern Shoal"));
    await send(other, state("Copper Reef"));
    await send(key, state("Amber Quay"));
    await send(key, { ...state(), name: "Attic" });
    expect((await look()).rigs).toEqual([
      { name: "Desk", online: true, state: state("Amber Quay") },
      { name: "Attic", online: true, state: state("Copper Reef") },
    ]);
    await bye(key);
    expect((await look()).rigs).toEqual([
      { name: "Desk", online: false, lastHeard: "2026-12-27T12:00:00Z" },
      { name: "Attic", online: true, state: state("Copper Reef") },
    ]);
  });
});

describe("goodbye", () => {
  it("has the same bound on its body as a state", async () => {
    const { key, send, call, look } = await desk();
    await send(key, state());
    const headers = { authorization: `Bearer ${key}` };
    const long = " ".repeat(WATCH_MAX_BYTES + 1);
    const goodbye = await call("/v1/state", { method: "DELETE", headers, body: long });
    expect(await failure(goodbye)).toEqual(TOO_LARGE);
    const endless = new ReadableStream<Uint8Array>({
      pull: (controller) => controller.enqueue(new Uint8Array(1024)),
    });
    const second = await send(key, "", { method: "DELETE", body: endless, duplex: "half" });
    expect(await failure(second)).toEqual(TOO_LARGE);
    expect((await look()).rigs[0]?.online).toBe(true);
    // Within the bound, whatever it holds is dropped.
    const said = await call("/v1/state", { method: "DELETE", headers, body: "goodbye" });
    expect(said.status).toBe(204);
    expect((await look()).rigs[0]?.online).toBe(false);
  });

  it("makes the rig offline at once", async () => {
    const { key, send, bye, open, clock, rigs } = await desk();
    await send(key, state());
    const reader = viewReader(await open());
    await reader.view();
    await clock.advance(2 * SECOND);
    const response = await bye(key);
    expect(response.status).toBe(204);
    expect(await reader.view()).toEqual({
      rigs: [{ name: "Desk", online: false, lastHeard: "2026-12-27T12:00:02Z" }],
    });
    expect(rigs.all()[0]?.lastHeard).toBe("2026-12-27T12:00:02Z");
  });

  it("is not undone by a state sent before it that arrives after", async () => {
    const { key, send, bye, look } = await desk();
    const { body, finish, reading } = slowBody(JSON.stringify(state()));
    const late = send(key, "", { body, duplex: "half" });
    await reading;
    await bye(key);
    finish();
    expect((await late).status).toBe(204);
    expect((await look()).rigs[0]?.online).toBe(false);
  });
});

describe("requests at once", () => {
  const TOO_FAST = [429, '{"error":"too_fast"}'];

  /** Sends a request whose body does not end, and waits until the relay is reading it. */
  async function hold(made: Awaited<ReturnType<typeof desk>>, method = "PUT") {
    const slow = slowBody(JSON.stringify(state()));
    const response = made.send(made.key, "", { method, body: slow.body, duplex: "half" });
    const refused = response.then((answer) => {
      throw new Error(`Not held: ${answer.status}`);
    });
    await Promise.race([slow.reading, refused]);
    return { response, finish: slow.finish };
  }

  it("are two for a rig: a third is refused unread, and another rig is not", async () => {
    const made = await desk();
    const first = await hold(made);
    const second = await hold(made, "DELETE");
    let pulled = 0;
    const body = new ReadableStream<Uint8Array>(
      { pull: () => void pulled++ },
      { highWaterMark: 0 },
    );
    for (const third of [
      await made.send(made.key, "", { body, duplex: "half" }),
      await made.bye(made.key),
    ]) {
      expect(third.headers.get("retry-after")).toBe("1");
      // The connection is not kept for the rest of a body nobody will read.
      expect(third.headers.get("connection")).toBe("close");
      expect(await failure(third)).toEqual(TOO_FAST);
    }
    expect(pulled).toBe(0);
    expect((await made.send(await made.rigs.add("Attic"), state())).status).toBe(204);
    first.finish();
    second.finish();
    expect((await first.response).status).toBe(204);
    expect((await second.response).status).toBe(204);
    expect((await made.send(made.key, state())).status).toBe(204);
  });

  it("give their place back however they end", async () => {
    const made = await desk();
    const { key, send, rigs, clock } = made;
    const broken = () =>
      new ReadableStream<Uint8Array>({
        pull(controller) {
          controller.error(new Error("the connection is gone"));
        },
      });
    const long = " ".repeat(WATCH_MAX_BYTES + 1);
    // Three of each: two places would be gone after two that kept theirs.
    for (let i = 0; i < 3; i++) {
      expect((await send(key, "{")).status).toBe(400);
      expect((await send(key, long)).status).toBe(413);
      expect((await send(key, "", { body: broken(), duplex: "half" })).status).toBe(400);
      await clock.advance(SECOND);
    }
    for (let i = 0; i < 3; i++) {
      const slow = slowBody(JSON.stringify(state()));
      const response = send(key, "", { body: slow.body, duplex: "half" });
      await slow.reading;
      // The store fails at the look after the body.
      rigs.list.mockRejectedValueOnce(new Error("unreadable"));
      slow.finish();
      expect((await response).status).toBe(503);
    }
    await clock.advance(SECOND);
    const held = [await hold(made), await hold(made)];
    for (const one of held) one.finish();
    for (const one of held) expect((await one.response).status).toBe(204);
  });
});

describe("a flood", () => {
  it("is refused without its body being read", async () => {
    const { key, send } = await desk();
    for (let i = 0; i < LIMITS.burst; i++) await send(key, state());
    let pulled = 0;
    const body = new ReadableStream<Uint8Array>(
      { pull: () => void pulled++ },
      { highWaterMark: 0 },
    );
    expect((await send(key, "", { body, duplex: "half" })).status).toBe(429);
    expect((await send(key, "{")).status).toBe(429);
    expect(pulled).toBe(0);
  });

  it("is refused with when to try again, and costs other rigs nothing", async () => {
    const { key, send, bye, rigs, clock } = await desk();
    const other = await rigs.add("Attic");
    for (let i = 0; i < LIMITS.burst; i++) expect((await send(key, state())).status).toBe(204);
    const response = await send(key, state());
    expect(response.headers.get("retry-after")).toBe("1");
    expect(await failure(response)).toEqual([429, '{"error":"too_fast"}']);
    expect((await send(other, state())).status).toBe(204);

    await clock.advance(SECOND);
    for (let i = 0; i < LIMITS.perSecond; i++) {
      expect((await send(key, state())).status).toBe(204);
    }
    expect((await send(key, state())).status).toBe(429);
  });

  it("never costs a rig its goodbye, and goodbyes have a bound of their own", async () => {
    const { key, send, bye } = await desk();
    for (let i = 0; i < LIMITS.burst; i++) await send(key, state());
    expect((await send(key, state())).status).toBe(429);
    for (let i = 0; i < LIMITS.burst; i++) expect((await bye(key)).status).toBe(204);
    expect(await failure(await bye(key))).toEqual([429, '{"error":"too_fast"}']);
  });

  it("counts refused states too", async () => {
    const { key, send } = await desk();
    for (let i = 0; i < LIMITS.burst; i++) expect((await send(key, "{")).status).toBe(400);
    expect((await send(key, state())).status).toBe(429);
  });

  it("never refuses a publisher that keeps to four a second", async () => {
    const { key, send, clock } = await desk();
    for (let i = 0; i < 200; i++) {
      expect((await send(key, state())).status).toBe(204);
      await clock.advance(250);
    }
  });
});

describe("last heard", () => {
  it("is written for a rig that keeps sending at most every ten seconds", async () => {
    const { key, send, clock, rigs } = await desk();
    for (let i = 0; i < 40; i++) {
      await send(key, state());
      await clock.advance(SECOND);
    }
    expect(rigs.heard.mock.calls.map(([, at]) => at)).toEqual([
      "2026-12-27T12:00:00Z",
      "2026-12-27T12:00:10Z",
      "2026-12-27T12:00:20Z",
      "2026-12-27T12:00:30Z",
    ]);
  });

  it("is written when the rig falls silent, and when the relay closes", async () => {
    const { key, send, clock, rigs, relay } = await desk();
    await send(key, state());
    await clock.advance(5 * SECOND);
    await send(key, state());
    await clock.advance(LIMITS.silentMs);
    expect(rigs.all()[0]?.lastHeard).toBe("2026-12-27T12:00:05Z");

    await send(key, state());
    await clock.advance(SECOND);
    await send(key, state());
    await relay.close();
    expect(rigs.all()[0]?.lastHeard).toBe(
      new Date(START + 5 * SECOND + LIMITS.silentMs + SECOND).toISOString().replace(".000", ""),
    );
  });

  it("that could not be written at goodbye is tried again without a request", async () => {
    const { key, send, bye, clock, rigs } = await desk();
    await send(key, state());
    await clock.advance(2 * SECOND);
    rigs.heard.mockRejectedValueOnce(new Error("locked"));
    await bye(key);
    expect(rigs.all()[0]?.lastHeard).toBe("2026-12-27T12:00:00Z");
    await clock.advance(LIMITS.savedMs - SECOND);
    expect(rigs.heard).toHaveBeenCalledTimes(2);
    await clock.advance(SECOND);
    expect(rigs.all()[0]?.lastHeard).toBe("2026-12-27T12:00:02Z");
    await clock.advance(LIMITS.silentMs);
    expect(rigs.heard).toHaveBeenCalledTimes(3);
  });

  it("that could not be written when the rig fell silent is tried again", async () => {
    const { key, send, clock, rigs } = await desk();
    await send(key, state());
    await clock.advance(5 * SECOND);
    await send(key, state());
    rigs.heard.mockRejectedValueOnce(new Error("locked"));
    await clock.advance(LIMITS.silentMs);
    expect(rigs.all()[0]?.lastHeard).toBe("2026-12-27T12:00:00Z");
    await clock.advance(LIMITS.savedMs);
    expect(rigs.all()[0]?.lastHeard).toBe("2026-12-27T12:00:05Z");
    await clock.advance(LIMITS.silentMs);
    expect(rigs.heard).toHaveBeenCalledTimes(3);
  });

  it("that cannot be written does not refuse the state, and is tried ten seconds later", async () => {
    const { key, send, clock, rigs, look } = await desk();
    rigs.heard.mockRejectedValueOnce(new Error("locked"));
    expect((await send(key, state())).status).toBe(204);
    expect((await look()).rigs[0]?.online).toBe(true);
    for (let i = 0; i < 9; i++) {
      await clock.advance(SECOND);
      expect((await send(key, state())).status).toBe(204);
    }
    expect(rigs.heard).toHaveBeenCalledTimes(1);
    await clock.advance(SECOND);
    expect((await send(key, state())).status).toBe(204);
    expect(rigs.heard).toHaveBeenCalledTimes(2);
    expect(rigs.all()[0]?.lastHeard).toBe("2026-12-27T12:00:10Z");
  });
});

describe("Host and Origin", () => {
  it("must be the relay's own, as for the engine", async () => {
    const { key, call, send } = await desk();
    for (const host of ["relay.example", "127.0.0.1", "127.0.0.1:4791", `${HOST}.example`]) {
      for (const [path, method] of [
        ["/v1/state", "PUT"],
        ["/v1/view", "GET"],
        ["/nothing", "GET"],
      ] as const) {
        const response = await call(path, {
          method,
          headers: { host, authorization: `Bearer ${key}` },
        });
        expect(await failure(response)).toEqual([403, '{"error":"forbidden_host"}']);
      }
    }
    const headers = { authorization: `Bearer ${key}` };
    for (const origin of ["http://relay.example", "null", `https://${HOST}`]) {
      const response = await send(key, state(), { headers: { ...headers, origin } });
      expect(await failure(response)).toEqual([403, '{"error":"forbidden_origin"}']);
      expect((await call("/v1/view", { headers: { origin } })).status).toBe(403);
    }
    expect((await send(key, state(), { headers: { ...headers, origin: ORIGIN } })).status).toBe(
      204,
    );
    // A publisher is no browser and sends no Origin.
    expect((await send(key, state(), { headers })).status).toBe(204);
  });

  it("are refused when there is no Host at all", async () => {
    const { relay } = await desk();
    expect((await relay.fetch(new Request(`${ORIGIN}/v1/view`))).status).toBe(403);
  });
});

describe("rigs that cannot be read", () => {
  it("let nothing be written and are said to be unavailable, not the key bad", async () => {
    const { key, send, rigs } = await desk();
    rigs.list.mockRejectedValue(new Error("unreadable"));
    expect(await failure(await send(key, state()))).toEqual([503, '{"error":"unavailable"}']);
  });

  it("show no rigs rather than the ones last read", async () => {
    const { key, send, rigs, open, clock } = await desk();
    await send(key, state());
    const reader = viewReader(await open());
    await reader.view();
    rigs.list.mockRejectedValue(new Error("unreadable"));
    await clock.advance(SECOND);
    expect(await reader.view()).toEqual({ rigs: [] });
  });
});
