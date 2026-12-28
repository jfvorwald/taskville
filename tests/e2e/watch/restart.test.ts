// M12.07: the relay restarts, then the engine. After the relay's restart every rig is back within
// one heartbeat (15 s). While the engine is away the publisher sends nothing at all, for longer
// than a heartbeat, so it repeats no state it cannot read; afterwards it sends what is so.

import { setTimeout as sleep } from "node:timers/promises";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { settled } from "./lib/audit.ts";
import { until } from "./lib/proc.ts";
import { online, rigIn } from "./lib/relay.ts";
import { RIG, SIM_A, SIM_B, type Stage, stage } from "./lib/stage.ts";

const HEARTBEAT_MS = 15_000;

let s: Stage;

beforeAll(async () => {
  s = await stage();
  await s.on();
  await s.others();
  await s.sending();
  await settled(s);
}, 60_000);

afterAll(async () => {
  await s?.close();
});

describe("a restart", () => {
  it("of the relay: all rigs are back within one heartbeat", async () => {
    const state = s.record.states().at(-1)?.body;
    await s.relay.stop();
    await sleep(4_000);
    await s.relay.start();
    const listening = performance.now();
    const viewer = await s.look();
    const back = await viewer.next("all three back", (view) => online(view, RIG, SIM_A, SIM_B));
    console.log(
      `all rigs back ${((back.at - listening) / 1000).toFixed(2)} s after the relay listens`,
    );
    expect(back.at - listening).toBeLessThan(HEARTBEAT_MS + 1_000);
    const rig = rigIn(back.view, RIG);
    expect(rig?.online === true && JSON.stringify(rig.state)).toBe(state);
  });

  it("of the engine: nothing is sent while it is away, and then what is so", async () => {
    // The control: with the engine there, the unchanged state goes again within a heartbeat.
    const count = s.record.states().length;
    await until("a repeat", () => s.record.states().length > count, HEARTBEAT_MS + 2_000);
    const before = s.record.states().at(-1)?.body;

    await s.engine.stop();
    const gone = performance.now();
    await sleep(HEARTBEAT_MS + 2_000);
    const meanwhile = s.record.requests.filter((r) => r.at > gone + 300);
    expect(meanwhile.map((r) => r.method)).toEqual([]);
    expect(s.publisher().all()).toContain("The engine cannot be read, so nothing is sent");

    await s.engine.start();
    const sent = await until(
      "a state from the engine that came back",
      () => s.record.states().find((r) => r.at > gone + 300),
      30_000,
    );
    expect(sent.body).toBe(before);
    await settled(s);
    for (const request of s.record.states().filter((r) => r.at > gone + 300)) {
      expect(request.body).toBe(before);
    }
  });
});
