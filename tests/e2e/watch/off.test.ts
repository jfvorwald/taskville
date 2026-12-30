// M12.07: `watch off` while the relay hangs: it takes what is sent and never answers. The command
// is done within 7 s, the publisher ends, and nothing is sent after.

import { setTimeout as sleep } from "node:timers/promises";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runProc, startProc, until } from "./lib/proc.ts";
import { type Stage, stage } from "./lib/stage.ts";
import { CANARIES } from "./lib/world.ts";

let s: Stage;

beforeAll(async () => {
  s = await stage();
  await s.on();
  await s.sending();
}, 60_000);

afterAll(async () => {
  await s?.close();
});

describe("watch off with the relay hanging", () => {
  it("is done in under 7 s, and nothing is sent after", async () => {
    s.record.hang();
    const before = s.record.states().length;
    await s.engine.hook("claude-code", {
      session_id: `${CANARIES.sessionId}-off`,
      cwd: s.show.projects[0]?.root,
      hook_event_name: "SessionStart",
      source: "startup",
    });
    // A send is under way and will not be answered: the publisher goes on trying.
    await until("a send that hangs", () => s.record.states().length > before);
    await sleep(6_500);
    expect(s.record.states().length).toBeGreaterThan(before + 1);

    const from = performance.now();
    const off = startProc(s.stack, s.watch("off"), { env: s.env });
    expect(await off.ended).toBe(0);
    const took = performance.now() - from;
    const ended = performance.now();
    console.log(`watch off with a relay that hangs: ${(took / 1000).toFixed(2)} s`);
    expect(off.out()).toBe("Sharing is off.\n");
    expect(took).toBeLessThan(7_000);
    // It takes its state away as its last act, which is what the command waits for.
    await until("the publisher to end", () => s.publisher().exited(), 2_000);
    await sleep(3_000);
    expect(s.record.requests.filter((r) => r.at > ended)).toEqual([]);
    const status = await runProc(s.stack, s.watch("status"), { env: s.env });
    expect(status.out).toMatch(/^Sharing is off\./);
  });
});
