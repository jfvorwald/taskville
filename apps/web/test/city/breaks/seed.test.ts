import { describe, expect, it } from "vitest";
import { planBreaks } from "../../../src/city/breaks/plan.ts";
import { type PlanSource, planInputs } from "../../../src/city/breaks/usePlan.ts";
import { CITY_LAYOUT } from "../../../src/city/layout/index.ts";
import type { Agent, Attention } from "../../../src/data/domain.ts";

// M11.18: a break is planned from the IDs its project records, so that the city, which gives a
// repeated ID its project in front, and History, which does not, plan the same one. All data is
// synthetic.

const T = "2026-10-31T10:00:00.000Z";
const T_MS = Date.parse(T);
const SCOPED = JSON.stringify(["q", "a1"]);

const planned = (id: string, request: string, own?: PlanSource["seedOf"]) => {
  const source: PlanSource = {
    now: T_MS + 15 * 60_000,
    enabled: true,
    night: false,
    layout: CITY_LAYOUT,
    agents: [{ id, kind: "session", connection: "connected", lastSeenAt: T } as Agent],
    activity: {},
    attention: [
      {
        agentId: id,
        level: "waiting",
        kind: "turn_ended",
        since: T,
        requestId: request,
      } as unknown as Attention,
    ],
    sessions: {},
    ...(own === undefined ? {} : { seedOf: own }),
  };
  return planBreaks(planInputs(source)).agents.get(id);
};

describe("break seeds", () => {
  it("plans a scoped agent's break as its own IDs would", () => {
    const recorded = planned("a1", "r1");
    expect(recorded).toBeDefined();
    const scoped = planned(SCOPED, JSON.stringify(["q", "r1"]), () => ({
      agentId: "a1",
      eventId: "r1",
    }));
    expect(scoped).toEqual(recorded);
  });

  it("guard: without that, the scoped IDs plan another break", () => {
    expect(planned(SCOPED, JSON.stringify(["q", "r1"]))).not.toEqual(planned("a1", "r1"));
  });
});
