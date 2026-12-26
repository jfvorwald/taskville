import type { InputEvent } from "@taskville/protocol";
import { describe, expect, it } from "vitest";
import { normalizePayload } from "../../src/ingest/normalize.ts";

// roborev 7898: a high-entropy toolCallId without a recognized Claude prefix must
// survive masking on team.message, as it does on tool_call.started, so the envelope
// click can find the matching Live card.
const HIGH_ENTROPY_ID = "k8Zq3Rm7Xv2Lp9Wd4Ns6Bt1Hy5Jc0GfQaUeOiTr";

function event(type: string, payload: Record<string, unknown>): InputEvent {
  return { type, payload } as unknown as InputEvent;
}

describe("normalizePayload toolCallId (roborev 7898)", () => {
  it("masks the value in a free-text field, so the id is a real masking case", () => {
    const { hashed } = normalizePayload(event("team.message", { note: HIGH_ENTROPY_ID }));
    expect(hashed.note).not.toBe(HIGH_ENTROPY_ID);
  });

  it("keeps toolCallId unchanged on tool_call.started (control)", () => {
    const { hashed, stored } = normalizePayload(
      event("tool_call.started", { toolCallId: HIGH_ENTROPY_ID }),
    );
    expect(hashed.toolCallId).toBe(HIGH_ENTROPY_ID);
    expect(stored.toolCallId).toBe(HIGH_ENTROPY_ID);
  });

  it("keeps toolCallId unchanged on team.message", () => {
    const { hashed, stored } = normalizePayload(
      event("team.message", { kind: "message", toolCallId: HIGH_ENTROPY_ID }),
    );
    expect(hashed.toolCallId).toBe(HIGH_ENTROPY_ID);
    expect(stored.toolCallId).toBe(HIGH_ENTROPY_ID);
  });
});

// M11.10 (#578): the engine reduces `title` and `promptLine` to one masked first line before
// anything is hashed or stored, whatever route the event came in by.
const LOCAL = [
  ["session.started", "title"],
  ["session.prompt_submitted", "promptLine"],
] as const;
const BREAKS = ["\n", "\r", "\r\n", "\u000b", "\u000c", "\u0085", "\u2028", "\u2029"];
const CREDENTIAL = ["sk", "-ant-", "synthetic-local-context-1234".repeat(4)].join("");

describe.each(LOCAL)("normalizePayload %s %s (M11.10)", (type, field) => {
  const both = (value: unknown) => {
    const { hashed, stored } = normalizePayload(event(type, { [field]: value }));
    expect(stored).toEqual(hashed);
    return hashed;
  };

  it.each(BREAKS)("keeps only the first line across %j, before controls are stripped", (br) => {
    expect(both(`Fix the form${br}synthetic second line`)).toEqual({ [field]: "Fix the form" });
    expect(both(`${br}synthetic second line`)).toEqual({});
    expect(both(` \t${br}synthetic second line`)).toEqual({});
  });

  it("masks a known token and omits a line that may pass a credential", () => {
    expect(both(`Inspect ${CREDENTIAL} now`)).toEqual({
      [field]: "Inspect [REDACTED:anthropic-key] now",
    });
    expect(both("password is synthetic-hunter2")).toEqual({});
    expect(both("Log in with\npassword is the line above")).toEqual({});
  });

  it("cuts a long line to 96 code points", () => {
    const line = both("word ".repeat(100))[field] as string;
    expect([...line].length).toBeLessThanOrEqual(96);
    expect(line.endsWith("…")).toBe(true);
  });

  it("omits an empty value", () => {
    expect(both("")).toEqual({});
    expect(both("   ")).toEqual({});
  });

  it("gives the same answer when applied again", () => {
    for (const value of [
      "Fix the form",
      `Inspect ${CREDENTIAL} now`,
      `${"🌱".repeat(88)} ${CREDENTIAL}`,
      "word ".repeat(100),
      "Review password reset",
      "Tabs\tand  spaces ",
    ]) {
      const once = both(value);
      expect(both(once[field] ?? "")).toEqual(once);
    }
  });
});

describe("normalizePayload leaves other titles alone (M11.10)", () => {
  it("keeps every line of a task title", () => {
    const { stored } = normalizePayload(event("task.created", { title: "One\nTwo" }));
    expect(stored.title).toBe("One\nTwo");
  });
});
