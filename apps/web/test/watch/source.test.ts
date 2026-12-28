// M12.06: the watch page's source of the city: the relay's view stream. All data is invented.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WatchAgent } from "../../../../packages/protocol/src/index.ts";
import { createCityStore } from "../../src/data/city.ts";
import { viewSource } from "../../src/watch/source.ts";
import { fakeRelay, type Stream } from "./relay-stream.ts";

const id = (n: number): string => n.toString(16).padStart(16, "0");
const agent = (n: number, more: Partial<WatchAgent> = {}): WatchAgent => ({
  id: id(n),
  kind: "session",
  activity: "testing",
  ...more,
});
const asking = (n: number, needsSince?: string): WatchAgent =>
  agent(n, { activity: "needs_you", ...(needsSince === undefined ? {} : { needsSince }) });

const online = (name: string, agents: WatchAgent[] = [agent(1)]) => ({
  name,
  online: true as const,
  state: { sessionName: "Tern", projects: [{ id: id(100), name: "Kite Fen", agents }] },
});
const offline = (name: string, lastHeard?: string) => ({
  name,
  online: false as const,
  ...(lastHeard === undefined ? {} : { lastHeard }),
});
const view = (...rigs: (ReturnType<typeof online> | ReturnType<typeof offline>)[]) => ({ rigs });

const START = Date.parse("2026-12-28T12:00:00Z");

beforeEach(() => vi.useFakeTimers({ now: START }));
afterEach(() => vi.useRealTimers());

/** Lets what can run without time passing run. */
const settle = () => vi.advanceTimersByTimeAsync(0);
const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);

async function start() {
  const relay = fakeRelay();
  let wake = () => {};
  const source = viewSource({
    fetch: relay.fetch,
    onWake: (run) => {
      wake = run;
      return () => {
        wake = () => {};
      };
    },
  });
  const store = createCityStore();
  const feed = source.start(store, { observer: false });
  await settle();
  const status = () => source.status.getSnapshot();
  return {
    relay,
    store,
    feed,
    source,
    status,
    link: () => status().link,
    wake: async () => {
      wake();
      await settle();
    },
    async stream(): Promise<Stream> {
      const stream = relay.last().stream();
      await settle();
      return stream;
    },
  };
}

/** Started, with one stream that has shown `first`. */
async function live(first = view(online("Paper Tern"))) {
  const page = await start();
  const stream = await page.stream();
  stream.view(first);
  await settle();
  return { ...page, stream1: stream };
}

const agentsIn = (store: ReturnType<typeof createCityStore>) =>
  store.getState().agents.map((a) => a.agentId);
const requestsIn = (store: ReturnType<typeof createCityStore>) =>
  store.getState().requests.map((r) => r.requestId);

describe("what the page asks", () => {
  it("reads one stream, from its own origin and no other address", async () => {
    const page = await start();
    expect(page.relay.asked).toHaveLength(1);
    const { url, init } = page.relay.last();
    expect(url).toBe("/v1/view");
    expect(init).toMatchObject({
      redirect: "manual",
      mode: "same-origin",
      credentials: "same-origin",
      cache: "no-store",
    });
    expect(init.method ?? "GET").toBe("GET");
    expect(init.body).toBeUndefined();
    page.feed.stop();
  });

  it("asks nothing more once stopped, and drops the stream", async () => {
    const page = await live();
    page.feed.stop();
    await wait(120_000);
    await page.wake();
    expect(page.relay.asked).toHaveLength(1);
    expect(page.stream1.cancelled()).toBe(true);
  });
});

describe("the view in the city", () => {
  it("is one city of every rig, each project and agent scoped by its rig", async () => {
    const page = await live(view(online("Paper Tern"), online("Spool Heron")));
    expect(page.store.getState().projects.size).toBe(2);
    expect(new Set(agentsIn(page.store)).size).toBe(2);
    expect(page.store.getState()).toMatchObject({ mode: "city", connection: "live" });
    expect(page.status().rigs.map((r) => [r.name, r.state])).toEqual([
      ["Paper Tern", "online"],
      ["Spool Heron", "online"],
    ]);
    // No rig's name is in an ID: IDs stand in attributes of the page.
    const ids = [...page.store.getState().projects.keys(), ...agentsIn(page.store)];
    expect(ids.join()).not.toMatch(/Tern|Heron/);
    page.feed.stop();
  });

  it("takes a silent or cancelled rig's people out, and puts a returning one back", async () => {
    const page = await live(view(online("Paper Tern"), online("Spool Heron")));
    const before = agentsIn(page.store);
    page.stream1.view(view(online("Paper Tern"), offline("Spool Heron", "2026-12-28T12:00:00Z")));
    await settle();
    expect(agentsIn(page.store)).toEqual(before.slice(0, 1));
    expect(page.status().rigs[1]).toMatchObject({
      state: "offline",
      lastHeard: "2026-12-28T12:00:00Z",
    });
    page.stream1.view(view(online("Paper Tern"), online("Spool Heron")));
    await settle();
    expect(agentsIn(page.store)).toEqual(before);
    // Cancelled: the rig is gone from the view.
    page.stream1.view(view(online("Spool Heron")));
    await settle();
    expect(agentsIn(page.store)).toEqual(before.slice(1));
    expect(page.status().rigs.map((r) => r.name)).toEqual(["Spool Heron"]);
    page.feed.stop();
  });

  it("keeps the other rigs where one of three cannot be read", async () => {
    const page = await live();
    const bad = { ...online("Spool Heron"), secret: "canary" };
    page.stream1.view({ rigs: [online("Paper Tern"), bad, offline("Copper Snipe")] });
    await settle();
    expect(page.status().rigs.map((r) => r.state)).toEqual(["online", "unreadable", "offline"]);
    expect(agentsIn(page.store)).toHaveLength(1);
    expect(page.link().state).toBe("live");
    expect(
      JSON.stringify([page.status(), [...page.store.getState().projects.values()]]),
    ).not.toMatch(/canary/);
    page.feed.stop();
  });

  it("dates idleness from when the word last began", async () => {
    const page = await live(view(online("Paper Tern", [agent(1, { activity: "idle" })])));
    const since = () => page.store.getState().agents[0]?.activity?.since;
    expect(since()).toBe(new Date(START).toISOString());
    await wait(10_000);
    page.stream1.view(view(online("Paper Tern", [agent(1, { activity: "testing" })])));
    await settle();
    await wait(10_000);
    page.stream1.view(view(online("Paper Tern", [agent(1, { activity: "idle" })])));
    await settle();
    expect(since()).toBe(new Date(START + 20_000).toISOString());
    page.feed.stop();
  });

  it("keeps a request's ID over a rig's gap, and gives a new one only to a new request", async () => {
    const at = "2026-12-28T11:59:00Z";
    const both = (needsSince?: string) =>
      view(online("Paper Tern", [asking(1, needsSince)]), online("Spool Heron"));
    const page = await live(both(at));
    const [first] = requestsIn(page.store);
    page.stream1.view(view(offline("Paper Tern"), online("Spool Heron")));
    await settle();
    expect(requestsIn(page.store)).toEqual([]);
    page.stream1.view(both(at));
    await settle();
    expect(requestsIn(page.store)).toEqual([first]);
    // An earlier time only puts the first one right.
    page.stream1.view(both("2026-12-28T11:58:00Z"));
    await settle();
    expect(requestsIn(page.store)).toEqual([first]);
    expect(page.store.getState().requests[0]?.request.openedAt).toBe("2026-12-28T11:58:00Z");
    // Asked later: another.
    page.stream1.view(both("2026-12-28T12:00:00Z"));
    await settle();
    const [second] = requestsIn(page.store);
    expect(second).not.toBe(first);
    // A view without it, then with it: another again.
    page.stream1.view(view(online("Paper Tern"), online("Spool Heron")));
    await settle();
    page.stream1.view(both("2026-12-28T12:00:00Z"));
    await settle();
    expect(requestsIn(page.store)[0]).not.toBe(second);
    page.feed.stop();
  });

  it("changes nothing where the same view comes again", async () => {
    const page = await live(view(online("Paper Tern", [asking(1)])));
    const { projects } = page.store.getState();
    const status = page.status();
    page.stream1.view(view(online("Paper Tern", [asking(1)])));
    await settle();
    expect(page.store.getState().projects).toBe(projects);
    expect(page.status()).toBe(status);
    page.feed.stop();
  });
});

describe("the end of a stream after ten minutes", () => {
  it("opens it again at once, and nobody leaves or is called offline", async () => {
    const page = await live();
    const heard: string[] = [];
    page.source.status.subscribe(() => heard.push(page.link().state));
    const connections: string[] = [];
    page.store.subscribe((state) => connections.push(state.connection));
    for (let at = 0; at < 600; at += 15) {
      await wait(15_000);
      page.stream1.comment();
    }
    const { projects } = page.store.getState();
    page.stream1.end();
    await settle();
    expect(page.relay.asked).toHaveLength(2);
    await wait(1_000);
    (await page.stream()).view(view(online("Paper Tern")));
    await wait(10_000);
    expect(page.store.getState().projects).toBe(projects);
    expect(heard).toEqual([]);
    expect(connections.filter((c) => c !== "live")).toEqual([]);
    page.feed.stop();
  });

  it("says there is no connection where no new stream comes in about 5 s", async () => {
    const page = await live();
    await wait(3_000);
    page.stream1.end();
    await settle();
    await wait(4_900);
    expect(page.link().state).toBe("live");
    await wait(200);
    expect(page.link()).toEqual({ state: "lost", why: "offline", since: START });
    expect(page.store.getState().connection).toBe("stale");
    // Kept: nobody leaves.
    expect(agentsIn(page.store)).toHaveLength(1);
    expect([...page.store.getState().projects.values()][0]?.connection).toBe("stale");
    page.feed.stop();
  });
});

describe("no connection", () => {
  it("is said after 25 s without a byte, since the last one, and the stream is dropped", async () => {
    const page = await live();
    await wait(20_000);
    page.stream1.comment();
    await settle();
    await wait(24_900);
    expect(page.link().state).toBe("live");
    await wait(200);
    expect(page.link()).toEqual({ state: "lost", why: "offline", since: START + 20_000 });
    expect(page.stream1.cancelled()).toBe(true);
    page.feed.stop();
  });

  it("is said after about 5 s of a first stream that does not come", async () => {
    const page = await start();
    expect(page.link()).toEqual({ state: "connecting" });
    await wait(5_100);
    expect(page.link()).toEqual({ state: "lost", why: "offline", since: START });
    page.feed.stop();
  });

  it("is tried again with growing waits up to 30 s", async () => {
    const page = await start();
    const times: number[] = [];
    for (let attempt = 0; attempt < 9; attempt++) {
      page.relay.last().refuse();
      await settle();
      const asked = page.relay.asked.length;
      let waited = 0;
      while (page.relay.asked.length === asked && waited < 60_000) {
        await wait(500);
        waited += 500;
      }
      times.push(waited);
    }
    expect(times).toEqual([1_000, 2_000, 4_000, 8_000, 16_000, 30_000, 30_000, 30_000, 30_000]);
    page.feed.stop();
  });

  it("is tried at once when the tab is shown again or the network is back", async () => {
    const page = await start();
    for (let attempt = 0; attempt < 5; attempt++) {
      page.relay.last().refuse();
      await wait(30_000);
    }
    page.relay.last().refuse();
    await settle();
    const asked = page.relay.asked.length;
    await page.wake();
    expect(page.relay.asked).toHaveLength(asked + 1);
    (await page.stream()).view(view(online("Paper Tern")));
    await settle();
    expect(page.link()).toEqual({ state: "live" });
    expect(page.store.getState().connection).toBe("live");
    page.feed.stop();
  });

  it("is found out when a tab hidden for long is shown", async () => {
    const page = await live();
    // The tab slept: time went by and no timer ran.
    vi.setSystemTime(START + 3_600_000);
    await page.wake();
    expect(page.stream1.cancelled()).toBe(true);
    expect(page.relay.asked).toHaveLength(2);
    expect(page.link()).toMatchObject({ state: "lost", since: START });
    (await page.stream()).view(view(online("Paper Tern")));
    await settle();
    expect(page.link()).toEqual({ state: "live" });
    page.feed.stop();
  });

  it("leaves a live stream alone when the tab is shown", async () => {
    const page = await live();
    await page.wake();
    expect(page.relay.asked).toHaveLength(1);
    expect(page.stream1.cancelled()).toBe(false);
    page.feed.stop();
  });

  it("covers every other answer and every broken stream", async () => {
    for (const fail of [
      (page: Awaited<ReturnType<typeof start>>) => page.relay.last().answer(500),
      (page: Awaited<ReturnType<typeof start>>) => page.relay.last().answer(503),
      (page: Awaited<ReturnType<typeof start>>) => page.relay.last().answer(404),
      (page: Awaited<ReturnType<typeof start>>) => page.relay.last().answer(200),
      (page: Awaited<ReturnType<typeof start>>) => page.relay.last().refuse(),
    ]) {
      const page = await start();
      fail(page);
      await wait(5_100);
      expect(page.link()).toMatchObject({ state: "lost", why: "offline" });
      page.feed.stop();
    }
  });

  it("covers a view that is not the contract's", async () => {
    const page = await live();
    page.stream1.write('event: view\ndata: {"rigs":[],"more":"canary"}\n\n');
    await settle();
    expect(page.stream1.cancelled()).toBe(true);
    await wait(5_100);
    expect(page.link().state).toBe("lost");
    expect(agentsIn(page.store)).toHaveLength(1);
    page.feed.stop();
  });

  it("covers an event over the bound, which is not buffered", async () => {
    const page = await live();
    const chunk = "x".repeat(64 * 1024);
    page.stream1.write("event: view\ndata: ");
    for (let at = 0; at < 20 && !page.stream1.cancelled(); at++) {
      page.stream1.write(chunk);
      await settle();
    }
    expect(page.stream1.cancelled()).toBe(true);
    page.feed.stop();
  });

  it("does not count the bytes of earlier events against the next", async () => {
    const page = await live();
    const padding = `: ${"x".repeat(100_000)}\n\n`;
    for (let at = 0; at < 30; at++) {
      page.stream1.write(padding);
      await settle();
    }
    expect(page.stream1.cancelled()).toBe(false);
    page.feed.stop();
  });

  it("takes a full view of sixteen rigs of the largest size", async () => {
    const page = await live();
    const rigs = Array.from({ length: 16 }, (_, at) => online(`Rig ${at}`));
    const data = JSON.stringify({ rigs });
    // Spaces are JSON too: the frame is padded to what sixteen states of 64 KiB weigh.
    const padded = data.replace("{", `{${" ".repeat(16 * 64 * 1024)}`);
    page.stream1.write(`event: view\ndata: ${padded}\n\n`);
    await settle();
    expect(page.status().rigs).toHaveLength(16);
    page.feed.stop();
  });
});

/** One rig with two projects, and whether a bound cut its agents or its projects. */
const cut = (
  first: WatchAgent[] | undefined,
  { agents = false, projects = false }: { agents?: boolean; projects?: boolean } = {},
) => ({
  rigs: [
    {
      name: "Paper Tern",
      online: true as const,
      state: {
        sessionName: "Tern",
        ...(projects ? { more: true } : {}),
        projects: [
          ...(first === undefined
            ? []
            : [
                { id: id(100), name: "Kite Fen", agents: first, ...(agents ? { more: true } : {}) },
              ]),
          { id: id(200), name: "Glass Reed", agents: [agent(9)] },
        ],
      },
    },
  ],
});

describe("a list that was cut", () => {
  const request = asking(1, "2026-12-28T11:59:00Z");
  const idleSince = (store: ReturnType<typeof createCityStore>) =>
    Object.values(store.getState().projects.get(`r1:${id(100)}`)?.state?.activity ?? {}).find(
      (a) => a.agentId === `r1:${id(2)}`,
    )?.since;

  for (const [name, gap] of [
    ["agents", cut([agent(3)], { agents: true })],
    ["projects", cut(undefined, { projects: true })],
  ] as const) {
    it(`of ${name} says of nobody left out that they have gone`, async () => {
      const whole = cut([request, agent(2, { activity: "idle" })]);
      const page = await live(whole);
      const [first] = requestsIn(page.store);
      const since = idleSince(page.store);
      await wait(10_000);
      page.stream1.view(gap);
      await settle();
      // The gap has arrived: the one who asks is not in the city.
      expect(agentsIn(page.store)).not.toContain(`r1:${id(1)}`);
      await wait(10_000);
      page.stream1.view(whole);
      await settle();
      expect(requestsIn(page.store)).toEqual([first]);
      expect(idleSince(page.store)).toBe(since);
      page.feed.stop();
    });
  }

  it("keeps nobody once a whole list is without them", async () => {
    const whole = cut([request]);
    const page = await live(whole);
    const [first] = requestsIn(page.store);
    // Its own project's list is whole, though the rig's other projects were cut.
    page.stream1.view(cut([agent(3)], { projects: true }));
    await settle();
    page.stream1.view(whole);
    await settle();
    expect(requestsIn(page.store)).not.toEqual([first]);
    page.feed.stop();
  });
});

describe("a sign-in that is gone", () => {
  for (const [name, gone] of [
    ["401", (page: Awaited<ReturnType<typeof start>>) => page.relay.last().answer(401)],
    ["403", (page: Awaited<ReturnType<typeof start>>) => page.relay.last().answer(403)],
    ["a redirect", (page: Awaited<ReturnType<typeof start>>) => page.relay.last().redirect()],
  ] as const) {
    it(`is said at once on ${name}, takes the view away and asks no more by itself`, async () => {
      const page = await live(view(online("Paper Tern", [asking(1)])));
      page.stream1.end();
      await settle();
      gone(page);
      await settle();
      expect(page.link()).toMatchObject({ state: "lost", why: "signed_out" });
      expect(agentsIn(page.store)).toEqual([]);
      expect(page.status().rigs).toEqual([]);
      const asked = page.relay.asked.length;
      await wait(600_000);
      expect(page.relay.asked).toHaveLength(asked);
      // Signed in elsewhere meanwhile: shown again, the page asks once.
      await page.wake();
      expect(page.relay.asked).toHaveLength(asked + 1);
      (await page.stream()).view(view(online("Paper Tern")));
      await settle();
      expect(page.link()).toEqual({ state: "live" });
      page.feed.stop();
    });
  }
});

describe("too many viewers", () => {
  it("is said at once, and tried again no sooner than the relay says", async () => {
    const page = await start();
    page.relay.last().answer(429, { "retry-after": "15" });
    await settle();
    expect(page.link()).toEqual({ state: "lost", why: "busy", since: START });
    await wait(14_900);
    expect(page.relay.asked).toHaveLength(1);
    await wait(200);
    expect(page.relay.asked).toHaveLength(2);
    // However long it says, the page tries within 30 s.
    page.relay.last().answer(429, { "retry-after": "86400" });
    await wait(30_100);
    expect(page.relay.asked).toHaveLength(3);
    page.feed.stop();
  });
});

describe("the relay's wait", () => {
  it("holds when the tab is shown again or the network is back", async () => {
    const page = await start();
    page.relay.last().answer(429, { "retry-after": "15" });
    await settle();
    await wait(5_000);
    await page.wake();
    expect(page.relay.asked).toHaveLength(1);
    expect(page.link()).toMatchObject({ state: "lost", why: "busy" });
    await wait(10_100);
    expect(page.relay.asked).toHaveLength(2);
    // Once the wait is over, an ordinary loss is tried at once as ever.
    page.relay.last().refuse();
    await settle();
    await page.wake();
    expect(page.relay.asked).toHaveLength(3);
    page.feed.stop();
  });
});

describe("a restarted relay", () => {
  it("is followed again, and its rigs are not news twice", async () => {
    const page = await live(view(online("Paper Tern", [asking(1, "2026-12-28T11:59:00Z")])));
    const [first] = requestsIn(page.store);
    page.stream1.drop();
    await settle();
    page.relay.last().refuse();
    await wait(1_000);
    const stream = await page.stream();
    stream.view(view(offline("Paper Tern", "2026-12-28T12:00:00Z")));
    await settle();
    expect(agentsIn(page.store)).toEqual([]);
    stream.view(view(online("Paper Tern", [asking(1, "2026-12-28T11:59:00Z")])));
    await settle();
    expect(requestsIn(page.store)).toEqual([first]);
    page.feed.stop();
  });
});
