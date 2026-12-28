// M12.03 (#685), the milestone's first test. The engine holds a permission request for up to 90
// seconds when somebody watches who could answer it. A publisher must never count as that
// somebody: it uses the CLI token and it reads as an observer, so two things would have to go
// wrong at once.

import { setTimeout as sleep } from "node:timers/promises";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type Publisher, start } from "../../src/watch/publisher.ts";
import {
  between,
  permissionHook,
  putKey,
  rigKey,
  type TestEngine,
  testEngine,
  testRelay,
} from "./helpers.ts";

const cleanup: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

const WAIT = { timeout: 20_000, interval: 50 };

/** An engine with one project, a relay, and the publisher once it has sent its first state. */
async function watched(change?: (engine: TestEngine) => Promise<Parameters<typeof between>[1]>) {
  const engine = await testEngine();
  cleanup.push(() => engine.remove());
  const root = await engine.project("kite-fen", "Kite Fen");
  const proxy = change === undefined ? undefined : await between(engine, await change(engine));
  if (proxy !== undefined) cleanup.push(() => proxy.close());
  const relay = await testRelay();
  cleanup.push(() => relay.close());
  putKey(engine.home, rigKey());
  const publisher: Publisher = start({
    home: engine.home,
    relay: relay.url,
    names: { projects: {} },
  });
  cleanup.push(() => publisher.stop());
  await vi.waitFor(() => expect(relay.states().length).toBeGreaterThan(0), WAIT);
  return { engine, root, relay, publisher, proxy };
}

/**
 * Sends a permission request and says whether the hook got its answer or is still held. A held one
 * stays held for 90 seconds, so ten tell the two apart on a busy computer too.
 */
async function arrive(engine: TestEngine, root: string): Promise<"terminal" | "held"> {
  const response = engine.permission(permissionHook(root)).then(
    async (answered) => {
      expect(answered.status).toBe(200);
      // An answer that decides nothing: the terminal shows its own prompt.
      expect(await answered.text()).not.toContain("decision");
      return "terminal" as const;
    },
    // The engine closed under a held request at the end of the test.
    () => "held" as const,
  );
  return Promise.race([response, sleep(10_000, "held" as const, { ref: false })]);
}

/** The `answerable` flags of the project's recorded requests. */
async function answerable(engine: TestEngine): Promise<boolean[]> {
  const { state } = await engine.api<{
    state: { requests: Record<string, { answerable: boolean }> };
  }>("GET", "/v1/projects/kite-fen/snapshot");
  return Object.values(state.requests).map((request) => request.answerable);
}

describe("a permission request while the publisher runs and no window is open", {
  timeout: 60_000,
}, () => {
  it("goes back to the terminal at once, and the watch shows that somebody is asked", async () => {
    const { engine, root, relay } = await watched();
    expect(await arrive(engine, root)).toBe("terminal");
    expect(await answerable(engine)).toEqual([false]);
    await vi.waitFor(() => expect(relay.states().at(-1)).toContain('"needs_you"'), WAIT);
  });

  it("is asked for with the CLI token and as an observer, and only ever read", async () => {
    const { proxy, engine, root } = await watched(async () => ({}));
    await arrive(engine, root);
    const asked = proxy?.asked ?? [];
    expect(asked.map((entry) => entry.path)).toContain(
      "/v1/attention/events?view=city&observer=true",
    );
    for (const entry of asked) {
      expect(entry.method).toBe("GET");
      expect(entry.headers.authorization).toMatch(/^Bearer /);
      expect(entry.headers["x-taskville-session"]).toBeUndefined();
    }
  });

  it.each([
    ["only the credential went wrong", { paired: true, dropObserver: false }],
    ["only the observer mark went wrong", { paired: false, dropObserver: true }],
  ])("still goes to the terminal when %s", async (_name, { paired, dropObserver }) => {
    const { engine, root } = await watched(async (running) => ({
      ...(paired ? { session: await running.pair() } : {}),
      dropObserver,
    }));
    expect(await arrive(engine, root)).toBe("terminal");
    expect(await answerable(engine)).toEqual([false]);
  });

  it("is held when both go wrong, so the tests above can fail", async () => {
    const { engine, root } = await watched(async (running) => ({
      session: await running.pair(),
      dropObserver: true,
    }));
    expect(await arrive(engine, root)).toBe("held");
    expect(await answerable(engine)).toEqual([true]);
  });
});
