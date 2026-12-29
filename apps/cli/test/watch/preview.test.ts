// What `taskville watch` needs of the publisher (M12.05): the bytes it would send, shown before
// anything is sent and made by the code that sends them; names that change while it runs; and a
// gate that stops every send.

import { existsSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Names } from "../../src/watch/names.ts";
import { type PublisherOptions, preview, start } from "../../src/watch/publisher.ts";
import { between, permissionHook, putKey, rigKey, testEngine, testRelay } from "./helpers.ts";

const cleanup: (() => unknown)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

const WAIT = { timeout: 20_000, interval: 50 };
const quiet = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const NAMES = { projects: { "kite-fen": "Paper Tern" } };

async function rig() {
  const engine = await testEngine();
  cleanup.push(() => engine.remove());
  const root = await engine.project("kite-fen", "Kite Fen");
  await engine.project("lantern-shoal", "Lantern Shoal");
  const relay = await testRelay();
  cleanup.push(() => relay.close());
  const publish = (options: Partial<PublisherOptions> = {}) => {
    putKey(engine.home, rigKey());
    const publisher = start({ home: engine.home, relay: relay.url, names: NAMES, ...options });
    cleanup.push(() => publisher.stop());
    return publisher;
  };
  return { engine, root, relay, publish };
}

const projectNames = (body: string): string[] =>
  JSON.parse(body).projects.map((project: { name: string }) => project.name);

describe("the preview", { timeout: 60_000 }, () => {
  it("is byte for byte what is then sent first, and sends nothing and needs no key", async () => {
    const run = await rig();
    await run.engine.permission(permissionHook(run.root));
    const shown = await preview({ home: run.engine.home, relay: run.relay.url, names: NAMES });
    expect(run.relay.received).toEqual([]);
    expect(existsSync(join(run.engine.home, "watch-key"))).toBe(false);
    run.publish();
    await vi.waitFor(() => expect(run.relay.states().length).toBeGreaterThan(0), WAIT);
    expect(shown.body).toBe(run.relay.states()[0]);
  });

  it("says for each project sent what the others will call it", async () => {
    const run = await rig();
    const shown = await preview({ home: run.engine.home, relay: run.relay.url, names: NAMES });
    expect(shown.projects).toHaveLength(2);
    expect(new Map(shown.projects.map((p) => [p.projectId, p.name])).get("kite-fen")).toBe(
      "Paper Tern",
    );
    expect(shown.projects.map((p) => p.name).sort()).toEqual(projectNames(shown.body).sort());
    expect(shown.projects.find((p) => p.projectId === "lantern-shoal")?.name).toMatch(
      /^Project [12]$/,
    );
  });

  it("asks the engine as an observer only, and leaves no connection open", async () => {
    const run = await rig();
    const proxy = await between(run.engine);
    cleanup.push(() => proxy.close());
    await preview({ home: run.engine.home, relay: run.relay.url, names: NAMES });
    for (const { method, path, headers } of proxy.asked) {
      expect(method).toBe("GET");
      expect(headers["x-taskville-session"]).toBeUndefined();
      if (path.startsWith("/v1/attention/")) expect(path).toContain("observer=true");
    }
    await vi.waitFor(() => expect(proxy.open()).toBe(0), WAIT);
  });

  it("says in plain words that the engine cannot be read, without waiting long", async () => {
    const run = await rig();
    await run.engine.stop();
    await expect(
      preview({ home: run.engine.home, relay: run.relay.url, names: NAMES, waitMs: 2_000 }),
    ).rejects.toMatchObject({ code: 3, message: expect.stringMatching(/taskville start/) });
  });

  it("refuses the same addresses as the publisher does", async () => {
    const run = await rig();
    await expect(
      preview({ home: run.engine.home, relay: run.engine.url(), names: NAMES }),
    ).rejects.toThrow(/engine's own address/);
    await expect(
      preview({ home: run.engine.home, relay: "http://relay.example:80", names: NAMES }),
    ).rejects.toThrow(/127\.0\.0\.1:<port>/);
  });
});

describe("while it runs", { timeout: 60_000 }, () => {
  it("takes a new name by itself, on the connection it has, without saying goodbye", async () => {
    const run = await rig();
    let names: Names = NAMES;
    run.publish({ names: () => names });
    await vi.waitFor(() => expect(run.relay.states().length).toBeGreaterThan(0), WAIT);
    const proxyFree = run.relay.states().length;
    names = { projects: { "kite-fen": "Tin Heron" }, session: "Watchers" };
    await vi.waitFor(() => expect(run.relay.states().at(-1)).toContain("Tin Heron"), WAIT);
    expect(run.relay.states().at(-1)).toContain("Watchers");
    expect(run.relay.states().length).toBeGreaterThan(proxyFree);
    expect(run.relay.received.map((r) => r.method)).not.toContain("DELETE");
  });

  it("keeps the last good names where they can no longer be read", async () => {
    const run = await rig();
    let broken = false;
    const publisher = run.publish({
      names: () => {
        if (broken) throw new Error("synthetic");
        return NAMES;
      },
    });
    await vi.waitFor(() => expect(run.relay.states().length).toBeGreaterThan(0), WAIT);
    broken = true;
    await run.engine.project("third", "Third");
    await vi.waitFor(() => expect(projectNames(run.relay.states().at(-1) ?? "{}").length).toBe(3), {
      ...WAIT,
    });
    expect(projectNames(run.relay.states().at(-1) ?? "{}")).toContain("Paper Tern");
    expect(publisher.status().problems).toEqual([]);
  });

  it("sends nothing while it is not allowed to, and goes on when it is again", async () => {
    const run = await rig();
    let allowed = false;
    run.publish({ allowed: () => allowed });
    await quiet(1_500);
    expect(run.relay.received).toEqual([]);
    allowed = true;
    await vi.waitFor(() => expect(run.relay.states().length).toBe(1), WAIT);
    allowed = false;
    await run.engine.project("third", "Third");
    await quiet(1_500);
    expect(run.relay.states().length).toBe(1);
  });
});
