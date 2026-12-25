import { type Mesh, Object3D, Vector3 } from "three";
import { describe, expect, it } from "vitest";
import { agentScale } from "../../../src/city/agents/scale.ts";
import { createAttentionMarks } from "../../../src/city/attention/marks.ts";
import { PLAZA_HEIGHT } from "../../../src/city/buildings/Ground.tsx";

describe("the amber ring", () => {
  it.each(["session", "subagent"] as const)("lies on top of the raised plaza for a %s", (kind) => {
    const agent = new Object3D();
    agent.scale.setScalar(agentScale(kind));
    const marks = createAttentionMarks(agent);
    marks.update({ ring: true, intensity: 1, frequencyHz: 0 }, null);
    const ring = agent.children[0] as Mesh;
    const { y } = ring.getWorldPosition(new Vector3());
    expect(y).toBeGreaterThan(PLAZA_HEIGHT + 0.01);
    expect(y).toBeLessThan(PLAZA_HEIGHT + 0.05);
    marks.dispose();
  });

  it("stays there when the agent changes size during a request", () => {
    const agent = new Object3D();
    const marks = createAttentionMarks(agent);
    for (const kind of ["session", "subagent", "session"] as const) {
      agent.scale.setScalar(agentScale(kind));
      marks.update({ ring: true, intensity: 1, frequencyHz: 0 }, null);
      const { y } = (agent.children[0] as Mesh).getWorldPosition(new Vector3());
      expect(y, kind).toBeGreaterThan(PLAZA_HEIGHT + 0.01);
      expect(y, kind).toBeLessThan(PLAZA_HEIGHT + 0.05);
    }
    marks.dispose();
  });
});
