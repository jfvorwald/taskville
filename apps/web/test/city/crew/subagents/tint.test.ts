import { describe, expect, it } from "vitest";
import { crewSignal } from "../../../../src/city/crew/subagents/tint.ts";
import type { Attention } from "../../../../src/data/domain.ts";

// A subagent is drawn only as a crew bot (M5.02), so the bot must carry the attention signal a
// block agent would have: the palm and ring for needs-you, the outline for trouble, nothing for
// waiting. `crewSignal(agent, attention)` picks it from the store's attention records (most urgent
// first, as `buildModels` reads them).

const T = "2026-10-31T10:00:00.000Z";

const record = (agentId: string, level: Attention["level"], kind: string): Attention =>
  ({ agentId, level, kind, since: T, heuristic: false }) as Attention;

describe("crewSignal", () => {
  it("signals a subagent that needs you", () => {
    expect(crewSignal({ id: "kid" }, [record("kid", "needs_you", "permission")])).toBe("needs_you");
  });

  it("signals a subagent in trouble", () => {
    expect(crewSignal({ id: "kid" }, [record("kid", "trouble", "silent")])).toBe("trouble");
  });

  it("uses the most urgent record of the subagent, which comes first", () => {
    const signal = crewSignal({ id: "kid" }, [
      record("kid", "needs_you", "permission"),
      record("kid", "waiting", "turn_ended"),
    ]);
    expect(signal).toBe("needs_you");
  });

  it("ignores the records of other agents", () => {
    const signal = crewSignal({ id: "kid" }, [
      record("other", "needs_you", "permission"),
      record("kid", "trouble", "silent"),
    ]);
    expect(signal).toBe("trouble");
  });

  it("has no signal for a waiting subagent, as a block agent gets no ring for waiting", () => {
    expect(crewSignal({ id: "kid" }, [record("kid", "waiting", "turn_ended")])).toBeUndefined();
  });

  it("has no signal for a subagent with no record", () => {
    expect(crewSignal({ id: "kid" }, [])).toBeUndefined();
    expect(crewSignal({ id: "kid" }, [record("other", "needs_you", "permission")])).toBeUndefined();
  });
});
