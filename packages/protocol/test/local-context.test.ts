import { describe, expect, it } from "vitest";
import { parseInputEvent, storedEnvelopeSchemas } from "../src/index.ts";

// M11.10 (#578): the two optional local-context fields.

const envelope = (type: string, payload: unknown) => ({
  schemaVersion: 1,
  projectId: "p1",
  sourceId: "claude-code",
  sourceEventId: "e-1",
  occurredAt: "2026-10-30T10:00:00Z",
  type,
  agentId: "claude-code:s1",
  sessionId: "s1",
  payload,
  provenance: "live",
});

const stored = (type: string, payload: unknown) => ({
  ...envelope(type, payload),
  eventId: "00000000-0000-4000-8000-000000000001",
  receivedAt: "2026-10-30T10:00:00Z",
  ingestSequence: 1,
  evidenceIds: [],
  late: false,
});

const CASES = [
  ["session.started", "title"],
  ["session.prompt_submitted", "promptLine"],
] as const;

describe.each(CASES)("%s", (type, field) => {
  it(`accepts ${field} on input and in storage`, () => {
    const payload = { [field]: "Fix the login form" };
    expect(parseInputEvent(envelope(type, payload))).toMatchObject({
      ok: true,
      event: { payload },
    });
    expect(storedEnvelopeSchemas[type].parse(stored(type, payload)).payload).toEqual(payload);
  });

  it("still accepts an empty payload from before the field", () => {
    expect(parseInputEvent(envelope(type, {}))).toMatchObject({ ok: true });
    expect(storedEnvelopeSchemas[type].safeParse(stored(type, {})).success).toBe(true);
  });

  it(`rejects a ${field} that is not text, without echoing it`, () => {
    const result = parseInputEvent(envelope(type, { [field]: { secret: "synthetic-value" } }));
    expect(result).toMatchObject({ ok: false, error: { code: "invalid_payload" } });
    expect(JSON.stringify(result)).not.toContain("synthetic-value");
  });

  it("takes no other new key", () => {
    for (const payload of [{ prompt: "raw words" }, { session_title: "raw name" }]) {
      expect(parseInputEvent(envelope(type, payload))).toMatchObject({ ok: false });
    }
  });
});

describe("the fields stay on their own event types", () => {
  it.each([
    ["session.turn_ended", { promptLine: "words" }],
    ["session.ended", { title: "name" }],
    ["session.started", { promptLine: "words" }],
    ["session.prompt_submitted", { title: "name" }],
  ])("rejects %s with %j", (type, payload) => {
    expect(parseInputEvent(envelope(type, payload))).toMatchObject({ ok: false });
  });
});
