import { describe, expect, it } from "vitest";
import { agentScale } from "../../../src/city/agents/scale.ts";
import { areaFor, workAreaOf } from "../../../src/city/agents/workLoop.ts";

describe("agentScale", () => {
  it("is full size for sessions, leads and teammates", () => {
    for (const kind of ["session", "lead", "teammate", "unknown"] as const) {
      expect(agentScale(kind)).toBe(1);
    }
  });

  it("is one size smaller for a helper, whatever its generation", () => {
    expect(agentScale("subagent")).toBeCloseTo(46 / 70, 1);
  });
});

describe("work loops", () => {
  it("maps activity to the area loop", () => {
    expect(areaFor("implementing")).toBe("workshop");
    expect(areaFor("testing")).toBe("testLab");
    expect(areaFor("researching")).toBe("archives");
    expect(areaFor("documenting")).toBe("archives");
    expect(areaFor("idle")).toBeUndefined();
    expect(areaFor("dispatching")).toBeUndefined();
  });

  it("acts out no work for a body that is not at work", () => {
    expect(workAreaOf({ activity: "implementing" })).toBe("workshop");
    expect(workAreaOf({ activity: "implementing", atWork: true })).toBe("workshop");
    expect(workAreaOf({ activity: "implementing", atWork: false })).toBeUndefined();
    // Nothing beside a helper says that its work is a guess.
    const guess = { activity: "testing", activityHeuristic: true } as const;
    expect(workAreaOf({ ...guess, kind: "subagent" })).toBeUndefined();
    expect(workAreaOf({ ...guess, kind: "subagent", activityHeuristic: false })).toBe("testLab");
    expect(workAreaOf({ ...guess, kind: "session" })).toBe("testLab");
  });
});
