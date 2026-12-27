import { describe, expect, it } from "vitest";
import { cardTarget, heldRefusal } from "../../../src/overlays/action-card/target.ts";

// M4.07: which request the action card is about. The card opens for the selected agent when that
// agent has a `needs_you` attention record that points at a request (ARCHITECTURE.md 2.4).
// `attention` is most urgent first, as the store keeps it.

const SINCE = "2026-11-01T11:55:00.000Z";

type Attn = Parameters<typeof cardTarget>[0]["attention"][number];

const record = (agentId: string, over: Partial<Attn> = {}): Attn => ({
  agentId,
  level: "needs_you",
  kind: "permission",
  since: SINCE,
  requestId: `req-${agentId}`,
  heuristic: false,
  ...over,
});

const request = (over: Record<string, unknown> = {}) => ({
  id: "req-a1",
  agentId: "a1",
  sessionId: "sess-1",
  kind: "permission",
  toolName: "Bash",
  answerable: true,
  openedAt: SINCE,
  state: "open",
  ...over,
});

describe("cardTarget", () => {
  it("is null with nothing selected", () => {
    expect(
      cardTarget({
        strict: false,
        selectedId: null,
        attention: [record("a1")],
        requests: { "req-a1": request() },
        agents: {},
      }),
    ).toBeNull();
  });

  // Breaks if the sidebar takes a guessed request that the city, the header and the list set
  // aside under strict attribution (review 477).
  it("sets a guessed request aside under strict attribution, asked for or not", () => {
    const attention = [record("a1", { requestId: "guess", heuristic: true }), record("a1")];
    const requests = {
      guess: request({ id: "guess", heuristic: true }),
      "req-a1": request(),
    };
    const of = (strict: boolean, requestId?: string, records = attention) =>
      cardTarget({
        selectedId: "a1",
        attention: records,
        requests,
        agents: {},
        strict,
        ...(requestId === undefined ? {} : { requestId }),
      })?.requestId;
    expect(of(false)).toBe("guess");
    expect(of(true)).toBe("req-a1");
    expect(of(true, "guess")).toBe("req-a1");
    expect(of(true, undefined, attention.slice(0, 1))).toBeUndefined();
    expect(of(true, "guess", attention.slice(0, 1))).toBeUndefined();
    // Another agent's request never stands in for the one set aside.
    expect(of(true, "guess", [record("a2")])).toBeUndefined();
  });

  it.each([
    ["a waiting agent", { level: "waiting", kind: "idle" }],
    ["a trouble agent", { level: "trouble", kind: "tool_failures" }],
  ])("is null for %s: only needs-you opens the card", (_name, over) => {
    const attention = [record("a1", { ...over, requestId: undefined } as Partial<Attn>)];
    expect(
      cardTarget({ strict: false, selectedId: "a1", attention, requests: {}, agents: {} }),
    ).toBeNull();
  });

  it("is null when the selected agent has no record, even if another agent needs you", () => {
    expect(
      cardTarget({
        strict: false,
        selectedId: "a2",
        attention: [record("a1")],
        requests: { "req-a1": request() },
        agents: {},
      }),
    ).toBeNull();
  });

  it("describes a bridge-held permission request", () => {
    const target = cardTarget({
      strict: false,
      selectedId: "a1",
      attention: [record("a1")],
      requests: { "req-a1": request() },
      agents: { a1: { displayName: "Ada" } },
    });
    expect(target).toMatchObject({
      agentId: "a1",
      agentName: "Ada",
      requestId: "req-a1",
      sessionId: "sess-1",
      toolName: "Bash",
      sinceMs: Date.parse(SINCE),
      answerable: true,
      requestState: "open",
    });
  });

  it("names the agent by its id when it has no display name", () => {
    const target = cardTarget({
      strict: false,
      selectedId: "a1",
      attention: [record("a1")],
      requests: { "req-a1": request() },
      agents: { a1: {} },
    });
    expect(target?.agentName).toBe("a1");
  });

  it("is not answerable for a telemetry-only request, and carries its reason text", () => {
    const target = cardTarget({
      strict: false,
      selectedId: "a1",
      attention: [record("a1", { kind: "input" })],
      requests: {
        "req-a1": request({
          answerable: false,
          kind: "input",
          toolName: undefined,
          reason: { text: "Claude needs your input", masked: false, truncated: false },
        }),
      },
      agents: {},
    });
    expect(target).toMatchObject({ answerable: false, reason: "Claude needs your input" });
  });

  it("is not answerable when the request is missing from state (never offer a decision on a guess)", () => {
    const target = cardTarget({
      strict: false,
      selectedId: "a1",
      attention: [record("a1")],
      requests: {},
      agents: {},
    });
    expect(target).toMatchObject({ requestId: "req-a1", answerable: false });
  });

  it("takes the agent's most urgent needs-you record: the first in the list", () => {
    const attention = [
      record("a1", { requestId: "req-new", since: "2026-11-01T11:59:00.000Z" }),
      record("a1", { requestId: "req-old" }),
    ];
    const target = cardTarget({
      strict: false,
      selectedId: "a1",
      attention,
      requests: { "req-new": request({ id: "req-new" }), "req-old": request({ id: "req-old" }) },
      agents: {},
    });
    expect(target?.requestId).toBe("req-new");
  });

  it("reports the recorded request state when it is not open", () => {
    const target = cardTarget({
      strict: false,
      selectedId: "a1",
      attention: [record("a1")],
      requests: { "req-a1": request({ state: "expired" }) },
      agents: {},
    });
    expect(target?.requestState).toBe("expired");
  });

  // M6.10 (#312): a live heuristic request is never answerable, and the card says so as the agent
  // panel and the history card do. The flag comes from the request record the store holds.
  it("marks the target heuristic when the request record is heuristic", () => {
    const target = cardTarget({
      strict: false,
      selectedId: "a1",
      attention: [record("a1")],
      requests: { "req-a1": request({ heuristic: true, answerable: false }) },
      agents: {},
    });
    expect(target?.heuristic).toBe(true);
  });

  it("does not mark the target heuristic for an ordinary request", () => {
    const target = cardTarget({
      strict: false,
      selectedId: "a1",
      attention: [record("a1")],
      requests: { "req-a1": request({ heuristic: false }) },
      agents: {},
    });
    expect(target?.heuristic ?? false).toBe(false);
  });
});

describe("heldRefusal (M11.17): the held input must be of the request shown", () => {
  const live = {
    projectId: "proj-1",
    requestId: "req-1",
    agentId: "a1",
    sessionId: "sess-1",
    toolName: "Bash",
  };
  const held = {
    projectId: "proj-1",
    requestId: "req-1",
    sessionId: "sess-1",
    toolName: "Bash",
    toolInput: { command: "ls" },
  };

  it("accepts the same project, request, session and tool", () => {
    expect(heldRefusal(held, live)).toBeNull();
  });

  it.each(["projectId", "requestId", "sessionId", "toolName"] as const)(
    "refuses another %s",
    (field) => {
      expect(heldRefusal({ ...held, [field]: "other" }, live)).toBe("mismatch");
    },
  );

  it.each([{ truncated: true }, { clipped: true }, { truncated: "yes" }])(
    "refuses an input marked %o",
    (mark) => {
      expect(heldRefusal({ ...held, ...mark }, live)).toBe("clipped");
    },
  );

  it("accepts an input marked as not cut", () => {
    expect(heldRefusal({ ...held, truncated: false } as typeof held, live)).toBeNull();
  });

  it("passes on what is wrong with the input, judged by its tool", () => {
    expect(heldRefusal({ ...held, toolInput: {} as typeof held.toolInput }, live)).toBe(
      "malformed",
    );
  });
});

describe("cardTarget (M11.17): an ID that is a name every object has", () => {
  it.each(["__proto__", "constructor", "toString"])(
    "reads a request and an agent called %s as unknown when state holds none",
    (id) => {
      const target = cardTarget({
        strict: false,
        selectedId: id,
        attention: [record(id, { requestId: id })],
        requests: {},
        agents: {},
      });
      expect(target).toMatchObject({
        agentName: id,
        requestId: id,
        sessionId: undefined,
        toolName: undefined,
        inputPreview: undefined,
        answerable: false,
        requestState: "open",
      });
    },
  );

  it("never reads a request or an agent that state only inherits", () => {
    const target = cardTarget({
      strict: false,
      selectedId: "a1",
      attention: [record("a1")],
      requests: Object.create({ "req-a1": request() }),
      agents: Object.create({ a1: { displayName: "Inherited" } }),
    });
    expect(target).toMatchObject({ agentName: "a1", sessionId: undefined, answerable: false });
  });
});

describe("cardTarget (M11.18): a numbered card asks for its own request", () => {
  const attention = [
    record("a1", { requestId: "older" }),
    record("a1", { requestId: "newer" }),
    record("a2", { requestId: "theirs" }),
  ];
  const chosen = (requestId: string | undefined) =>
    cardTarget({ strict: false, selectedId: "a1", requestId, attention, requests: {}, agents: {} })
      ?.requestId;

  it("opens the request that was asked for", () => {
    expect(chosen("newer")).toBe("newer");
  });

  it("opens the first open one only when the agent was chosen, not a request", () => {
    expect(chosen(undefined)).toBe("older");
    expect(chosen("gone")).toBeUndefined();
  });

  it("never takes another agent's request", () => {
    expect(chosen("theirs")).toBeUndefined();
  });
});

describe("cardTarget, for a request the engine folded into another", () => {
  const requests = {
    hold: { ...request({ id: "hold" }), mergedRequestIds: ["first"] },
    other: { ...request({ id: "other" }), mergedRequestIds: [] },
  };
  const attention = [record("a1", { requestId: "other" }), record("a1", { requestId: "hold" })];

  it("is the record that holds the asked ID among its merged ones", () => {
    const target = cardTarget({
      strict: false,
      selectedId: "a1",
      requestId: "first",
      attention,
      requests,
      agents: {},
    });
    expect(target).toMatchObject({ requestId: "hold", answerable: true });
  });

  it("is never a different request", () => {
    const target = cardTarget({
      strict: false,
      selectedId: "a1",
      requestId: "unknown",
      attention,
      requests,
      agents: {},
    });
    expect(target).toBeNull();
  });
});
