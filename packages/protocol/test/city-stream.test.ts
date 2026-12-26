import { describe, expect, it } from "vitest";
import { type CityFrame, cityFrameSchema, sseFrameSchema } from "../src/index.ts";

// M11.11 (#579): the frames of `GET /v1/attention/events?view=city` (contracts/http-api.md).

const project = { id: "a", name: "A", builtin: false, head: 3 };
const envelope = {
  schemaVersion: 1,
  eventId: "0d5f0f0a-6a4e-4f55-9d55-2f1d9a1b7c11",
  projectId: "a",
  sourceId: "demo",
  sourceEventId: "a-1",
  occurredAt: "2026-10-30T12:00:00.000Z",
  receivedAt: "2026-10-30T12:00:00.000Z",
  ingestSequence: 2,
  type: "agent.finished",
  agentId: "agent-1",
  payload: {},
  evidenceIds: [],
  provenance: "live",
  late: false,
};

const frames: CityFrame[] = [
  {
    event: "registry",
    data: { projects: [project], computedAt: "2026-10-30T12:00:00.000Z" },
  },
  { event: "event", data: envelope as Extract<CityFrame, { event: "event" }>["data"] },
  { event: "project", data: project },
  { event: "resnapshot", data: { reason: "gap", projectId: "a", head: 900 } },
  { event: "resnapshot", data: { reason: "slow_consumer" } },
  { event: "heartbeat", data: { heads: { a: 3, unsorted: 1 } } },
];

describe("cityFrameSchema", () => {
  it.each(frames.map((frame) => [frame.event, frame]))("accepts a %s frame", (_name, frame) => {
    expect(cityFrameSchema.parse(frame)).toEqual(frame);
  });

  it.each(frames.map((frame) => [frame.event, frame]))(
    "refuses an unknown key in a %s frame and an SSE id",
    (_name, frame) => {
      expect(cityFrameSchema.safeParse({ ...frame, id: 2 }).success).toBe(false);
      const data = { ...frame.data, extra: true };
      expect(cityFrameSchema.safeParse({ event: frame.event, data }).success).toBe(false);
    },
  );

  it("requires the project and head of a gap, and neither for a slow consumer", () => {
    for (const data of [
      { reason: "gap" },
      { reason: "gap", projectId: "a" },
      { reason: "gap", head: 4 },
      { reason: "slow_consumer", projectId: "a", head: 4 },
      { reason: "cursor_ahead_of_head" },
    ]) {
      expect(cityFrameSchema.safeParse({ event: "resnapshot", data }).success).toBe(false);
    }
  });

  it("refuses a registry project without its head and a negative heartbeat head", () => {
    const { head: _head, ...headless } = project;
    expect(cityFrameSchema.safeParse({ event: "project", data: headless }).success).toBe(false);
    const heartbeat = { event: "heartbeat", data: { heads: { a: -1 } } };
    expect(cityFrameSchema.safeParse(heartbeat).success).toBe(false);
  });

  it("leaves the project stream's frames as they were", () => {
    expect(sseFrameSchema.safeParse({ event: "heartbeat", data: { head: 3 } }).success).toBe(true);
    expect(sseFrameSchema.safeParse({ event: "resnapshot", data: { reason: "gap" } }).success).toBe(
      false,
    );
  });
});
