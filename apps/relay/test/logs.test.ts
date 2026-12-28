// The log says codes and counts: no name, address, key, digest, state or token.

import { afterEach, describe, expect, it, vi } from "vitest";
import { LIMITS } from "../src/limits.ts";
import { makeRelay, state, viewReader } from "./support.ts";

afterEach(() => void vi.restoreAllMocks());

describe("the log", () => {
  it("holds codes and counts and nothing of anybody", async () => {
    const printed = (["log", "info", "warn", "error", "debug"] as const).map((name) =>
      vi.spyOn(console, name).mockImplementation(() => {}),
    );
    const { send, open, call, rigs, signIn, logs, clock, relay } = await makeRelay();
    const key = await rigs.add("Canary Rig");
    await send(key, state("Canary Project"));
    await send("tvw_canary-key", state());
    await send("tvw_canary-key", state());
    await send(key, { ...state(), canaryField: "canary value" });
    await send(key, "x".repeat(100_000));
    for (let i = 0; i < LIMITS.burst; i++) await send(key, state());
    await open(await signIn.token({ email: "canary@example.invalid" }));
    await open("canary.token.here");
    await call("/canary-path", { headers: { host: "canary.example" } });
    const reader = viewReader(await open());
    await reader.view();
    rigs.heard.mockRejectedValue(new Error("canary disk"));
    await clock.advance(1000);
    await send(key, state());
    await clock.advance(LIMITS.logMs);
    rigs.list.mockRejectedValue(new Error("canary file"));
    await send(key, state());
    await relay.close();

    const counts = new Map<string, number>();
    for (const [code, count] of logs) counts.set(code, (counts.get(code) ?? 0) + count);
    expect(Object.fromEntries(counts)).toEqual({
      bad_key: 2,
      bad_state: 1,
      too_large: 1,
      too_fast: expect.any(Number),
      not_allowed: 1,
      signed_out: 1,
      forbidden_host: 1,
      rigs_unwritable: expect.any(Number),
      unavailable: 1,
    });
    // One line for each code a minute, so that a flood cannot flood the log.
    expect(logs.length).toBeLessThanOrEqual(12);
    expect(JSON.stringify(logs)).not.toMatch(/canary|example|tvw_|[0-9a-f]{16}/i);
    for (const spy of printed) expect(spy).not.toHaveBeenCalled();
  });
});
