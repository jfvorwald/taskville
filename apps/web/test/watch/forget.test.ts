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
const project = (n: number, agents: number[], more = false) => ({
  id: id(n),
  name: "Kite Fen",
  agents: agents.map(agent),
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

it("forgets the names and colours of those nobody tells of, and of no others", async () => {
  const relay = fakeRelay();
  const source = viewSource({ fetch: relay.fetch, onWake: () => () => {} });
  const store = createCityStore();
  const feed = source.start(store, { observer: false });
  await vi.advanceTimersByTimeAsync(0);
  const stream = relay.last().stream();
  /** Shows the rig, and names and colours everybody as the drawn page does. */
  const show = async (...rigs: unknown[]) => {
    stream.view({ rigs });
    await vi.advanceTimersByTimeAsync(0);
    for (const [projectId, held] of store.getState().projects) {
      if (held.state === null) continue;
      identifyOnPage(scopedAgents(held.state), "UTC");
      projectColor(projectId);
    }
  };
  const p = (n: number) => `r1:${id(n)}`;
  const named = (n: number, a: number) => identityOnPage(p(n), `r1:${id(a)}`) !== undefined;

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
  feed.stop();
});
