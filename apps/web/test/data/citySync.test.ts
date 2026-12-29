import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { projectStateHash } from "../../../../packages/domain/src/reducer/index.ts";
import { createCityStore, selectScopedAgents, selectScopedRequests } from "../../src/data/city.ts";
import { startCitySync } from "../../src/data/citySync.ts";
import type { CitySync, CitySyncOptions } from "../../src/data/cityTypes.ts";
import { recentChanges } from "../../src/data/recent.ts";
import {
  at,
  type Emit,
  eventLog,
  FakeCityEngine,
  filler,
  isSnapshot,
  isStream,
  isTimeline,
  NOW,
  register,
  SECRET,
  sse,
} from "./fake-city-engine.ts";
import { tick } from "./fake-engine.ts";

const running: CitySync[] = [];
afterEach(async () => {
  await Promise.all(running.splice(0).map((sync) => sync.stop()));
});

function setup(engine: FakeCityEngine, options: Partial<CitySyncOptions> = {}) {
  const store = createCityStore({ now: () => NOW });
  const delays: number[] = [];
  const sync = startCitySync({
    store,
    secret: SECRET,
    surface: "browser",
    fetch: engine.fetch,
    sleep: async (ms, signal) => {
      delays.push(ms);
      await tick();
      signal.throwIfAborted();
    },
    ...options,
  });
  running.push(sync);
  return { store, sync, delays };
}

type Store = ReturnType<typeof createCityStore>;

const view = (store: Store, projectId: string) => {
  const found = store.getState().projects.get(projectId);
  if (found === undefined) throw new Error(`no view of ${projectId}`);
  return found;
};

/** Every named project is live at its cursor. */
const settled = (store: Store, cursors: Record<string, number>) =>
  vi.waitFor(() => {
    for (const [projectId, cursor] of Object.entries(cursors)) {
      expect(store.getState().projects.get(projectId)).toMatchObject({
        connection: "live",
        cursor,
      });
      expect(store.getState().projects.get(projectId)?.recent.status).not.toBe("loading");
    }
  });

describe("the recent line across a reconnect", () => {
  it("keeps a Git change that only the tail holds, with no agent", async () => {
    const engine = new FakeCityEngine();
    const a = eventLog("pa");
    const b = eventLog("pb");
    engine.add("pa", [
      register(a, "shared"),
      a("git.commit", { repo: "/work/pa", sha: "abcdef1", parents: [] }, { at: 29 }),
    ]);
    engine.add("pb", [register(b, "shared")]);
    const { store } = setup(engine);
    await settled(store, { pa: 2, pb: 1 });

    engine.drop(); // at 00:30, with no further event
    await vi.waitFor(() => expect(engine.cityUrls).toHaveLength(2));
    await settled(store, { pa: 2, pb: 1 });

    const latest = recentChanges(view(store, "pa").recent.events).at(-1);
    expect(latest?.kind).toBe("git.commit");
    expect(latest?.agentId).toBeUndefined();
  });
});

type Engine = FakeCityEngine;

/** An engine holding these projects, each with a registered agent `a1`. */
function engineWith(...ids: string[]) {
  const engine = new FakeCityEngine();
  const emit: Record<string, Emit> = {};
  for (const id of ids) {
    const log = eventLog(id);
    emit[id] = log;
    engine.add(id, [register(log, "a1")]);
  }
  return { engine, emit: emit as Record<string, Emit> & { pa: Emit; pb: Emit; pc: Emit } };
}

/** Appends `count` events to a project, unseen by open streams. */
const miss = (engine: Engine, emit: Emit, count: number) => engine.append(...filler(emit, count));

const sameState = (engine: Engine, store: Store, projectId: string) =>
  expect(projectStateHash(view(store, projectId).state as never)).toBe(engine.hash(projectId));

const sequences = (store: Store, projectId: string) =>
  view(store, projectId).recent.events.map((e) => e.ingestSequence);

const span = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, i) => from + i);

const heard = (store: Store) => {
  const events: [string, number, boolean][] = [];
  store.onEvent((projectId, event, { live }) => {
    events.push([projectId, event.ingestSequence, live]);
  });
  return events;
};

const requestsSince = (engine: Engine, from: number) =>
  engine.requests.slice(from).map((r) => r.url);

const range = (projectId: string, from: number, to: number) =>
  `/v1/timelines/live%3A${projectId}/events?from=${from}&to=${to}&limit=200`;

const failing = (status: number) => () => new Response("{}", { status });

/** The first tail read fails; the retries after it are held. */
function failThenHold(engine: Engine, options: { computeFirst?: boolean } = {}) {
  let hold: ReturnType<Engine["hold"]> | undefined;
  engine.fail(isTimeline, () => {
    hold = engine.hold(isTimeline, options);
    return new Response("{}", { status: 503 });
  });
  return () => hold ?? { held: () => 0, step: () => {}, release: () => {} };
}

const quiet = async () => {
  for (let i = 0; i < 10; i += 1) await tick();
};

describe("the first load", () => {
  it("opens one city stream, then reads each project's snapshot and exact tail", async () => {
    const { engine } = engineWith("pa", "pb");
    const { store } = setup(engine);
    await settled(store, { pa: 1, pb: 1 });

    expect(engine.cityUrls).toEqual(["/v1/attention/events?view=city"]);
    expect(engine.openStreams).toBe(1);
    expect(engine.timelineUrls.sort()).toEqual([range("pa", 1, 1), range("pb", 1, 1)]);
    for (const request of engine.requests) {
      expect(request.headers.get("X-Taskville-Session")).toBe(SECRET);
    }
    expect(store.getState()).toMatchObject({ mode: "city", connection: "live", partial: false });
    expect(view(store, "pa")).toMatchObject({
      name: "Project pa",
      observedAt: at(30),
      recent: { status: "complete" },
    });
  });

  it("knows an empty project as quiet, without reading a timeline", async () => {
    const engine = new FakeCityEngine();
    engine.add("unsorted", [], true);
    const { store } = setup(engine);
    await settled(store, { unsorted: 0 });
    expect(view(store, "unsorted")).toMatchObject({
      builtin: true,
      recent: { status: "complete", events: [] },
    });
    expect(view(store, "unsorted").state).not.toBeNull();
    expect(engine.timelineUrls).toEqual([]);
  });

  it("keeps projects that share IDs apart", async () => {
    const { engine, emit } = engineWith("pa", "pb", "pc");
    const { store } = setup(engine);
    await settled(store, { pa: 1, pb: 1, pc: 1 });
    const [a, b] = [view(store, "pa"), view(store, "pc")];
    const agents = selectScopedAgents(store.getState());
    expect(agents.map((agent) => agent.key)).toEqual(['["pa","a1"]', '["pb","a1"]', '["pc","a1"]']);

    engine.publish(
      emit.pb("request.opened", { requestId: "r1", kind: "input" }, { agentId: "a1" }),
    );
    await settled(store, { pb: 2 });

    expect(view(store, "pa")).toBe(a);
    expect(view(store, "pc")).toBe(b);
    expect(selectScopedAgents(store.getState())[0]).toBe(agents[0]);
    expect(selectScopedRequests(store.getState()).map((r) => r.key)).toEqual(['["pb","r1"]']);
    for (const id of ["pa", "pb", "pc"]) sameState(engine, store, id);
  });

  it("reads 20 projects with never more than three reads at once", async () => {
    const ids = Array.from({ length: 20 }, (_, i) => `p${String(i).padStart(2, "0")}`);
    const { engine } = engineWith(...ids);
    const reads = engine.hold((url) => !isStream(url));
    const { store } = setup(engine);
    await vi.waitFor(() => expect(reads.held()).toBe(3));
    expect(store.getState().partial).toBe(true);
    // A snapshot and a tail each.
    for (let answered = 0; answered < 40; ) {
      await quiet();
      expect(reads.held()).toBeLessThanOrEqual(3);
      answered += reads.held();
      reads.step();
    }
    await settled(store, Object.fromEntries(ids.map((id) => [id, 1])));
    expect(engine.maxReading).toBe(3);
    expect(store.getState().partial).toBe(false);
  });

  it.each([
    ["the snapshot misses", true],
    ["the snapshot holds", false],
  ])("neither loses nor repeats a commit that %s", async (_name, computeFirst) => {
    const { engine, emit } = engineWith("pa");
    const snapshot = engine.hold(isSnapshot, { computeFirst });
    const { store } = setup(engine);
    const events = heard(store);
    await vi.waitFor(() => expect(snapshot.held()).toBe(1));
    engine.publish(emit.pa("git.commit", { repo: "/w", sha: "abcdef1", parents: [] }));
    await quiet();
    snapshot.release();
    await settled(store, { pa: 2 });

    sameState(engine, store, "pa");
    expect(sequences(store, "pa")).toEqual([1, 2]);
    expect(events).toEqual(computeFirst ? [["pa", 2, true]] : []);
    expect(engine.snapshotUrls).toHaveLength(1);
  });

  it("reads the rest of the range when a snapshot is older than the registry head", async () => {
    const { engine, emit } = engineWith("pa");
    miss(engine, emit.pa, 4);
    engine.snapshotAt.set("pa", 2);
    const { store } = setup(engine);
    const events = heard(store);
    await settled(store, { pa: 5 });
    expect(engine.timelineUrls).toEqual([range("pa", 3, 5), range("pa", 1, 5)]);
    expect(events).toEqual(span(3, 5).map((n) => ["pa", n, false]));
    expect(sequences(store, "pa")).toEqual(span(1, 5));
    sameState(engine, store, "pa");
  });

  it("takes a snapshot newer than the registry head as it is", async () => {
    const { engine, emit } = engineWith("pa");
    const snapshot = engine.hold(isSnapshot);
    const { store } = setup(engine);
    await vi.waitFor(() => expect(snapshot.held()).toBe(1));
    miss(engine, emit.pa, 2);
    snapshot.release();
    await settled(store, { pa: 3 });
    expect(engine.timelineUrls).toEqual([range("pa", 1, 3)]);
    sameState(engine, store, "pa");
  });
});

describe("the recent events", () => {
  it("follows the page cursors of a long tail", async () => {
    const { engine, emit } = engineWith("pa");
    miss(engine, emit.pa, 119);
    engine.pageLimit = 50;
    const { store } = setup(engine);
    await settled(store, { pa: 120 });
    expect(engine.timelineUrls).toEqual([
      range("pa", 1, 120),
      `${range("pa", 1, 120)}&cursor=51`,
      `${range("pa", 1, 120)}&cursor=101`,
    ]);
    expect(view(store, "pa").recent.status).toBe("complete");
    expect(sequences(store, "pa")).toEqual(span(1, 120));
  });

  it("keeps the last 200 of a long log, as clipped, and grows within them", async () => {
    const { engine, emit } = engineWith("pa");
    miss(engine, emit.pa, 449);
    const { store } = setup(engine);
    await settled(store, { pa: 450 });
    expect(engine.timelineUrls).toEqual([range("pa", 251, 450)]);
    expect(view(store, "pa").recent.status).toBe("clipped");

    engine.publish(...filler(emit.pa, 3));
    await settled(store, { pa: 453 });
    expect(sequences(store, "pa")).toEqual(span(254, 453));
  });

  it.each<[string, () => Response]>([
    ["an error", failing(503)],
    ["a page that is not one", () => new Response("{}", { status: 200 })],
    ["a short range", () => new Response('{"events":[],"nextCursor":null}', { status: 200 })],
  ])("leaves the project live without them on %s, and reads them again", async (_name, respond) => {
    const { engine } = engineWith("pa", "pb");
    engine.fail((url) => isTimeline(url) && url.includes("live%3Apa"), respond);
    const { store, delays } = setup(engine);
    const seen: string[] = [];
    store.subscribe((s) => {
      const found = s.projects.get("pa");
      if (found?.connection === "live") seen.push(found.recent.status);
    });
    await settled(store, { pa: 1, pb: 1 });
    await vi.waitFor(() => expect(view(store, "pa").recent.status).toBe("complete"));
    expect([...new Set(seen)]).toEqual(["loading", "unavailable", "complete"]);
    expect(delays).toContain(500);
    expect(sequences(store, "pa")).toEqual([1]);
    expect(engine.snapshotUrls).toHaveLength(2);
  });

  it("shows every project while timelines do not answer", async () => {
    const ids = ["pa", "pb", "pc", "pd", "pe"];
    const { engine, emit } = engineWith(...ids);
    const tails = engine.hold(isTimeline);
    const { store } = setup(engine);
    await vi.waitFor(() => {
      for (const id of ids) {
        expect(view(store, id)).toMatchObject({ connection: "live", cursor: 1 });
      }
    });
    expect(view(store, "pa").recent).toEqual({ status: "loading", events: [] });
    engine.publish(...filler(emit.pa, 1));
    await vi.waitFor(() => expect(view(store, "pa").cursor).toBe(2));
    tails.release();
    await settled(store, { pa: 2, pb: 1, pc: 1, pd: 1, pe: 1 });
    expect(sequences(store, "pa")).toEqual([1, 2]);
  });

  it("gives up on a read that is never answered, and asks again", async () => {
    const limits: AbortController[] = [];
    const spy = vi.spyOn(AbortSignal, "timeout").mockImplementation(() => {
      const limit = new AbortController();
      limits.push(limit);
      return limit.signal;
    });
    try {
      const { engine } = engineWith("pa");
      const snapshot = engine.hold(isSnapshot);
      const { store } = setup(engine);
      await vi.waitFor(() => expect(snapshot.held()).toBe(1));
      limits[0]?.abort(new DOMException("too slow", "TimeoutError"));
      await vi.waitFor(() => expect(engine.snapshotUrls).toHaveLength(2));
      snapshot.release();
      await settled(store, { pa: 1 });
    } finally {
      spy.mockRestore();
    }
  });

  it("joins a tail read late with what was applied meanwhile", async () => {
    const { engine, emit } = engineWith("pa");
    const tail = failThenHold(engine, { computeFirst: true });
    const { store } = setup(engine);
    await settled(store, { pa: 1 });
    await vi.waitFor(() => expect(tail().held()).toBe(1));
    engine.publish(...filler(emit.pa, 2));
    await settled(store, { pa: 3 });
    expect(view(store, "pa").recent).toEqual({ status: "unavailable", events: [] });
    tail().release();
    await vi.waitFor(() => expect(view(store, "pa").recent.status).toBe("complete"));
    expect(sequences(store, "pa")).toEqual([1, 2, 3]);
  });

  it("makes a clipped tail of its own once 200 events arrived while unread", async () => {
    const { engine, emit } = engineWith("pa");
    engine.fail(isTimeline, failing(503), Number.POSITIVE_INFINITY);
    const { store } = setup(engine);
    await settled(store, { pa: 1 });
    engine.publish(...filler(emit.pa, 199));
    await settled(store, { pa: 200 });
    expect(view(store, "pa").recent.status).toBe("unavailable");
    engine.publish(...filler(emit.pa, 1));
    await settled(store, { pa: 201 });
    expect(view(store, "pa").recent.status).toBe("clipped");
    expect(sequences(store, "pa")).toEqual(span(2, 201));
  });
});

describe("a reconnect", () => {
  it("marks every project stale and is live again at the same head without a read", async () => {
    const { engine } = engineWith("pa", "pb");
    const { store } = setup(engine);
    await settled(store, { pa: 1, pb: 1 });
    const before = view(store, "pa").state;
    const seen: [string, string, boolean][] = [];
    store.subscribe((s) => {
      const found = s.projects.get("pa");
      if (found) seen.push([s.connection, found.connection, s.partial]);
    });
    const sent = engine.requests.length;
    engine.drop();
    await vi.waitFor(() => expect(engine.cityUrls).toHaveLength(2));
    await settled(store, { pa: 1, pb: 1 });
    expect(seen).toContainEqual(["stale", "stale", true]);
    expect(requestsSince(engine, sent)).toEqual(engine.cityUrls.slice(1));
    expect(view(store, "pa").state).toBe(before);
  });

  it.each([1, 200])("reads exactly the range %i events behind", async (count) => {
    const { engine, emit } = engineWith("pa");
    const { store } = setup(engine);
    await settled(store, { pa: 1 });
    const events = heard(store);
    miss(engine, emit.pa, count);
    const sent = engine.requests.length;
    engine.end();
    await settled(store, { pa: count + 1 });
    expect(requestsSince(engine, sent).slice(1)).toEqual([range("pa", 2, count + 1)]);
    expect(events).toEqual(span(2, count + 1).map((n) => ["pa", n, false]));
    sameState(engine, store, "pa");

    engine.publish(...filler(emit.pa, 1));
    await settled(store, { pa: count + 2 });
    expect(events.at(-1)).toEqual(["pa", count + 2, true]);
  });

  it("takes a snapshot and tail when further behind", async () => {
    const { engine, emit } = engineWith("pa");
    const { store } = setup(engine);
    await settled(store, { pa: 1 });
    const events = heard(store);
    miss(engine, emit.pa, 201);
    const sent = engine.requests.length;
    engine.drop();
    await settled(store, { pa: 202 });
    expect(requestsSince(engine, sent).slice(1)).toEqual([
      "/v1/projects/pa/snapshot",
      range("pa", 3, 202),
    ]);
    expect(events).toEqual([]);
    sameState(engine, store, "pa");
  });

  it("takes a snapshot when the head is below the cursor", async () => {
    const { engine, emit } = engineWith("pa");
    miss(engine, emit.pa, 5);
    const { store } = setup(engine);
    await settled(store, { pa: 6 });
    const other = eventLog("pa");
    engine.add("pa", [register(other, "a2")]);
    engine.drop();
    await settled(store, { pa: 1 });
    expect(engine.snapshotUrls).toHaveLength(2);
    sameState(engine, store, "pa");
  });

  it("takes a snapshot when the range does not continue", async () => {
    const { engine, emit } = engineWith("pa");
    const { store } = setup(engine);
    await settled(store, { pa: 1 });
    miss(engine, emit.pa, 3);
    engine.fail(isTimeline, () => new Response('{"events":[],"nextCursor":null}'));
    engine.drop();
    await settled(store, { pa: 4 });
    expect(engine.snapshotUrls).toHaveLength(2);
    sameState(engine, store, "pa");
  });

  // M11.31: what the page needs to tell a request it missed from one that was there to be read.
  it("says which stream found a project behind, until it has caught up", async () => {
    const { engine, emit } = engineWith("pa", "pb");
    const first = engine.hold(isSnapshot);
    const { store } = setup(engine);
    await vi.waitFor(() => expect(first.held()).toBe(2));
    expect(view(store, "pa").catchingUp).toBe(1);
    first.release();
    await settled(store, { pa: 1, pb: 1 });
    expect(view(store, "pa").catchingUp).toBeUndefined();
    expect(view(store, "pa").born).toBeUndefined();

    const read = engine.hold(isTimeline);
    miss(engine, emit.pa, 1);
    engine.drop();
    await vi.waitFor(() => expect(read.held()).toBe(1));
    expect(view(store, "pa").catchingUp).toBe(2);
    expect(view(store, "pb").catchingUp).toBeUndefined();
    read.release();
    await settled(store, { pa: 2 });
    expect(view(store, "pa").catchingUp).toBeUndefined();

    // Found by a heartbeat, on a stream that was never lost.
    const missed = engine.hold(isTimeline);
    miss(engine, emit.pa, 1);
    engine.heartbeat();
    await vi.waitFor(() => expect(missed.held()).toBe(1));
    expect(view(store, "pa").catchingUp).toBe(0);
    missed.release();
    await settled(store, { pa: 3 });
    expect(view(store, "pa").catchingUp).toBeUndefined();
    expect(view(store, "pa").log).toBeUndefined();
  });

  it("gives a project the next stream's number where the catching up is cut off", async () => {
    const { engine, emit } = engineWith("pa");
    const { store } = setup(engine);
    await settled(store, { pa: 1 });
    const read = engine.hold(isTimeline);
    miss(engine, emit.pa, 1);
    engine.drop();
    await vi.waitFor(() => expect(read.held()).toBe(1));
    engine.drop();
    await vi.waitFor(() => expect(view(store, "pa").catchingUp).toBe(3));
    read.release();
    await settled(store, { pa: 2 });
    expect(view(store, "pa").catchingUp).toBeUndefined();
  });

  it("counts the logs a project's state was read from", async () => {
    const { engine, emit } = engineWith("pa");
    miss(engine, emit.pa, 5);
    const { store } = setup(engine);
    await settled(store, { pa: 6 });
    engine.add("pa", [register(eventLog("pa"), "a2")]);
    engine.drop();
    await settled(store, { pa: 1 });
    expect(view(store, "pa").log).toBe(1);
  });

  it("marks a project the last whole list did not have as born", async () => {
    const { engine } = engineWith("pa");
    const { store } = setup(engine);
    await settled(store, { pa: 1 });
    engine.add("pb", [register(eventLog("pb"), "a1")]);
    engine.drop();
    await settled(store, { pa: 1, pb: 1 });
    expect(view(store, "pb").born).toBe(true);
    expect(view(store, "pa").born).toBeUndefined();

    engine.create("pc", [register(eventLog("pc"), "a1")]);
    await settled(store, { pc: 1 });
    expect(view(store, "pc").born).toBe(true);
  });

  // Breaks if a project is called new where the engine's logs are not the ones the page read.
  it.each([
    [
      "a log it had started over",
      (engine: Engine) => {
        const project = engine.projects.get("pa");
        if (project) project.log = [];
      },
    ],
    ["a project it had is gone", (engine: Engine) => engine.projects.delete("pa")],
  ])("calls no project born after %s", async (_, spoil) => {
    const { engine } = engineWith("pa");
    const { store } = setup(engine);
    await settled(store, { pa: 1 });
    spoil(engine);
    engine.add("pb", [register(eventLog("pb"), "a1")]);
    engine.drop();
    await settled(store, { pb: 1 });
    expect(view(store, "pb").born).toBeUndefined();
  });

  it("adds, removes and renames projects from the new registry", async () => {
    const { engine } = engineWith("pa", "pb");
    const { store } = setup(engine);
    await settled(store, { pa: 1, pb: 1 });
    engine.projects.delete("pb");
    (engine.projects.get("pa") as { name: string }).name = "Renamed";
    engine.add("pc", [register(eventLog("pc"), "a1")]);
    engine.drop();
    await settled(store, { pa: 1, pc: 1 });
    expect([...store.getState().projects.keys()]).toEqual(["pa", "pc"]);
    expect(view(store, "pa").name).toBe("Renamed");
    expect(selectScopedAgents(store.getState()).map((a) => a.projectId)).toEqual(["pa", "pc"]);
  });

  it("keeps the last view while the engine is away, with growing delays", async () => {
    const { engine } = engineWith("pa");
    const { store, delays } = setup(engine);
    await settled(store, { pa: 1 });
    engine.down = true;
    engine.drop();
    await vi.waitFor(() => expect(delays.length).toBeGreaterThan(3));
    expect(delays.slice(0, 4)).toEqual([0, 500, 1000, 2000]);
    expect(store.getState().connection).toBe("stale");
    expect(view(store, "pa").connection).toBe("stale");
    expect(view(store, "pa").state).not.toBeNull();
    engine.down = false;
    await settled(store, { pa: 1 });
    expect(store.getState().connection).toBe("live");
  });
});

describe("frames", () => {
  it("adds a project announced after the registry", async () => {
    const { engine } = engineWith("pa");
    const { store } = setup(engine);
    await settled(store, { pa: 1 });
    const events = heard(store);
    engine.create("pc", [register(eventLog("pc"), "a1")]);
    await settled(store, { pa: 1, pc: 1 });
    sameState(engine, store, "pc");
    expect(view(store, "pc").name).toBe("Project pc");
    expect(events.length).toBeLessThanOrEqual(1);
  });

  it("reads a project again after a gap, and only that one", async () => {
    const { engine, emit } = engineWith("pa", "pb");
    const { store } = setup(engine);
    await settled(store, { pa: 1, pb: 1 });
    miss(engine, emit.pa, 300);
    const sent = engine.requests.length;
    engine.gap("pa");
    await settled(store, { pa: 301, pb: 1 });
    expect(requestsSince(engine, sent)).toEqual([
      "/v1/projects/pa/snapshot",
      range("pa", 102, 301),
    ]);
    sameState(engine, store, "pa");
  });

  it("drops a read that a gap supersedes", async () => {
    const { engine, emit } = engineWith("pa");
    const snapshot = engine.hold(isSnapshot, { computeFirst: true });
    const { store } = setup(engine);
    await vi.waitFor(() => expect(snapshot.held()).toBe(1));
    miss(engine, emit.pa, 300);
    engine.gap("pa");
    await vi.waitFor(() => expect(engine.aborted).toContain("/v1/projects/pa/snapshot"));
    snapshot.release();
    await settled(store, { pa: 301 });
    sameState(engine, store, "pa");
  });

  it("discards a superseded read that is answered all the same", async () => {
    const { engine, emit } = engineWith("pa");
    let answer: (() => void) | undefined;
    // A first snapshot that ignores its abort and answers late, with what was true then.
    const late: typeof fetch = async (input, init) => {
      if (!isSnapshot(String(input)) || answer) return engine.fetch(input, init);
      const response = await engine.fetch(input, { ...init, signal: null });
      await new Promise<void>((resolve) => {
        answer = resolve;
      });
      return response;
    };
    // A watch reads no tail, so nothing but the discard stands between that answer and the store.
    const { store } = setup(engine, { fetch: late, surface: "watch" });
    await vi.waitFor(() => expect(answer).toBeDefined());
    miss(engine, emit.pa, 300);
    engine.gap("pa");
    await settled(store, { pa: 301 });
    const current = view(store, "pa");
    answer?.();
    await quiet();
    expect(view(store, "pa")).toBe(current);
  });

  it("reconnects after slow_consumer and reads what it missed", async () => {
    const { engine, emit } = engineWith("pa");
    const { store } = setup(engine);
    await settled(store, { pa: 1 });
    miss(engine, emit.pa, 2);
    engine.slowConsumer();
    await settled(store, { pa: 3 });
    expect(engine.cityUrls).toHaveLength(2);
    expect(engine.snapshotUrls).toHaveLength(1);
  });

  it("reads the range a heartbeat shows was missed, and nothing for a known head", async () => {
    const { engine, emit } = engineWith("pa");
    const { store } = setup(engine);
    await settled(store, { pa: 1 });
    const events = heard(store);
    const sent = engine.requests.length;
    engine.heartbeat();
    await quiet();
    expect(requestsSince(engine, sent)).toEqual([]);
    miss(engine, emit.pa, 2);
    engine.heartbeat();
    await settled(store, { pa: 3 });
    expect(requestsSince(engine, sent)).toEqual([range("pa", 2, 3)]);
    expect(events).toEqual([
      ["pa", 2, false],
      ["pa", 3, false],
    ]);
  });

  it("reads what a skipped sequence left out, then applies the live event", async () => {
    const { engine, emit } = engineWith("pa");
    const { store } = setup(engine);
    await settled(store, { pa: 1 });
    const events = heard(store);
    miss(engine, emit.pa, 1);
    engine.publish(...filler(emit.pa, 1));
    await settled(store, { pa: 3 });
    expect(events).toEqual([
      ["pa", 2, false],
      ["pa", 3, true],
    ]);
    sameState(engine, store, "pa");
  });

  it("drops an event at or below the cursor", async () => {
    const { engine } = engineWith("pa");
    const { store } = setup(engine);
    await settled(store, { pa: 1 });
    const before = view(store, "pa");
    const events = heard(store);
    engine.send("event", engine.log("pa")[0]);
    await quiet();
    expect(view(store, "pa")).toBe(before);
    expect(events).toEqual([]);
  });

  it.each([
    ["not JSON", "event: event\ndata: {oops\n\n"],
    ["not a frame", sse("event", { type: "nonsense" })],
  ])("reconnects and reads every project again after data that is %s", async (_name, text) => {
    const { engine } = engineWith("pa", "pb");
    const { store } = setup(engine);
    await settled(store, { pa: 1, pb: 1 });
    engine.raw(text);
    await vi.waitFor(() => expect(engine.snapshotUrls).toHaveLength(4));
    await settled(store, { pa: 1, pb: 1 });
    expect(engine.cityUrls).toHaveLength(2);
  });

  it("holds at most 1,000 events, dropping the largest project's and reading it again", async () => {
    const { engine, emit } = engineWith("pa", "pb");
    const snapshots = engine.hold(isSnapshot, { computeFirst: true });
    const { store } = setup(engine);
    const events = heard(store);
    await vi.waitFor(() => expect(snapshots.held()).toBe(2));
    engine.publish(...filler(emit.pa, 900));
    engine.publish(...filler(emit.pb, 101));
    await quiet();
    snapshots.release();
    await settled(store, { pa: 901, pb: 102 });
    sameState(engine, store, "pa");
    sameState(engine, store, "pb");
    // pa's 900 were dropped, so it was read again; pb's were applied from the buffer.
    expect(engine.snapshotUrls.filter((url) => url.includes("/pa/"))).toHaveLength(2);
    expect(engine.snapshotUrls.filter((url) => url.includes("/pb/"))).toHaveLength(1);
    expect(events).toEqual(span(2, 102).map((n) => ["pb", n, true]));
  });
});

describe("an engine that keeps closing the stream", () => {
  it("is asked again ever more slowly until the stream holds", async () => {
    const { engine } = engineWith("pa");
    const registry = sse("registry", {
      projects: [{ id: "pa", name: "Project pa", builtin: false, head: 1 }],
      computedAt: at(30),
    });
    const { store, delays } = setup(engine);
    await settled(store, { pa: 1 });
    engine.fail(isStream, () => new Response(registry), 4);
    engine.drop();
    await vi.waitFor(() => expect(engine.cityUrls).toHaveLength(6));
    expect(delays).toEqual([0, 500, 1000, 2000, 4000]);
    await settled(store, { pa: 1 });
    engine.heartbeat();
    await quiet();
    engine.drop();
    await vi.waitFor(() => expect(engine.cityUrls).toHaveLength(7));
    expect(delays.at(-1)).toBe(0);
  });
});

describe("failures of one project", () => {
  it.each<[string, () => Response, string]>([
    ["is not a snapshot", () => new Response("{}"), "bad_response"],
    ["is not JSON", () => new Response("<html>"), "bad_response"],
    ["is not found", failing(404), "unknown_project"],
  ])("fails only that project when its snapshot %s", async (_name, respond, error) => {
    const { engine, emit } = engineWith("pa", "pb");
    engine.fail((url) => url.includes("/pa/snapshot"), respond);
    const { store, delays } = setup(engine);
    await settled(store, { pb: 1 });
    await vi.waitFor(() =>
      expect(view(store, "pa")).toMatchObject({ connection: "failed", error }),
    );
    expect(view(store, "pa").state).toBeNull();
    expect(store.getState()).toMatchObject({ connection: "live", error: null, partial: true });
    engine.publish(emit.pa("agent.connected", {}, { agentId: "a1" }));
    engine.publish(emit.pb("agent.connected", {}, { agentId: "a1" }));
    await settled(store, { pb: 2 });
    expect(view(store, "pa").cursor).toBe(0);
    expect(engine.snapshotUrls).toHaveLength(2);
    expect(delays).toEqual([]);
  });

  it("fails an empty project whose snapshot lacks what the store reads", async () => {
    const { engine } = engineWith();
    engine.add("pa");
    engine.fail(isSnapshot, () => {
      const state = { projectId: "pa", head: 0 };
      return new Response(
        JSON.stringify({
          projectId: "pa",
          cursor: 0,
          reducerVersion: engine.reducerVersion,
          stateHash: "0".repeat(64),
          state,
          attention: [],
          computedAt: at(30),
        }),
      );
    });
    const { store } = setup(engine);
    await vi.waitFor(() =>
      expect(view(store, "pa")).toMatchObject({ connection: "failed", error: "bad_response" }),
    );
    expect(view(store, "pa").state).toBeNull();
  });

  it("fails a project whose reducer is another version", async () => {
    const { engine } = engineWith("pa");
    engine.reducerVersion += 1;
    const { store } = setup(engine);
    await vi.waitFor(() => expect(view(store, "pa").error).toBe("reducer_mismatch"));
  });

  it("retries a 503 while the others go live", async () => {
    const { engine } = engineWith("pa", "pb");
    engine.fail((url) => url.includes("/pa/snapshot"), failing(503), 3);
    const { store, delays } = setup(engine);
    await settled(store, { pa: 1, pb: 1 });
    expect(delays).toEqual([0, 500, 1000]);
  });
});

describe("what is known before the projects are read", () => {
  it("never shows a live city that looks complete", async () => {
    const { engine } = engineWith("pa", "pb");
    const store = createCityStore({ now: () => NOW });
    const seen: [number, boolean][] = [];
    store.subscribe((s) => {
      if (s.connection === "live") seen.push([s.projects.size, s.partial]);
    });
    running.push(
      startCitySync({
        store,
        secret: SECRET,
        surface: "browser",
        fetch: engine.fetch,
      }),
    );
    await settled(store, { pa: 1, pb: 1 });
    expect(seen[0]).toEqual([2, true]);
    expect(seen.at(-1)).toEqual([2, false]);
    expect(seen.filter(([size, partial]) => size < 2 && !partial)).toEqual([]);
  });
});

describe("the audience", () => {
  it("is named on the stream as the window starts", async () => {
    const { engine } = engineWith("pa", "pb");
    const { store } = setup(engine, { audience: { selected: "pb", observer: true } });
    await settled(store, { pa: 1, pb: 1 });
    expect(engine.cityUrls).toEqual(["/v1/attention/events?view=city&selected=pb&observer=true"]);
  });

  it("reconnects for a change, keeping what it holds, and not for the same one", async () => {
    const { engine } = engineWith("pa", "pb");
    const { store, sync, delays } = setup(engine);
    await settled(store, { pa: 1, pb: 1 });
    const before = view(store, "pa").state;

    sync.setAudience({ observer: false });
    await quiet();
    expect(engine.cityUrls).toHaveLength(1);

    sync.setAudience({ selected: "pa", observer: false });
    await vi.waitFor(() => expect(engine.cityUrls).toHaveLength(2));
    await settled(store, { pa: 1, pb: 1 });
    sync.setAudience({ selected: "pa", observer: true });
    await vi.waitFor(() => expect(engine.cityUrls).toHaveLength(3));
    await settled(store, { pa: 1, pb: 1 });

    expect(engine.cityUrls.slice(1)).toEqual([
      "/v1/attention/events?view=city&selected=pa",
      "/v1/attention/events?view=city&selected=pa&observer=true",
    ]);
    expect(engine.openStreams).toBe(1);
    expect(engine.snapshotUrls).toHaveLength(2);
    expect(view(store, "pa").state).toBe(before);
    expect(delays).toEqual([]);
  });

  /** Every connection the city, the whole or a project, has said since this was called. */
  function connections(store: Store) {
    const said = new Set<string>();
    store.subscribe((s) => {
      said.add(s.connection);
      for (const found of s.projects.values()) said.add(found.connection);
    });
    return said;
  }

  const isCity = (url: string) => url.includes("view=city");
  const isStale = (store: Store) =>
    store.getState().connection === "stale" && view(store, "pa").connection === "stale";

  // A reconnect the page asks for is not contact lost: nothing is to flash or be dropped.
  it("calls nothing stale over a reconnect it asks for, also with news to catch up", async () => {
    const { engine, emit: emits } = engineWith("pa", "pb");
    const { store, sync } = setup(engine);
    await settled(store, { pa: 1, pb: 1 });
    const said = connections(store);
    const stream = engine.hold(isCity);

    sync.setAudience({ selected: "pa", observer: false });
    await vi.waitFor(() => expect(stream.held()).toBe(1));
    engine.append(register(emits.pa as Emit, "a2"));
    stream.release();
    await settled(store, { pa: 2, pb: 1 });
    expect([...said]).toEqual(["live"]);
  });

  it("calls everything stale once the new stream has not registered within 1 s", async () => {
    const { engine } = engineWith("pa");
    const { store, sync } = setup(engine);
    await settled(store, { pa: 1 });
    const stream = engine.hold(isCity);
    const asked = performance.now();

    sync.setAudience({ observer: true });
    await vi.waitFor(() => expect(stream.held()).toBe(1));
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(store.getState().connection).toBe("live");
    await vi.waitFor(() => expect(isStale(store)).toBe(true), { timeout: 3000 });
    expect(performance.now() - asked).toBeGreaterThan(900);

    stream.release();
    await settled(store, { pa: 1 });
  });

  // Asked twice before any stream has registered, the second does not start the second over.
  it("counts the 1 s from the last contact, not from the last thing asked", async () => {
    const { engine } = engineWith("pa");
    const { store, sync } = setup(engine);
    await settled(store, { pa: 1 });
    const stream = engine.hold(isCity);
    const asked = performance.now();

    sync.setAudience({ observer: true });
    await new Promise((resolve) => setTimeout(resolve, 700));
    sync.setAudience({ selected: "pa", observer: true });
    await vi.waitFor(() => expect(isStale(store)).toBe(true), { timeout: 3000 });
    expect(performance.now() - asked).toBeLessThan(1500);
    stream.release();
    await settled(store, { pa: 1 });
  });

  it("calls everything stale at once when the new stream fails", async () => {
    const { engine } = engineWith("pa");
    const { store, sync } = setup(engine);
    await settled(store, { pa: 1 });
    const said = connections(store);
    engine.fail(isCity, () => new Response(null, { status: 503 }));
    const asked = performance.now();

    sync.setAudience({ observer: true });
    await vi.waitFor(() => expect([...said]).toContain("stale"));
    expect(performance.now() - asked).toBeLessThan(500);
    await settled(store, { pa: 1 });
  });

  it.each([
    [
      "a read of what it missed fails",
      (engine: Engine, emit: Emit) => {
        engine.append(register(emit, "a2"));
        engine.fail(isTimeline, () => new Response(null, { status: 503 }));
      },
    ],
    [
      "the log has started over",
      (engine: Engine) => {
        const project = engine.projects.get("pa");
        if (project) project.log = [];
      },
    ],
  ])("marks the project stale at once where %s, over such a reconnect", async (_, spoil) => {
    const { engine, emit: emits } = engineWith("pa");
    const { store, sync } = setup(engine);
    await settled(store, { pa: 1 });
    const said = connections(store);
    const stream = engine.hold(isCity);
    sync.setAudience({ observer: true });
    await vi.waitFor(() => expect(stream.held()).toBe(1));
    spoil(engine, emits.pa as Emit);
    const asked = performance.now();
    stream.release();
    await vi.waitFor(() => expect([...said]).toContain("stale"));
    expect(performance.now() - asked).toBeLessThan(500);
    await vi.waitFor(() => expect(view(store, "pa").connection).toBe("live"));
  });

  it("calls a project stale that cannot be caught up within 1 s", async () => {
    const { engine, emit: emits } = engineWith("pa", "pb");
    const { store, sync } = setup(engine);
    await settled(store, { pa: 1, pb: 1 });
    const stream = engine.hold(isCity);
    sync.setAudience({ observer: true });
    await vi.waitFor(() => expect(stream.held()).toBe(1));
    engine.append(register(emits.pa as Emit, "a2"));
    const read = engine.hold(isTimeline);
    stream.release();
    await vi.waitFor(() => expect(read.held()).toBe(1));
    expect(view(store, "pa").connection).toBe("live");
    await vi.waitFor(() => expect(view(store, "pa").connection).toBe("stale"), { timeout: 3000 });
    expect(view(store, "pb").connection).toBe("live");
    read.release();
    await settled(store, { pa: 2, pb: 1 });
  });

  it("aborts the reads of the audience it replaces", async () => {
    const { engine } = engineWith("pa");
    const snapshot = engine.hold(isSnapshot);
    const { store, sync } = setup(engine);
    await vi.waitFor(() => expect(snapshot.held()).toBe(1));
    sync.setAudience({ observer: true });
    await vi.waitFor(() => expect(engine.cityUrls).toHaveLength(2));
    expect(engine.aborted).toEqual(["/v1/projects/pa/snapshot"]);
    await vi.waitFor(() => expect(snapshot.held()).toBe(1));
    snapshot.release();
    await settled(store, { pa: 1 });
  });

  it("names a selected project once it exists", async () => {
    const { engine } = engineWith("pa");
    const { store, delays } = setup(engine, { audience: { selected: "pz", observer: false } });
    await settled(store, { pa: 1 });
    const waited = delays.length;
    expect(engine.cityUrls.map((url) => url.includes("selected=pz"))).toEqual([true, false]);
    engine.create("pz");
    await vi.waitFor(() => expect(engine.cityUrls).toHaveLength(3));
    await settled(store, { pa: 1, pz: 0 });
    expect(engine.cityUrls[2]).toContain("selected=pz");
    expect(delays).toHaveLength(waited);
    expect(engine.openStreams).toBe(1);
  });

  it("connects without a selected project the engine does not have", async () => {
    const { engine } = engineWith("pa");
    const { store } = setup(engine, { audience: { selected: "gone", observer: false } });
    await settled(store, { pa: 1 });
    expect(engine.cityUrls).toEqual([
      "/v1/attention/events?view=city&selected=gone",
      "/v1/attention/events?view=city",
    ]);
  });
});

describe("a watch", () => {
  it("reads no timeline and keeps no events", async () => {
    const { engine, emit } = engineWith("pa");
    miss(engine, emit.pa, 3);
    engine.snapshotAt.set("pa", 2);
    const { store } = setup(engine, { surface: "watch" });
    await settled(store, { pa: 4 });
    engine.publish(...filler(emit.pa, 1));
    await settled(store, { pa: 5 });
    miss(engine, emit.pa, 1);
    engine.drop();
    await settled(store, { pa: 6 });
    miss(engine, emit.pa, 1);
    engine.heartbeat();
    await settled(store, { pa: 7 });

    for (const url of engine.cityUrls) expect(url).toContain("observer=true");
    expect(engine.timelineUrls).toEqual([]);
    expect(view(store, "pa").recent).toEqual({ status: "unavailable", events: [] });
    sameState(engine, store, "pa");
  });
});

// M11.19: an engine without the view is not followed one project at a time. Such an engine takes
// any project stream for a window that can answer, and the city is the only live view.
describe("an engine without the city view", () => {
  it.each(["browser", "desktop", "watch"] as const)(
    "is refused on the %s surface, with no second stream or read",
    async (surface) => {
      const { engine } = engineWith("pa", "unsorted");
      engine.old = true;
      const { store, sync } = setup(engine, {
        surface,
        audience: { selected: "pa", observer: false },
      });
      await vi.waitFor(() => expect(store.getState().connection).toBe("failed"));
      sync.setAudience({ observer: true });
      await quiet();
      expect(store.getState()).toMatchObject({ mode: "single", error: "bad_response" });
      expect(store.getState().projects.size).toBe(0);
      expect(engine.requests).toHaveLength(1);
      expect(engine.openStreams).toBe(0);
    },
  );

  it.each<[string, () => Response]>([
    ["an invalid first frame", () => new Response(sse("snapshot", { nonsense: true }))],
    [
      "a list of projects that are none",
      () => new Response(sse("snapshot", { projects: [null], computedAt: at(30) })),
    ],
    ...[
      { projectId: "pa", attention: [] },
      { projectId: "pa", name: "A", attention: [null] },
    ].map((row): [string, () => Response] => [
      `a project row like ${JSON.stringify(row)}`,
      () => new Response(sse("snapshot", { projects: [row], computedAt: at(30) })),
    ]),
    [
      "a snapshot with no time",
      () => new Response(sse("snapshot", { projects: [], computedAt: "soon" })),
    ],
    ["a first frame that is not JSON", () => new Response("event: snapshot\ndata: {\n\n")],
    ["a stream that ends at once", () => new Response("")],
    ["an error", failing(503)],
  ])("is not what %s means", async (_name, respond) => {
    const { engine } = engineWith("pa");
    engine.fail((url) => url.includes("view=city"), respond);
    const { store } = setup(engine);
    const modes = new Set<string>();
    store.subscribe((s) => modes.add(s.mode));
    await settled(store, { pa: 1 });
    expect(modes).not.toContain("single");
    expect(store.getState().mode).toBe("city");
  });
});

describe("a session that is over", () => {
  it.each<[string, (url: string) => boolean]>([
    ["the city stream", isStream],
    ["a snapshot", isSnapshot],
    ["a tail", isTimeline],
  ])("clears all state on 401 from %s", async (_name, match) => {
    const { engine } = engineWith("pa", "pb");
    engine.fail(match, failing(401));
    const { store } = setup(engine);
    await vi.waitFor(() => expect(store.getState().error).toBe("unauthorized"));
    expect(store.getState()).toMatchObject({ connection: "failed", partial: false });
    expect(store.getState().projects.size).toBe(0);
    expect(selectScopedAgents(store.getState())).toEqual([]);
    const sent = engine.requests.length;
    const state = store.getState();
    await quiet();
    expect(engine.requests).toHaveLength(sent);
    expect(store.getState()).toBe(state);
    expect(engine.openStreams).toBe(0);
  });

  it("clears what was live when the session is revoked", async () => {
    const { engine } = engineWith("pa");
    const { store } = setup(engine);
    await settled(store, { pa: 1 });
    engine.revoked = true;
    engine.drop();
    await vi.waitFor(() => expect(store.getState().error).toBe("unauthorized"));
    expect(store.getState().projects.size).toBe(0);
  });
});

describe("stop", () => {
  /** Stops while a matching request is unanswered; nothing may touch the store afterwards. */
  async function stopDuring(
    engine: Engine,
    match: (url: string) => boolean,
    options: Partial<CitySyncOptions> = {},
    provoke?: (store: Store) => Promise<void>,
  ) {
    const early = provoke ? undefined : engine.hold(match);
    const { store, sync } = setup(engine, options);
    await provoke?.(store);
    const hold = early ?? engine.hold(match);
    if (provoke) engine.drop();
    await vi.waitFor(() => expect(hold.held()).toBeGreaterThan(0));
    await sync.stop();
    const state = store.getState();
    const sent = engine.requests.length;
    expect(engine.aborted.some(match)).toBe(true);
    hold.release();
    await quiet();
    expect(store.getState()).toBe(state);
    expect(engine.requests).toHaveLength(sent);
    expect(engine.openStreams).toBe(0);
  }

  it.each<[string, (url: string) => boolean]>([
    ["the city stream request", isStream],
    ["a snapshot", isSnapshot],
    ["a tail", isTimeline],
  ])("cancels %s", async (_name, match) => {
    await stopDuring(engineWith("pa", "pb").engine, match);
  });

  it("cancels a missed range", async () => {
    const { engine, emit } = engineWith("pa");
    await stopDuring(engine, isTimeline, {}, async (store) => {
      await settled(store, { pa: 1 });
      miss(engine, emit.pa, 2);
    });
  });

  it("cancels a tail retry", async () => {
    const { engine } = engineWith("pa");
    const tail = failThenHold(engine);
    const { store, sync } = setup(engine);
    await settled(store, { pa: 1 });
    await vi.waitFor(() => expect(tail().held()).toBe(1));
    await sync.stop();
    const state = store.getState();
    tail().release();
    await quiet();
    expect(store.getState()).toBe(state);
    expect(engine.aborted.some(isTimeline)).toBe(true);
  });

  it("resolves while waiting to reconnect", async () => {
    const { engine } = engineWith("pa");
    engine.down = true;
    const waits: number[] = [];
    const { sync } = setup(engine, {
      sleep: (ms, signal) => {
        waits.push(ms);
        return new Promise((_resolve, reject) => {
          signal.addEventListener("abort", () => reject(signal.reason));
        });
      },
    });
    await vi.waitFor(() => expect(waits).toHaveLength(1));
    await sync.stop();
  });

  it("applies nothing more when a listener stops it", async () => {
    const { engine, emit } = engineWith("pa");
    const { store, sync } = setup(engine);
    await settled(store, { pa: 1 });
    let calls = 0;
    store.onEvent(() => {
      calls += 1;
      void sync.stop();
    });
    engine.publish(...filler(emit.pa, 3));
    await quiet();
    expect(calls).toBe(1);
    expect(view(store, "pa").cursor).toBe(2);
  });
});

// M11.43: the header says how old the picture is, from the last time the engine was heard.
describe("the time of the last contact", () => {
  it("is that of the last frame heard, a heartbeat too, not of noticing the loss", async () => {
    const engine = new FakeCityEngine();
    const a = eventLog("pa");
    engine.add("pa", [register(a, "a1")]);
    let clock = NOW;
    const store = createCityStore({ now: () => clock });
    setup(engine, { store });
    await settled(store, { pa: 1 });

    clock = NOW + 5_000;
    engine.publish(a("agent.connected", {}, { agentId: "a1" }));
    await settled(store, { pa: 2 });
    clock = NOW + 20_000;
    engine.heartbeat();
    await new Promise((done) => setTimeout(done, 20));
    // Nothing is written for it while the engine is there.
    expect(store.getState().contactAt).toBeUndefined();

    clock = NOW + 60_000;
    engine.hold(isStream);
    engine.drop();
    await vi.waitFor(() => expect(store.getState().connection).toBe("stale"));
    expect(store.getState().contactAt).toBe(NOW + 20_000);
  });

  it("is not that of an answer nothing could be read from", async () => {
    const engine = new FakeCityEngine();
    engine.add("pa", [register(eventLog("pa"), "a1")]);
    let clock = NOW;
    const store = createCityStore({ now: () => clock });
    setup(engine, { store });
    await settled(store, { pa: 1 });

    clock = NOW + 60_000;
    engine.fail(isStream, () => new Response("event: registry\ndata: {oops\n\n"), 1_000);
    engine.drop();
    await vi.waitFor(() => expect(engine.cityUrls.length).toBeGreaterThan(3));
    await vi.waitFor(() => expect(store.getState().connection).toBe("stale"));
    expect(store.getState().contactAt).toBe(NOW);
  });
});

// M11.45: the waits on a project's requests stop where the city last knew them.
describe("until when each project was up to date", () => {
  it("is the time of its first snapshot while what came after it is still to be read", async () => {
    const { engine, emit } = engineWith("pa");
    let clock = NOW;
    const store = createCityStore({ now: () => clock });
    const snapshot = engine.hold(isSnapshot, { computeFirst: true });
    setup(engine, { store });
    await vi.waitFor(() => expect(snapshot.held()).toBe(1));
    // Something happens that the snapshot under way does not have, and reading it stalls.
    engine.append(emit.pa("agent.connected", {}, { agentId: "a1" }));
    engine.heartbeat();
    await quiet();
    engine.hold(isTimeline);
    clock = NOW + 5_000;
    snapshot.release();
    await vi.waitFor(() => expect(view(store, "pa").state).not.toBeNull());
    await quiet();
    expect(view(store, "pa")).toMatchObject({ connection: "loading", knownAt: NOW + 5_000 });
  });

  it("is its own time where it was behind already, and the loss where not", async () => {
    const { engine } = engineWith("pa", "pb");
    let clock = NOW;
    const store = createCityStore({ now: () => clock });
    setup(engine, { store });
    await settled(store, { pa: 1, pb: 1 });

    clock = NOW + 10_000;
    engine.fail((url) => isSnapshot(url) && url.includes("/pa/"), failing(503), 1_000);
    engine.gap("pa");
    await vi.waitFor(() => expect(view(store, "pa").connection).toBe("stale"));
    clock = NOW + 20_000;
    engine.heartbeat();
    await new Promise((done) => setTimeout(done, 20));
    expect(view(store, "pb").knownAt).toBeUndefined();

    clock = NOW + 60_000;
    const gate = engine.hold(isStream);
    engine.drop();
    await vi.waitFor(() => expect(store.getState().connection).toBe("stale"));
    expect(view(store, "pa").knownAt).toBe(NOW + 10_000);
    // Not the last word, at NOW + 20 s: its cards counted on since, and do not go back (M11.58).
    expect(view(store, "pb").knownAt).toBe(NOW + 60_000);

    // The engine is back: what it brings up to date counts on from now.
    gate.release();
    await vi.waitFor(() => expect(view(store, "pb").connection).toBe("live"));
    expect(view(store, "pb").knownAt).toBeUndefined();
    expect(view(store, "pa").knownAt).toBe(NOW + 10_000);
  });
});

// M11.54: an engine that hangs closes nothing, so silence is all the page can go by.
describe("an engine that hangs", () => {
  /** Time the clock counted and no timer did. */
  let slept = 0;
  beforeEach(() => {
    vi.useFakeTimers({ now: NOW });
    slept = 0;
    const awake = Date.now.bind(Date);
    vi.spyOn(Date, "now").mockImplementation(() => awake() + slept);
  });
  afterEach(async () => {
    const stopped = Promise.all(running.splice(0).map((sync) => sync.stop()));
    await vi.advanceTimersByTimeAsync(10);
    await stopped;
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);
  /** As after sleep: the next timer to fire does so an hour past its time. */
  const sleepAnHour = () => {
    slept += 3_600_000;
  };

  function follow(engine: Engine) {
    const store = createCityStore({ now: () => Date.now() });
    const said = new Set<string>();
    store.subscribe((state) => said.add(state.connection));
    setup(engine, { store });
    return { store, said };
  }

  it("is given up after 45 s without a frame, and is followed again once it answers", async () => {
    const { engine } = engineWith("pa");
    const { store } = follow(engine);
    await wait(100);
    expect(store.getState().connection).toBe("live");

    engine.mute = true;
    await wait(44_000);
    expect(store.getState().connection).toBe("live");
    expect(engine.cityUrls).toHaveLength(1);

    await wait(2_000);
    expect(store.getState().connection).toBe("stale");
    expect(view(store, "pa").connection).toBe("stale");
    // When it was last heard, not when its silence was noticed.
    expect(store.getState().contactAt).toBeLessThan(NOW + 100);
    expect(engine.cityUrls).toHaveLength(2);
    expect(engine.openStreams).toBe(1);

    engine.mute = false;
    await wait(46_000);
    expect(store.getState().connection).toBe("live");
    expect(view(store, "pa").connection).toBe("live");
  });

  it("stays connected on heartbeats alone", async () => {
    const { engine } = engineWith("pa");
    const { store, said } = follow(engine);
    await wait(100);
    for (let i = 0; i < 40; i += 1) {
      await wait(15_000);
      engine.heartbeat();
    }
    await wait(100);
    expect(store.getState().connection).toBe("live");
    expect(said).not.toContain("stale");
    expect(engine.cityUrls).toHaveLength(1);
  });

  it("stays connected while a snapshot is still being read and frames come", async () => {
    const { engine } = engineWith("pa");
    engine.hold(isSnapshot);
    const { store } = follow(engine);
    for (let i = 0; i < 8; i += 1) {
      await wait(15_000);
      engine.heartbeat();
    }
    await wait(100);
    expect(store.getState().connection).toBe("live");
    expect(engine.cityUrls).toHaveLength(1);
  });

  it.each<[string, (engine: Engine) => () => void]>([
    [
      "is never answered",
      (engine) => {
        const held = engine.hold(isStream);
        return held.release;
      },
    ],
    [
      "is taken and sends nothing",
      (engine) => {
        engine.mute = true;
        return () => {
          engine.mute = false;
        };
      },
    ],
  ])("asks again where the first stream %s", async (_name, hang) => {
    const { engine } = engineWith("pa");
    const mend = hang(engine);
    const { store } = follow(engine);
    await wait(44_000);
    expect(engine.cityUrls).toHaveLength(1);
    await wait(2_000);
    expect(engine.cityUrls).toHaveLength(2);

    mend();
    await wait(46_000);
    expect(store.getState().connection).toBe("live");
    expect(view(store, "pa").connection).toBe("live");
  });

  it("is not blamed by a timer that fires an hour late, with a frame still to come", async () => {
    const { engine } = engineWith("pa");
    const { store, said } = follow(engine);
    await wait(100);
    await wait(44_000);
    sleepAnHour();
    await wait(2_000);
    // The engine slept too: its next heartbeat may be a full 15 s away.
    await wait(14_000);
    engine.heartbeat();
    await wait(100);
    expect(said).not.toContain("stale");
    expect(engine.cityUrls).toHaveLength(1);

    // From that frame the 45 s count as before.
    engine.mute = true;
    await wait(46_000);
    expect(store.getState().connection).toBe("stale");
  });

  // A hidden tab may run every timer late: that must not put the answer off for good.
  it("gets one more chance from a late timer, not one from each", async () => {
    const { engine } = engineWith("pa");
    const { store } = follow(engine);
    await wait(100);
    engine.mute = true;
    await wait(44_000);
    sleepAnHour();
    await wait(2_000);
    expect(store.getState().connection).toBe("live");
    sleepAnHour();
    await wait(20_000);
    expect(store.getState().connection).toBe("stale");
  });
});
