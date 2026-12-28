// M12.06: the page does not keep what nobody tells of any more, so that a rig whose IDs change
// does not make it slower for as long as it is open. All data is invented.
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { WatchAgent } from "../../../../packages/protocol/src/index.ts";
import { projectColor } from "../../src/city/agents/identity.ts";
import { createCityStore } from "../../src/data/city.ts";
import { identifyOnPage, identityOnPage, scopedAgents } from "../../src/data/naming.ts";
import { viewSource } from "../../src/watch/source.ts";
import { fakeRelay } from "./relay-stream.ts";

const id = (n: number): string => n.toString(16).padStart(16, "0");
const agent = (n: number): WatchAgent => ({ id: id(n), kind: "session", activity: "testing" });
const project = (n: number, agents: (number | WatchAgent)[], more = false) => ({
  id: id(n),
  name: "Kite Fen",
  agents: agents.map((one) => (typeof one === "number" ? agent(one) : one)),
  ...(more ? { more: true } : {}),
});
const rig = (projects: ReturnType<typeof project>[], more = false) => ({
  name: "Paper Tern",
  online: true,
  state: { sessionName: "Tern", projects, ...(more ? { more: true } : {}) },
});

const kept = new Map<string, string>();
const colours = () =>
  (JSON.parse(kept.get("taskville.projectColours.2") ?? "[]") as [string, number][]).map(
    ([projectId]) => projectId,
  );

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => void kept.set(key, value),
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const p = (n: number) => `r1:${id(n)}`;
const identity = (n: number, a: number) => identityOnPage(p(n), `r1:${id(a)}`);
const named = (n: number, a: number) => identity(n, a) !== undefined;

async function page() {
  const relay = fakeRelay();
  const store = createCityStore();
  const source = viewSource({ fetch: relay.fetch, onWake: () => () => {} });
  const feed = source.start(store, { observer: false });
  await vi.advanceTimersByTimeAsync(0);
  const stream = relay.last().stream();
  return {
    /** Shows the rig, and names and colours everybody as the drawn page does. */
    show: async (...rigs: unknown[]) => {
      stream.view({ rigs });
      await vi.advanceTimersByTimeAsync(0);
      for (const [projectId, held] of store.getState().projects) {
        if (held.state === null) continue;
        identifyOnPage(scopedAgents(held.state), "UTC");
        projectColor(projectId);
      }
    },
    stop: () => feed.stop(),
  };
}

it("forgets the names and colours of those nobody tells of, and of no others", async () => {
  const { show, stop } = await page();
  await show(rig([project(100, [1, 2]), project(200, [3])]));
  expect([named(100, 1), named(100, 2), named(200, 3)]).toEqual([true, true, true]);
  expect(colours()).toEqual([p(100), p(200)]);

  // Left out of a cut list, or of a silent rig: still told of.
  await show(rig([project(100, [1], true)], true));
  expect([named(100, 2), named(200, 3)]).toEqual([true, true]);
  expect(colours()).toEqual([p(100), p(200)]);
  await show({ name: "Paper Tern", online: false });
  expect([named(100, 1), named(100, 2), named(200, 3)]).toEqual([true, true, true]);
  expect(colours()).toEqual([p(100), p(200)]);

  // A whole list without them.
  await show(rig([project(100, [1])]));
  expect([named(100, 1), named(100, 2), named(200, 3)]).toEqual([true, false, false]);
  expect(colours()).toEqual([p(100)]);

  // IDs that change with every view leave nothing behind.
  for (let n = 1000; n < 1200; n += 2) await show(rig([project(n, [n + 1])]));
  expect(colours()).toEqual([p(1198)]);
  expect(named(1196, 1197)).toBe(false);
  stop();
});

it("keeps no more of those left out of a cut list than every rig could tell of at once", async () => {
  const { show, stop } = await page();
  const some = (from: number) => Array.from({ length: 200 }, (_, at) => from + at);
  const first = 100_000;
  // Seventeen lists of 200, each cut, each with other people.
  for (let at = 0; at < 17; at += 1) await show(rig([project(100, some(first + at * 200), true)]));
  // The last one told of, and the last 3,200 left out before it.
  expect(named(100, first + 16 * 200)).toBe(true);
  expect(named(100, first)).toBe(true);
  await show(rig([project(100, some(first + 17 * 200), true)]));
  expect([named(100, first + 199), named(100, first + 200)]).toEqual([false, true]);
  stop();
});

it("tells namesakes apart by the start each has now", async () => {
  const { show, stop } = await page();
  const from = (n: number, start?: string) => ({ ...agent(n), ...(start ? { start } : {}) });
  const other = from(2, "2026-12-28T08:06Z");
  await show(rig([project(100, [from(1, "2026-12-28T08:05Z"), other])]));
  expect([identity(100, 1)?.suffix, identity(100, 2)?.suffix]).toEqual(["08:05", "08:06"]);
  await show(rig([project(100, [from(1, "2026-12-28T08:09Z"), other])]));
  expect([identity(100, 1)?.suffix, identity(100, 2)?.suffix]).toEqual(["08:09", "08:06"]);
  await show(rig([project(100, [from(1), other])]));
  expect(identity(100, 1)).toMatchObject({ from: "sign" });
  stop();
});
