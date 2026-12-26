import { describe, expect, it } from "vitest";
import { mapCoreHook } from "../../../src/claude-code/core/map.ts";
import { mapCodexHook } from "../../../src/codex/map.ts";

// M11.10 (#578): the mappers take `title` and `promptLine` only from a hook the context filter
// reduced (M11.09). A raw hook from an older installation gives the events it always gave.

const ctx = {
  projectId: "p1",
  sourceEventId: "11111111-1111-4111-8111-111111111111",
  receivedAt: "2026-10-30T10:00:00.000Z",
  late: false,
};

const MAPPERS = [
  ["claude-code", mapCoreHook],
  ["codex", mapCodexHook],
] as const;

const HOOKS = [
  ["SessionStart", "session.started", "title"],
  ["UserPromptSubmit", "session.prompt_submitted", "promptLine"],
] as const;

describe.each(MAPPERS)("the %s mapper", (_source, map) => {
  const payloadOf = (hook: Record<string, unknown>, type: string) =>
    map(hook, ctx).events.find((event) => event.type === type)?.payload;

  describe.each(HOOKS)("%s", (name, type, field) => {
    const hook = (extra: Record<string, unknown>) => ({
      hook_event_name: name,
      session_id: "s1",
      cwd: "/repo/synthetic",
      ...extra,
    });
    const base = name === "SessionStart" ? { workingDirectory: "/repo/synthetic" } : {};

    it(`carries ${field} from a filtered hook`, () => {
      expect(payloadOf(hook({ [field]: "Fix the form" }), type)).toEqual({
        ...base,
        [field]: "Fix the form",
      });
    });

    it("keeps only the first line and omits a blank or withheld one", () => {
      expect(payloadOf(hook({ [field]: "Fix the form\nsecond" }), type)).toEqual({
        ...base,
        [field]: "Fix the form",
      });
      for (const value of ["\nsecond", "password is synthetic-hunter2", "a\ud800b", 7, ["x"]]) {
        expect(payloadOf(hook({ [field]: value }), type)).toEqual(base);
      }
    });

    it.each([
      ["a prompt", { prompt: "synthetic raw prompt" }],
      ["a session title", { session_title: "synthetic raw name" }],
      ["a transcript path", { transcript_path: "/tmp/synthetic.jsonl" }],
      ["a key of its own", { anything_else: true }],
    ])("takes no text from a hook that also has %s", (_name, raw) => {
      expect(payloadOf(hook({ ...raw, [field]: "Fix the form" }), type)).toEqual(base);
    });

    it("never copies the raw prompt or session title", () => {
      const mapped = map(
        hook({ prompt: "synthetic raw prompt", session_title: "synthetic raw name" }),
        ctx,
      );
      expect(JSON.stringify(mapped)).not.toContain("synthetic raw");
    });
  });

  it("gives a raw helper notification its original empty submission", () => {
    const mapped = map(
      {
        hook_event_name: "UserPromptSubmit",
        session_id: "s1",
        cwd: "/repo/synthetic",
        transcript_path: "/tmp/synthetic.jsonl",
        prompt: "<task-notification>synthetic helper result</task-notification>",
      },
      ctx,
    );
    expect(mapped.events).toEqual([
      expect.objectContaining({
        type: "session.prompt_submitted",
        sourceEventId: `${ctx.sourceEventId}:session.prompt_submitted`,
        payload: {},
      }),
    ]);
  });

  it.each(HOOKS)("records no %s from inside a helper", (name, _type, field) => {
    const mapped = map(
      { hook_event_name: name, session_id: "s1", agent_id: "helper-1", [field]: "Helper words" },
      ctx,
    );
    expect(JSON.stringify(mapped)).not.toContain("Helper words");
  });
});
