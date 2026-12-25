import { describe, expect, it } from "vitest";
import { agentScale } from "../../../../src/city/agents/scale.ts";
import {
  HELPER_SCALE,
  MAX_BOT_GENERATION,
  splitByGeneration,
} from "../../../../src/city/crew/subagents/generation.ts";

describe("HELPER_SCALE", () => {
  it("draws a helper smaller than its parent, and as large as one outside a crew", () => {
    expect(HELPER_SCALE).toBeLessThan(1);
    expect(HELPER_SCALE).toBe(agentScale("subagent"));
  });
});

describe("splitByGeneration", () => {
  it("draws two levels of subagents as bots", () => {
    expect(MAX_BOT_GENERATION).toBe(2);
    const split = splitByGeneration([
      { id: "a", generation: 1 },
      { id: "b", generation: 2 },
    ]);
    expect(split.bots.map((s) => s.id)).toEqual(["a", "b"]);
    expect(split.deepCount).toBe(0);
  });

  it("shows everything below two levels as a count on the parent, not as bots", () => {
    const split = splitByGeneration([
      { id: "a", generation: 1 },
      { id: "b", generation: 3 },
      { id: "c", generation: 4 },
      { id: "d", generation: 3 },
    ]);
    expect(split.bots.map((s) => s.id)).toEqual(["a"]);
    expect(split.deepCount).toBe(3);
  });

  it("keeps input order and handles an empty crew", () => {
    expect(splitByGeneration([])).toEqual({ bots: [], deepCount: 0 });
    const split = splitByGeneration([
      { id: "z", generation: 2 },
      { id: "y", generation: 1 },
    ]);
    expect(split.bots.map((s) => s.id)).toEqual(["z", "y"]);
  });
});
