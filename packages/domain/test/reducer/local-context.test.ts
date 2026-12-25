import { describe, expect, it } from "vitest";
import { initialState, type ProjectState, reduce } from "../../src/reducer/index.ts";
import { deepFreeze, type EnvelopeFields, eventStream } from "./events.ts";

// M11.10 (#578): the masked first prompt line and the optional title of a session. The engine
// stores a payload with no `promptLine` when a prompt's first line is blank or withheld.

const AGENT = "claude-code:s1";
const who: EnvelopeFields = { agentId: AGENT, sessionId: "s1", sourceId: "claude-code" };
const at = (seconds: number): string => `2026-10-30T10:00:${String(seconds).padStart(2, "0")}Z`;

function session(events: Parameters<typeof reduce>[1][]): ProjectState {
  return events.reduce((state, event) => reduce(deepFreeze(state), event), initialState("p1"));
}
const currentSession = (state: ProjectState) => {
  const found = state.sessions.s1;
  if (!found) throw new Error("no session");
  return found;
};

describe("the prompt line of a session", () => {
  it("is cleared by a submission whose first line was blank", () => {
    const emit = eventStream();
    const first = session([
      emit("session.prompt_submitted", { promptLine: "Fix the login form" }, who),
    ]);
    expect(currentSession(first).promptLine).toBe("Fix the login form");

    // "\nsecond line" is stored as an empty payload: a second line is never shown.
    const next = reduce(first, emit("session.prompt_submitted", {}, who));
    expect(currentSession(next).promptLine).toBeUndefined();
  });

  it("is replaced by the next submission", () => {
    const emit = eventStream();
    const state = session([
      emit("session.prompt_submitted", { promptLine: "Fix the login form" }, who),
      emit("session.turn_ended", {}, who),
      emit("session.prompt_submitted", { promptLine: "Add a logout button" }, who),
    ]);
    expect(currentSession(state).promptLine).toBe("Add a logout button");
  });

  it("stays after its turn ends and after other events", () => {
    const emit = eventStream();
    const state = session([
      emit("session.prompt_submitted", { promptLine: "Fix the login form" }, who),
      emit("activity.started", { activity: "implementing" }, who),
      emit("session.turn_ended", {}, who),
      emit("session.idle_prompt", {}, who),
    ]);
    expect(currentSession(state).promptLine).toBe("Fix the login form");
  });

  it.each([
    ["with a line", { promptLine: "Older words" }],
    ["without one", {}],
  ])("ignores an older late submission %s", (_name, payload) => {
    const emit = eventStream();
    const state = session([
      emit(
        "session.prompt_submitted",
        { promptLine: "Newer words" },
        { ...who, occurredAt: at(20) },
      ),
      emit("session.prompt_submitted", payload, { ...who, occurredAt: at(10), late: true }),
    ]);
    expect(currentSession(state).promptLine).toBe("Newer words");
  });

  it("keeps a newer blank submission against an older late line", () => {
    const emit = eventStream();
    const state = session([
      emit("session.prompt_submitted", {}, { ...who, occurredAt: at(20) }),
      emit(
        "session.prompt_submitted",
        { promptLine: "Older words" },
        { ...who, occurredAt: at(10), late: true },
      ),
    ]);
    expect(currentSession(state).promptLine).toBeUndefined();
  });

  it("shows nothing for a late submission that a later turn event has overtaken", () => {
    const emit = eventStream();
    const state = session([
      emit(
        "session.prompt_submitted",
        { promptLine: "First words" },
        { ...who, occurredAt: at(1) },
      ),
      emit("session.turn_ended", {}, { ...who, occurredAt: at(30) }),
      emit(
        "session.prompt_submitted",
        { promptLine: "Second words" },
        { ...who, occurredAt: at(10), late: true },
      ),
    ]);
    expect(currentSession(state).promptLine).toBeUndefined();
  });

  it("applies spooled events replayed in their own order", () => {
    const emit = eventStream();
    const late = { ...who, late: true };
    const state = session([
      emit("session.prompt_submitted", { promptLine: "Spooled words" }, late),
      emit("session.turn_ended", {}, late),
    ]);
    expect(currentSession(state).promptLine).toBe("Spooled words");
  });

  it("is cleared when an ended session starts again, and an earlier run cannot restore it", () => {
    const emit = eventStream();
    const started = session([
      emit("session.started", {}, { ...who, occurredAt: at(1) }),
      emit("session.prompt_submitted", { promptLine: "Old run" }, { ...who, occurredAt: at(2) }),
      emit("session.ended", {}, { ...who, occurredAt: at(3) }),
    ]);
    expect(currentSession(started).promptLine).toBe("Old run");

    const reopened = reduce(started, emit("session.started", {}, { ...who, occurredAt: at(20) }));
    expect(currentSession(reopened).promptLine).toBeUndefined();

    const late = reduce(
      reopened,
      emit(
        "session.prompt_submitted",
        { promptLine: "Old run again" },
        { ...who, occurredAt: at(10), late: true },
      ),
    );
    expect(currentSession(late).promptLine).toBeUndefined();
  });

  it("keeps a line that the new run sent before its start arrived", () => {
    const emit = eventStream();
    const state = session([
      emit("session.ended", {}, { ...who, occurredAt: at(3) }),
      emit("session.prompt_submitted", { promptLine: "New run" }, { ...who, occurredAt: at(22) }),
      emit("session.started", {}, { ...who, occurredAt: at(20) }),
    ]);
    expect(currentSession(state).promptLine).toBe("New run");
  });

  it("stays through a start of the same run, such as after a compact", () => {
    const emit = eventStream();
    const state = session([
      emit("session.started", {}, who),
      emit("session.prompt_submitted", { promptLine: "Still this turn" }, who),
      emit("session.started", {}, who),
    ]);
    expect(currentSession(state).promptLine).toBe("Still this turn");
  });

  describe("when a resume's start arrives before the earlier run's end", () => {
    const early = (occurredAt: string, line: string, late = false) =>
      ["session.prompt_submitted", { promptLine: line }, { ...who, occurredAt, late }] as const;

    it("is cleared by that end, and a prompt from before the end cannot restore it", () => {
      const emit = eventStream();
      const resumed = session([
        emit("session.started", {}, { ...who, occurredAt: at(1) }),
        emit(...early(at(5), "Old run")),
        emit("session.started", {}, { ...who, occurredAt: at(20) }),
      ]);
      const ended = reduce(resumed, emit("session.ended", {}, { ...who, occurredAt: at(10) }));
      expect(currentSession(ended).endedAt).toBeUndefined();
      expect(currentSession(ended).promptLine).toBeUndefined();

      const late = reduce(ended, emit(...early(at(8), "Old run again", true)));
      expect(currentSession(late).promptLine).toBeUndefined();
      const next = reduce(late, emit(...early(at(22), "New run")));
      expect(currentSession(next).promptLine).toBe("New run");
    });

    it.each([
      ["before", 15],
      ["after", 25],
    ])("keeps what the new run sent %s its start", (_name, seconds) => {
      const emit = eventStream();
      const state = session([
        emit("session.started", {}, { ...who, occurredAt: at(1) }),
        emit(...early(at(seconds), "New run")),
        emit("session.started", {}, { ...who, occurredAt: at(20) }),
        emit("session.ended", {}, { ...who, occurredAt: at(10) }),
      ]);
      expect(currentSession(state).promptLine).toBe("New run");
    });
  });

  // The shim dates a spooled hook to the whole second, so within one second the order is unknown.
  it("shows no line when a spooled submission may be the newer one", () => {
    const emit = eventStream();
    const live = session([
      emit(
        "session.prompt_submitted",
        { promptLine: "Live words" },
        { ...who, occurredAt: "2026-10-30T10:00:05.200Z" },
      ),
    ]);
    for (const payload of [{ promptLine: "Spooled words" }, {}]) {
      const spooled = { ...who, occurredAt: at(5), late: true };
      const state = reduce(live, emit("session.prompt_submitted", payload, spooled));
      expect(currentSession(state).promptLine).toBeUndefined();
    }
    // Dated precisely, or to an earlier second, it is the older one.
    for (const occurredAt of [at(4), "2026-10-30T10:00:05.000001Z"]) {
      const older = { ...who, occurredAt, late: true };
      const kept = reduce(live, emit("session.prompt_submitted", { promptLine: "Older" }, older));
      expect(currentSession(kept).promptLine).toBe("Live words");
    }
  });

  it("shows no line when a spooled submission may be newer, just after a reopening", () => {
    const emit = eventStream();
    const state = session([
      emit("session.started", {}, { ...who, occurredAt: at(1) }),
      emit("session.ended", {}, { ...who, occurredAt: at(3) }),
      emit("session.started", {}, { ...who, occurredAt: "2026-10-30T10:00:05.200Z" }),
      emit(
        "session.prompt_submitted",
        { promptLine: "Live words" },
        { ...who, occurredAt: "2026-10-30T10:00:05.300Z" },
      ),
      emit("session.prompt_submitted", {}, { ...who, occurredAt: at(5), late: true }),
    ]);
    expect(currentSession(state).promptLine).toBeUndefined();
  });

  // A live event is dated to the millisecond, so a whole second is exact there.
  it.each([
    ["prompt", "session.prompt_submitted"],
    ["end", "session.ended"],
  ] as const)("stays when a live %s of the earlier run arrives after it", (_name, type) => {
    const emit = eventStream();
    const state = session([
      emit("session.started", {}, { ...who, occurredAt: at(1) }),
      ...(type === "session.ended"
        ? []
        : [emit("session.ended", {}, { ...who, occurredAt: at(3) })]),
      emit("session.started", {}, { ...who, occurredAt: "2026-10-30T10:00:05.100Z" }),
      emit(
        "session.prompt_submitted",
        { promptLine: "New run" },
        { ...who, occurredAt: "2026-10-30T10:00:05.200Z" },
      ),
      emit(type, {}, { ...who, occurredAt: "2026-10-30T10:00:05.000Z" }),
    ]);
    expect(currentSession(state).promptLine).toBe("New run");
  });

  it("is cleared by an earlier run's spooled end from the same second", () => {
    const emit = eventStream();
    const state = session([
      emit("session.started", {}, { ...who, occurredAt: at(1) }),
      emit(
        "session.prompt_submitted",
        { promptLine: "Old run" },
        { ...who, occurredAt: "2026-10-30T10:00:05.200Z" },
      ),
      emit("session.started", {}, { ...who, occurredAt: at(20) }),
      emit("session.ended", {}, { ...who, occurredAt: at(5), late: true }),
    ]);
    expect(currentSession(state).endedAt).toBeUndefined();
    expect(currentSession(state).promptLine).toBeUndefined();
  });

  it("is never set by an agent that does not own the session", () => {
    const emit = eventStream();
    const state = session([
      emit("session.prompt_submitted", { promptLine: "Lead words" }, who),
      emit(
        "session.prompt_submitted",
        { promptLine: "Helper words" },
        { ...who, agentId: "claude-code:s1:helper" },
      ),
      emit(
        "session.started",
        { title: "Helper title" },
        { ...who, agentId: "claude-code:s1:helper" },
      ),
    ]);
    expect(currentSession(state).promptLine).toBe("Lead words");
    expect(currentSession(state).title).toBeUndefined();
  });
});

describe("the title of a session", () => {
  const started = (title: string | undefined, seconds: number, late = false) =>
    [
      "session.started",
      title === undefined ? {} : { title },
      { ...who, occurredAt: at(seconds), late },
    ] as const;

  it("is set by a start, and replaced or cleared by a newer one", () => {
    const emit = eventStream();
    const first = session([emit(...started("Login work", 1))]);
    expect(currentSession(first).title).toBe("Login work");
    const renamed = reduce(first, emit(...started("Logout work", 2)));
    expect(currentSession(renamed).title).toBe("Logout work");
    const unnamed = reduce(renamed, emit(...started(undefined, 3)));
    expect(currentSession(unnamed).title).toBeUndefined();
  });

  it("is not overwritten by an older late start", () => {
    const emit = eventStream();
    const state = session([
      emit(...started("Login work", 1)),
      emit("session.ended", {}, { ...who, occurredAt: at(40) }),
      emit(...started("Newer name", 30, true)),
      emit(...started("Older name", 20, true)),
    ]);
    expect(currentSession(state).title).toBe("Newer name");
  });

  it("does not name the agent", () => {
    const emit = eventStream();
    const state = session([
      emit(
        "agent.registered",
        { sourceAgentId: "s1", displayName: "jordan", role: "main", kind: "session" },
        who,
      ),
      emit(...started("Login work", 1)),
    ]);
    expect(state.agents[AGENT]?.displayName).toBe("jordan");
    expect(JSON.stringify(state.agents)).not.toContain("Login work");
  });

  it("leaves a session that reports neither with neither field", () => {
    const emit = eventStream();
    const state = session([
      emit("session.started", {}, who),
      emit("session.prompt_submitted", {}, who),
    ]);
    expect(currentSession(state)).not.toHaveProperty("title");
    expect(currentSession(state)).not.toHaveProperty("promptLine");
  });
});
