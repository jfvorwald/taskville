import { describe, expect, it } from "vitest";
import { agentLabel, breakNote, withWords } from "../../../src/city/agents/label.ts";
import type { AgentView } from "../../../src/city/agents/types.ts";

function view(over: Partial<AgentView> = {}): AgentView {
  return {
    id: "agent-abcdef123456",
    kind: "session",
    activity: "idle",
    placement: { x: 0, y: 0, z: 0, heading: 0 },
    ...over,
  };
}

describe("agentLabel", () => {
  it("says an uncertain wait as a possible one", () => {
    const attention = { level: "needs_you", heuristic: false, waitUncertain: true } as const;
    expect(agentLabel(view({ attention })).status).toBe("Possibly needs you");
  });

  it("shows the display name and the activity", () => {
    expect(agentLabel(view({ displayName: "Ada", activity: "implementing" }))).toEqual({
      name: "Ada",
      status: "Implementing",
    });
  });

  // An ID can be a path or somebody's name: it is never said for one (M11.19).
  it("says Unknown when there is no name, never an ID", () => {
    expect(agentLabel(view()).name).toBe("Unknown");
  });

  it("maps every activity to words", () => {
    const acts = [
      ["testing", "Testing"],
      ["reviewing", "Reviewing"],
      ["researching", "Researching"],
      ["documenting", "Documenting"],
      ["dispatching", "Dispatching"],
      ["handing_off", "Handing off"],
      ["waiting", "Waiting"],
      ["idle", "Idle"],
      ["unknown", "Unknown"],
    ] as const;
    for (const [activity, text] of acts) {
      expect(agentLabel(view({ activity })).status).toBe(text);
    }
  });

  it("lets attention override the activity", () => {
    expect(
      agentLabel(view({ activity: "implementing", attention: { level: "needs_you" } })).status,
    ).toBe("Needs you");
    expect(agentLabel(view({ attention: { level: "waiting" } })).status).toBe("Waiting");
  });

  it("keeps an unknown source state visible as Unknown, never as Working", () => {
    expect(agentLabel(view({ activity: "unknown" })).status).toBe("Unknown");
  });

  it("labels heuristic trouble as possible, with the selector's detail", () => {
    const label = agentLabel(
      view({ attention: { level: "trouble", detail: "quiet for 12 min", heuristic: true } }),
    );
    expect(label.status).toBe("Possible trouble: quiet for 12 min");
  });

  it("labels heuristic trouble without detail as plain Possible trouble", () => {
    expect(agentLabel(view({ attention: { level: "trouble", heuristic: true } })).status).toBe(
      "Possible trouble",
    );
    expect(
      agentLabel(view({ attention: { level: "trouble", detail: " \u0000 ", heuristic: true } }))
        .status,
    ).toBe("Possible trouble");
  });

  it("keeps non-heuristic trouble as Trouble", () => {
    expect(agentLabel(view({ attention: { level: "trouble" } })).status).toBe("Trouble");
    expect(
      agentLabel(view({ attention: { level: "trouble", detail: "build failed" } })).status,
    ).toBe("Trouble: build failed");
    expect(
      agentLabel(
        view({ attention: { level: "trouble", detail: "build failed", heuristic: false } }),
      ).status,
    ).toBe("Trouble: build failed");
  });

  it("cleans agent-supplied names: control characters out, length capped", () => {
    expect(agentLabel(view({ displayName: "a\u0000b\nc‮d" })).name).toBe("abcd");
    const long = agentLabel(view({ displayName: "x".repeat(80) })).name;
    expect(long.length).toBeLessThanOrEqual(24);
    expect(long.endsWith("...")).toBe(true);
  });

  it("says Unknown when the name cleans to nothing", () => {
    expect(agentLabel(view({ displayName: "\u0000 " })).name).toBe("Unknown");
  });
});

describe("agentLabel says what was inferred (M11.13)", () => {
  it("says Possibly for an inferred activity and leaves a recorded one alone", () => {
    const status = (activity: AgentView["activity"], activityHeuristic?: boolean) =>
      agentLabel(view({ activity, ...(activityHeuristic ? { activityHeuristic } : {}) })).status;
    expect(status("testing", true)).toBe("Possibly running tests");
    expect(status("researching", true)).toBe("Possibly researching");
    expect(status("handing_off", true)).toBe("Possibly handing off");
    expect(status("testing")).toBe("Testing");
    expect(status("unknown", true)).toBe("Unknown");
  });

  it("qualifies a helper that shows before its parent link does", () => {
    const helper = view({ kind: "subagent", activity: "testing", activityHeuristic: true });
    expect(agentLabel(helper).status).toBe("Possibly running tests");
  });

  it("says Possibly for an inferred request", () => {
    const attention = { level: "needs_you", kind: "permission", heuristic: true } as const;
    expect(agentLabel(view({ attention })).status).toBe("Possibly needs you");
    expect(agentLabel(view({ attention: { ...attention, heuristic: false } })).status).toBe(
      "Needs you",
    );
  });

  it("words silence as a possibility with its minutes", () => {
    const quiet = (detail?: string) =>
      agentLabel(
        view({
          attention: {
            level: "trouble",
            kind: "silent",
            heuristic: true,
            ...(detail === undefined ? {} : { detail }),
          },
        }),
      ).status;
    expect(quiet("quiet for 11 min")).toBe("Possibly gone quiet · 11 min");
    expect(quiet("quiet")).toBe("Possibly gone quiet");
    expect(quiet()).toBe("Possibly gone quiet");
  });

  it("masks a secret in a name", () => {
    const token = `ghp_${"a1B2c3D4e5".repeat(4)}`;
    expect(agentLabel(view({ displayName: token })).name).not.toContain("a1B2");
  });

  it("keeps the break note to a recorded Waiting or Idle", () => {
    expect(breakNote("Possibly waiting", true)).toBeNull();
  });
});

describe("withWords", () => {
  const recorded = { name: "Ada", status: "Testing" };
  const words = (privacy: boolean, said?: { name: string; line: string; context?: string }) => ({
    privacy,
    of: () => said,
  });

  it("keeps the recorded label when nobody hands it words", () => {
    expect(withWords(recorded, "a")).toEqual(recorded);
    expect(withWords(recorded, "a", words(false))).toEqual(recorded);
  });

  it("never falls back to a recorded name under privacy", () => {
    expect(withWords(recorded, "a", words(true))).toEqual({ name: "An agent", status: "Testing" });
  });

  it("takes the described name, line and context", () => {
    const said = { name: "Ada 11:52", line: "Unknown", context: "You asked “x”" };
    expect(withWords(recorded, "a", words(false, said))).toEqual({
      name: "Ada 11:52",
      status: "Unknown · You asked “x”",
    });
  });
});

// A UTF-16 slice can cut an emoji in half and leave a lone surrogate, which renders as a
// replacement glyph (and makes `String#isWellFormed` false).
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

describe("agentLabel truncation keeps surrogate pairs whole", () => {
  it("does not split an emoji that straddles the name cap", () => {
    // NAME_MAX is 24 and the ellipsis is 3, so the cut falls after 21 code units. Put the
    // pair at code units 20 and 21 so a plain slice keeps only its high half.
    for (let pad = 17; pad <= 22; pad++) {
      const name = agentLabel(view({ displayName: `${"x".repeat(pad)}😀😀😀😀😀😀` })).name;
      expect(name, `pad ${pad}`).not.toMatch(LONE_SURROGATE);
      expect(name.length, `pad ${pad}`).toBeLessThanOrEqual(24);
    }
  });

  it("still ends in an ellipsis and keeps the leading text after a safe cut", () => {
    const name = agentLabel(view({ displayName: `${"x".repeat(20)}😀😀😀😀😀😀` })).name;
    expect(name.startsWith("x".repeat(20))).toBe(true);
    expect(name.endsWith("...")).toBe(true);
  });
});
