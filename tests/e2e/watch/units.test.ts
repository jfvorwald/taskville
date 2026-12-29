// M12.07: the parts of the rehearsal that can be wrong on their own.

import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { afterAll, describe, expect, it } from "vitest";
import type { WatchState } from "../../../packages/protocol/src/watch.ts";
import { settled } from "./lib/audit.ts";
import type { Engine } from "./lib/engine.ts";
import { removeFolder, Stack, throwaway, until } from "./lib/proc.ts";
import { viewer } from "./lib/relay.ts";
import { exampleState } from "./lib/rigs.ts";
import { sampled } from "./lib/rss.ts";
import { stage } from "./lib/stage.ts";
import { APPROVED, CANARIES, MARK, send, type World } from "./lib/world.ts";

const stack = new Stack();
afterAll(() => stack.close());

describe("the canary mark", () => {
  it("cannot stand in a key or a token by chance, nor can any canary", () => {
    // Keys and tokens are base64url: the mark holds a sign that is none of it.
    expect(MARK).toMatch(/[^A-Za-z0-9_-]/);
    for (const canary of Object.values(CANARIES)) {
      expect(/[^A-Za-z0-9_-]/.test(canary) || canary.length >= 10, canary).toBe(true);
    }
  });
});

describe("a simulated rig's state", () => {
  it("has its times around now, not on the example's day", () => {
    const state = JSON.parse(exampleState("Copper Snipe", "Snipe")) as WatchState;
    const times = state.projects.flatMap((project) =>
      project.agents.flatMap((agent) => [agent.start, agent.needsSince].filter(Boolean)),
    );
    expect(times.length).toBeGreaterThan(0);
    for (const time of times) {
      const ago = Date.now() - Date.parse(time as string);
      expect(ago).toBeGreaterThanOrEqual(0);
      expect(ago).toBeLessThan(3_600_000);
    }
  });
});

describe("a permission hook of the fixture", () => {
  const world = { projects: [{ fixtureId: "p", id: "p", root: "/synthetic/p" }] } as World;
  const source = {
    kind: "bridge",
    projectId: "p",
    atMs: 0,
    payload: { session_id: "s", hook_event_name: "PermissionRequest" },
  } as unknown as Parameters<typeof send>[2];
  const engine = (status: number) =>
    ({ permission: async () => new Response("{}", { status }) }) as unknown as Engine;

  it("is taken where the bridge sends it back to the terminal", async () => {
    await expect(send(engine(200), world, source)).resolves.toBeUndefined();
  });

  it("ends the playback where the bridge refuses it", async () => {
    await expect(send(engine(401), world, source)).rejects.toThrow("401");
  });
});

describe("the relay's memory", () => {
  /** A process that has started up, and ends after `ms`. */
  const process_ = async (ms: number) => {
    const script = `console.log("up"); setTimeout(() => {}, ${ms})`;
    const child = spawn(process.execPath, ["-e", script]);
    stack.add(() => void child.kill("SIGKILL"));
    await once(child.stdout, "data");
    return child.pid as number;
  };

  it.runIf(process.platform === "linux")("is sampled while the work runs", async () => {
    const { samples } = await sampled(await process_(20_000), 20, () => sleep(200));
    expect(samples.length).toBeGreaterThan(3);
    for (const one of samples) expect(one.bytes).toBeGreaterThan(1_000_000);
  });

  it.runIf(process.platform === "linux")("ends the work where the process is gone", async () => {
    let aborted = false;
    const work = (signal: AbortSignal) =>
      sleep(20_000, undefined, { signal }).catch(() => {
        aborted = true;
      });
    await expect(sampled(await process_(200), 20, work)).rejects.toThrow("The relay ended");
    await until("the work told to stop", () => aborted, 1_000);
  });
});

describe("a viewer", () => {
  it("counts every byte it was sent, not the views alone", async () => {
    const server = createServer((_req, res) => {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write('event: view\ndata: {"rigs":[]}\n\n');
      res.write(": keep-alive\n\n");
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    stack.add(() => {
      server.closeAllConnections();
      server.close();
    });
    const { port } = server.address() as { port: number };
    const seen = await viewer(stack, `http://127.0.0.1:${port}`);
    await until("both frames", () => seen.text().includes("keep-alive"));
    const views = seen.views.reduce((sum, view) => sum + view.bytes, 0);
    // Headers, the framing of the chunks and the keep-alive come on top.
    expect(seen.raw()).toBeGreaterThan(views + ": keep-alive\n\n".length + 100);
  });
});

describe("a stage whose sessions are dated", () => {
  it("shows each session started in a minute of its own", async () => {
    const s = await stage({ names: APPROVED, dated: true });
    stack.add(() => s.close());
    await s.on();
    await s.sending();
    await settled(s);
    const state = JSON.parse(s.record.states().at(-1)?.body as string) as WatchState;
    const starts = state.projects.flatMap((project) =>
      project.agents.flatMap((agent) => (agent.start === undefined ? [] : [agent.start])),
    );
    expect(starts).toHaveLength(5);
    expect(new Set(starts).size).toBe(5);
  }, 60_000);
});

describe("a stage whose start fails", () => {
  it("closes what stands in front of the relay", async () => {
    let closed = false;
    const started = stage({
      populate: false,
      through: async (_relay, _signing, engine) => {
        await engine.stop();
        return {
          url: "http://127.0.0.1:1",
          close: () => {
            closed = true;
          },
        };
      },
    });
    await expect(started).rejects.toThrow();
    expect(closed).toBe(true);
  }, 60_000);
});

describe("a throwaway folder", () => {
  // Node's rmSync says nothing and leaves the folder where what it was about to remove is gone
  // already: a worker of Vitest that is tidying up while the runner does.
  it("goes also where another process removes what is in it at the same time", async () => {
    const stack = new Stack();
    const other = `
      const [folder, ms] = process.argv.slice(1);
      process.stdout.write("go");
      const start = Date.now() + Number(ms);
      while (Date.now() < start);
      require("node:fs").rmSync(folder, { recursive: true, force: true });`;
    try {
      for (let round = 0; round < 20; round++) {
        const folder = throwaway(stack);
        const inner = join(folder, "inner");
        for (const each of ["a", "b", "c", "d", "e", "f"]) {
          mkdirSync(join(inner, each), { recursive: true });
          for (let n = 0; n < 40; n++) writeFileSync(join(inner, each, `${n}`), "x");
        }
        const remover = spawn(process.execPath, ["-e", other, inner, String(round % 6)], {
          stdio: ["ignore", "pipe", "inherit"],
        });
        const ended = once(remover, "close");
        await once(remover.stdout, "data");
        const start = performance.now() + 3;
        while (performance.now() < start);
        removeFolder(folder);
        expect(existsSync(folder)).toBe(false);
        await ended;
      }
    } finally {
      await stack.close();
    }
  });
});
