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

  it("that is cancelled leaves nothing of its rig in memory", async () => {
    const { key, send, rigs, look } = await desk();
    await send(key, state());
    const record = { ...(rigs.all()[0] as NonNullable<ReturnType<typeof rigs.all>[0]>) };
    delete record.lastHeard;
    rigs.cancel("Desk");
    expect(await look()).toEqual({ rigs: [] });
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

describe("a flood", () => {
  it("is refused with when to try again, and costs other rigs nothing", async () => {
    const { key, send, bye, rigs, clock } = await desk();
    const other = await rigs.add("Attic");
    for (let i = 0; i < LIMITS.burst; i++) expect((await send(key, state())).status).toBe(204);
    for (const response of [await send(key, state()), await bye(key)]) {
      expect(response.headers.get("retry-after")).toBe("1");
      expect(await failure(response)).toEqual([429, '{"error":"too_fast"}']);
    }
    expect((await send(other, state())).status).toBe(204);

    await clock.advance(SECOND);
    for (let i = 0; i < LIMITS.perSecond; i++) {
      expect((await send(key, state())).status).toBe(204);
    }
    expect((await send(key, state())).status).toBe(429);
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

  it("that cannot be written does not refuse the state, and is tried again", async () => {
    const { key, send, clock, rigs, look } = await desk();
    rigs.heard.mockRejectedValueOnce(new Error("locked"));
    expect((await send(key, state())).status).toBe(204);
    expect((await look()).rigs[0]?.online).toBe(true);
    await clock.advance(SECOND);
    expect((await send(key, state())).status).toBe(204);
    expect(rigs.all()[0]?.lastHeard).toBe("2026-12-27T12:00:01Z");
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
