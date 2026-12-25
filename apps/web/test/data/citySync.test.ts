import { afterEach, describe, expect, it, vi } from "vitest";
import { createCityStore } from "../../src/data/city.ts";
import { startCitySync } from "../../src/data/citySync.ts";
import type { CitySync, CitySyncOptions } from "../../src/data/cityTypes.ts";
import { recentChanges } from "../../src/data/recent.ts";
import { eventLog, FakeCityEngine, NOW, register, SECRET } from "./fake-city-engine.ts";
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
    fallbackProjectId: "unsorted",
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
