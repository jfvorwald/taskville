import { describe, expect, it } from "vitest";
import type { StoredEnvelope } from "../../../../packages/protocol/src/index.ts";
import { cityChanges, recentChanges } from "../../src/data/recent.ts";
import { at, type Emit, eventLog, type Ids, register } from "./fake-city-engine.ts";

/** A tool call's start and finish, received at `seconds`. */
function call(
  emit: Emit,
  id: string,
  toolName: string,
  filePaths: string[],
  seconds: number,
  agentId = "a1",
  phase = "succeeded",
): StoredEnvelope[] {
  const ids: Ids = { agentId, at: seconds };
  return [
    emit("tool_call.started", { toolCallId: id, toolName, filePaths }, ids),
    emit("tool_call.finished", { toolCallId: id, phase }, ids),
  ];
}

const edit = (emit: Emit, id: string, path: string, seconds: number, agentId = "a1") =>
  call(emit, id, "Edit", [path], seconds, agentId);

/** What the changes are, briefly. */
const brief = (events: readonly StoredEnvelope[]) =>
  recentChanges(events).map((c) =>
    c.kind === "tool_call.finished" ? [c.operation, c.phase, c.paths.join()] : [c.kind],
  );

const marker = (emit: Emit, activity: string, seconds: number, agentId = "a1") =>
  emit("activity.started", { activity }, { agentId, at: seconds });

describe("changes", () => {
  it("has none for an empty tail", () => {
    expect(recentChanges([])).toEqual([]);
  });

  it("gives a commit its own kind, with no agent", () => {
    const emit = eventLog("pa");
    const commit = emit(
      "git.commit",
      { repo: "/work/pa", sha: "abcdef1", parents: ["1234567"], subject: "Add the door" },
      { at: 29 },
    );
    expect(recentChanges([commit])).toEqual([
      {
        kind: "git.commit",
        projectId: "pa",
        eventId: commit.eventId,
        receivedAt: at(29),
        sequence: 1,
        repo: "/work/pa",
        sha: "abcdef1",
        subject: "Add the door",
      },
    ]);
  });

  it("gives a finished call its operation, path and start", () => {
    const emit = eventLog("pa");
    const [start, finish] = [
      emit(
        "tool_call.started",
        { toolCallId: "t1", toolName: "Read", filePaths: ["src/a.ts"], summary: "src/a.ts" },
        { agentId: "a1", sessionId: "s1", at: 1 },
      ),
      emit(
        "tool_call.finished",
        { toolCallId: "t1", phase: "failed", summary: "cat: no such file" },
        { agentId: "a1", sessionId: "s1", at: 4 },
      ),
    ];
    expect(recentChanges([start, finish])).toEqual([
      {
        kind: "tool_call.finished",
        projectId: "pa",
        agentId: "a1",
        sessionId: "s1",
        eventId: finish.eventId,
        receivedAt: at(4),
        sequence: 2,
        startedAt: at(1),
        phase: "failed",
        operation: "read",
        toolName: "Read",
        paths: ["src/a.ts"],
        summary: "src/a.ts",
      },
    ]);
  });

  it("does not mix two agents' calls that share an ID", () => {
    const emit = eventLog("pa");
    const [startA, endA] = call(emit, "t1", "Edit", ["a.ts"], 1, "a1");
    const [startB, endB] = call(emit, "t1", "Read", ["b.ts"], 1, "a2");
    expect(brief([startA, startB, endA, endB] as StoredEnvelope[])).toEqual([
      ["edit", "succeeded", "a.ts"],
      ["read", "succeeded", "b.ts"],
    ]);
  });

  it("says when a request's agent was guessed, also once it is resolved", () => {
    const emit = eventLog("pa");
    const ids = { agentId: "a1", at: 1 };
    const events = [
      emit("request.opened", { requestId: "r", kind: "permission", heuristic: true }, ids),
      emit("request.resolved", { requestId: "r", resolution: "answered_elsewhere" }, ids),
    ];
    expect(recentChanges(events)).toMatchObject([{ heuristic: true }, { heuristic: true }]);
  });

  it("falls back to the phase when the start is missing", () => {
    const emit = eventLog("pa");
    const finish = emit(
      "tool_call.finished",
      { toolCallId: "t1", phase: "returned" },
      { agentId: "a1" },
    );
    const [change] = recentChanges([finish]);
    expect(change).toMatchObject({ kind: "tool_call.finished", phase: "returned", paths: [] });
    expect(change).not.toHaveProperty("operation");
    expect(change).not.toHaveProperty("toolName");
    expect(change).not.toHaveProperty("startedAt");
  });

  it("never carries an input preview, command output or a task's text", () => {
    const emit = eventLog("pa");
    const changes = recentChanges([
      emit(
        "request.opened",
        { requestId: "r1", kind: "permission", toolName: "Bash", inputPreview: "SECRET input" },
        { agentId: "a1" },
      ),
      emit(
        "test.result",
        { passed: 1, failed: 0, skipped: 0, summary: "SECRET output" },
        { agentId: "a1", at: 1 },
      ),
      emit(
        "team.message",
        { to: "lead", kind: "message", summary: "SECRET" },
        { agentId: "a1", at: 1 },
      ),
      emit("request.resolved", { requestId: "r1", resolution: "answered_here" }, { at: 2 }),
    ]);
    expect(changes.map((c) => c.kind)).toEqual([
      "request.opened",
      "test.result",
      "team.message",
      "request.resolved",
    ]);
    expect(JSON.stringify(changes)).not.toContain("SECRET");
    expect(changes[3]).toMatchObject({
      requestId: "r1",
      requestKind: "permission",
      toolName: "Bash",
      startedAt: at(0),
    });
  });

  it("passes the prompt line and title on only when they are there", () => {
    const emit = eventLog("pa");
    const ids = { agentId: "a1", sessionId: "s1" };
    const started = emit("session.started", {}, ids);
    const prompt = emit("session.prompt_submitted", {}, ids);
    // No schema carries these yet; a later engine adds them to the same payloads.
    const titled = { ...started, payload: { title: "Door work" } } as unknown as StoredEnvelope;
    const lined = {
      ...prompt,
      payload: { promptLine: "fix the door" },
    } as unknown as StoredEnvelope;

    const bare = recentChanges([started, prompt]);
    expect(bare[0]).not.toHaveProperty("title");
    expect(bare[1]).not.toHaveProperty("promptLine");
    const full = recentChanges([titled, lined]);
    expect(full[0]).toMatchObject({ kind: "session.started", title: "Door work" });
    expect(full[1]).toMatchObject({
      kind: "session.prompt_submitted",
      promptLine: "fix the door",
    });
  });

  it("says nothing of tool starts, registrations or repeated activity markers", () => {
    const emit = eventLog("pa");
    const events = [
      register(emit, "a1"),
      marker(emit, "testing", 1),
      emit("tool_call.started", { toolCallId: "t1", toolName: "Bash" }, { agentId: "a1", at: 1 }),
      marker(emit, "testing", 2),
    ];
    expect(recentChanges(events)).toEqual([
      expect.objectContaining({ kind: "activity.started", activity: "testing", heuristic: false }),
    ]);
  });
});

describe("a call ID used again", () => {
  const ids = (at: number, occurred = at) => ({ agentId: "a1", sessionId: "s1", at, occurred });
  const start = (emit: Emit, path: string, ...times: [number, number?]) =>
    emit(
      "tool_call.started",
      { toolCallId: "t1", toolName: "Edit", filePaths: [path] },
      ids(...times),
    );
  const finish = (emit: Emit, ...times: [number, number?]) =>
    emit("tool_call.finished", { toolCallId: "t1", phase: "succeeded" }, ids(...times));

  it("gives a completion from a spool no start from after it", () => {
    const emit = eventLog("pa");
    const spooled = emit(
      "tool_call.finished",
      { toolCallId: "t1", phase: "succeeded" },
      { ...ids(11, 5), late: true },
    );
    const again = [start(emit, "b.ts", 10), finish(emit, 12)];
    expect(brief([again[0], spooled, again[1]] as StoredEnvelope[])).toEqual([
      [undefined, "succeeded", ""],
      ["edit", "succeeded", "b.ts"],
    ]);
  });

  it("gives a completion whose start was cut off no start of the next call", () => {
    const emit = eventLog("pa");
    expect(brief([finish(emit, 2), start(emit, "b.ts", 5)])).toEqual([
      [undefined, "succeeded", ""],
    ]);
  });

  it("keeps a live pair together when the clock steps back between", () => {
    const emit = eventLog("pa");
    expect(brief([start(emit, "a.ts", 10), finish(emit, 8)])).toEqual([
      ["edit", "succeeded", "a.ts"],
    ]);
  });

  it("gives each completion its own start", () => {
    const emit = eventLog("pa");
    const events = [
      start(emit, "a.ts", 1),
      finish(emit, 2),
      start(emit, "b.ts", 10),
      finish(emit, 11),
    ];
    expect(brief(events)).toEqual([
      ["edit", "succeeded", "a.ts"],
      ["edit", "succeeded", "b.ts"],
    ]);
  });

  it("pairs a start that arrived late when there is only one it can be", () => {
    const emit = eventLog("pa");
    expect(brief([finish(emit, 2), start(emit, "a.ts", 3, 1)])).toEqual([
      ["edit", "succeeded", "a.ts"],
    ]);
  });

  it("claims no start for a completion that has none", () => {
    const emit = eventLog("pa");
    const events = [
      finish(emit, 1),
      start(emit, "a.ts", 2),
      finish(emit, 3),
      finish(emit, 4),
      start(emit, "b.ts", 5),
    ];
    expect(brief(events)).toEqual([
      [undefined, "succeeded", ""],
      ["edit", "succeeded", "a.ts"],
      [undefined, "succeeded", ""],
    ]);
  });
});

describe("folding file operations", () => {
  it("folds four edits, and a failure between them ends the group", () => {
    const emit = eventLog("pa");
    const events = [
      ...edit(emit, "t1", "a.ts", 1),
      ...edit(emit, "t2", "b.ts", 2),
      ...call(emit, "t3", "Edit", ["c.ts"], 3, "a1", "failed"),
      ...edit(emit, "t4", "d.ts", 4),
    ];
    expect(brief(events)).toEqual([
      ["edit", "succeeded", "a.ts,b.ts"],
      ["edit", "failed", "c.ts"],
      ["edit", "succeeded", "d.ts"],
    ]);
    const [group] = recentChanges(events);
    expect(group).toMatchObject({ receivedAt: at(2), sequence: 4, startedAt: at(1) });
  });

  it("counts distinct paths through the matching starts and repeated markers", () => {
    const emit = eventLog("pa");
    const step = (id: string, path: string, seconds: number) => {
      const [start, finish] = edit(emit, id, path, seconds);
      return [start as StoredEnvelope, marker(emit, "implementing", seconds), finish];
    };
    const events = [
      ...step("t1", "a.ts", 1),
      ...step("t2", "b.ts", 2),
      ...step("t3", "a.ts", 3),
    ] as StoredEnvelope[];
    // The first marker is news; the repeats are not, and none of them end the group.
    expect(brief(events)).toEqual([["activity.started"], ["edit", "succeeded", "a.ts,b.ts"]]);
  });

  it("folds up to five seconds from the first completion", () => {
    const emit = eventLog("pa");
    const events = [
      ...edit(emit, "t1", "a.ts", 1),
      ...edit(emit, "t2", "b.ts", 4),
      ...edit(emit, "t3", "c.ts", 6),
      ...edit(emit, "t4", "d.ts", 7),
    ];
    expect(brief(events)).toEqual([
      ["edit", "succeeded", "a.ts,b.ts,c.ts"],
      ["edit", "succeeded", "d.ts"],
    ]);
  });

  it.each<[string, (emit: Emit) => StoredEnvelope[]]>([
    ["another actor", (emit) => edit(emit, "x", "x.ts", 2, "a2")],
    ["another operation", (emit) => call(emit, "x", "Read", ["x.ts"], 2)],
    [
      "another tool's start",
      (emit) => [
        emit("tool_call.started", { toolCallId: "x", toolName: "Bash" }, { agentId: "a1", at: 2 }),
      ],
    ],
    ["a commit", (emit) => [emit("git.commit", { repo: "/w", sha: "abcdef1", parents: [] })]],
    [
      "a request",
      (emit) => [
        emit("request.opened", { requestId: "r", kind: "input" }, { agentId: "a1", at: 2 }),
      ],
    ],
    [
      "a turn boundary",
      (emit) => [emit("session.turn_ended", {}, { agentId: "a1", sessionId: "s" })],
    ],
    ["a helper's return", (emit) => [emit("agent.finished", {}, { agentId: "h", at: 2 })]],
    ["anything else", (emit) => [emit("agent.connected", {}, { agentId: "a1", at: 2 })]],
    ["a changed activity", (emit) => [marker(emit, "testing", 2)]],
  ])("ends a group at %s", (_name, between) => {
    const emit = eventLog("pa");
    const events = [
      ...edit(emit, "t1", "a.ts", 1),
      ...between(emit),
      ...edit(emit, "t2", "b.ts", 3),
    ];
    const edits = recentChanges(events).filter(
      (c) => c.kind === "tool_call.finished" && c.operation === "edit" && c.agentId === "a1",
    );
    expect(edits.map((c) => c.kind === "tool_call.finished" && c.paths)).toEqual([
      ["a.ts"],
      ["b.ts"],
    ]);
  });

  it("does not fold a call received before the group's first", () => {
    const emit = eventLog("pa");
    const events = [...edit(emit, "t1", "a.ts", 20), ...edit(emit, "t2", "b.ts", 3)];
    expect(brief(events)).toEqual([
      ["edit", "succeeded", "a.ts"],
      ["edit", "succeeded", "b.ts"],
    ]);
  });

  it("counts one file once, however its path was spelled", () => {
    const emit = eventLog("pa");
    const events = [
      ...edit(emit, "t1", "/work/src/a.ts", 1),
      ...edit(emit, "t2", "/work/src/./a.ts", 2),
      ...edit(emit, "t3", "/work//src/a.ts", 3),
      ...edit(emit, "t4", "/work/src/../a.ts", 4),
    ];
    // `..` may lead through a link, so it stays a path of its own.
    expect(brief(events)).toEqual([["edit", "succeeded", "/work/src/a.ts,/work/src/../a.ts"]]);
  });

  it("folds after a failure close to a clipped start", () => {
    const emit = eventLog("pa");
    emit("agent.connected", {}, { agentId: "a1" }); // sequence 1, outside the tail
    const clipped = [
      ...call(emit, "t1", "Edit", ["a.ts"], 1, "a1", "failed"),
      ...edit(emit, "t2", "b.ts", 2),
      ...edit(emit, "t3", "c.ts", 3),
    ];
    expect(brief(clipped)).toEqual([
      ["edit", "failed", "a.ts"],
      ["edit", "succeeded", "b.ts,c.ts"],
    ]);
  });

  it("ends a group at the start of a call that does not join it", () => {
    const emit = eventLog("pa");
    const start = (id: string, seconds: number) =>
      emit(
        "tool_call.started",
        { toolCallId: id, toolName: "Edit", filePaths: [`${id}.ts`] },
        { agentId: "a1", at: seconds },
      );
    const finish = (id: string, seconds: number) =>
      emit(
        "tool_call.finished",
        { toolCallId: id, phase: "succeeded" },
        { agentId: "a1", at: seconds },
      );
    // `slow` is still running, or finishes too late for the group.
    const running = [
      start("a", 1),
      start("b", 1),
      finish("a", 2),
      start("slow", 2),
      finish("b", 3),
    ];
    const separate = [
      ["edit", "succeeded", "a.ts"],
      ["edit", "succeeded", "b.ts"],
    ];
    expect(brief(running)).toEqual(separate);
    expect(brief([...running, finish("slow", 9)])).toEqual([
      ...separate,
      ["edit", "succeeded", "slow.ts"],
    ]);
  });

  it("ends a group at the start of a call with no recorded path", () => {
    const emit = eventLog("pa");
    const ids = (seconds: number) => ({ agentId: "a1", at: seconds });
    const events = [
      ...edit(emit, "t1", "a.ts", 1),
      emit("tool_call.started", { toolCallId: "x", toolName: "Edit" }, ids(2)),
      ...edit(emit, "t2", "b.ts", 3),
      emit("tool_call.finished", { toolCallId: "x", phase: "succeeded" }, ids(4)),
    ];
    expect(brief(events)).toEqual([
      ["edit", "succeeded", "a.ts"],
      ["edit", "succeeded", "b.ts"],
      ["edit", "succeeded", ""],
    ]);
  });

  it("folds calls that overlap", () => {
    const emit = eventLog("pa");
    const ids = (seconds: number) => ({ agentId: "a1", at: seconds });
    const start = (id: string, seconds: number) =>
      emit(
        "tool_call.started",
        { toolCallId: id, toolName: "Edit", filePaths: [`${id}.ts`] },
        ids(seconds),
      );
    const finish = (id: string, seconds: number) =>
      emit("tool_call.finished", { toolCallId: id, phase: "succeeded" }, ids(seconds));
    const events = [
      start("a", 1),
      finish("a", 2),
      start("b", 2),
      start("c", 2),
      finish("c", 3),
      finish("b", 4),
    ];
    expect(brief(events)).toEqual([["edit", "succeeded", "a.ts,c.ts,b.ts"]]);
  });

  it("folds after a changed activity close to a clipped start", () => {
    const emit = eventLog("pa");
    emit("agent.connected", {}, { agentId: "a1" }); // sequence 1, outside the tail
    const tail = (...activities: string[]) => [
      ...activities.map((activity) => marker(emit, activity, 1)),
      ...edit(emit, "t1", "a.ts", 2),
      ...edit(emit, "t2", "b.ts", 3),
    ];
    const edits = (events: StoredEnvelope[]) =>
      brief(events).filter(([kind]) => kind === "edit").length;
    expect(edits(tail("testing", "implementing"))).toBe(1);
    // The first may repeat one before the cut.
    expect(edits(tail("implementing", "implementing"))).toBe(2);
  });

  it("does not fold a call with no recorded path", () => {
    const emit = eventLog("pa");
    const events = [...call(emit, "t1", "Edit", [], 1), ...call(emit, "t2", "Edit", [], 2)];
    expect(recentChanges(events)).toHaveLength(2);
  });

  it("gives no total for a group that may have begun before a clipped tail", () => {
    const emit = eventLog("pa");
    emit("agent.connected", {}, { agentId: "a1" }); // sequence 1, outside the tail
    const clipped = [
      ...edit(emit, "t1", "a.ts", 1),
      ...edit(emit, "t2", "b.ts", 2),
      emit("session.turn_ended", {}, { agentId: "a1", sessionId: "s", at: 3 }),
      ...edit(emit, "t3", "c.ts", 4),
      ...edit(emit, "t4", "d.ts", 5),
    ];
    expect(brief(clipped)).toEqual([
      ["edit", "succeeded", "a.ts"],
      ["edit", "succeeded", "b.ts"],
      ["session.turn_ended"],
      ["edit", "succeeded", "c.ts,d.ts"],
    ]);
  });
});

describe("order", () => {
  it("puts the most significant change last among those received together", () => {
    const emit = eventLog("pa");
    const ids = { agentId: "a1", sessionId: "s1", at: 5 };
    const events = [
      emit("session.turn_failed", {}, ids),
      emit("request.opened", { requestId: "r1", kind: "input" }, ids),
      emit("agent.finished", {}, { agentId: "h", at: 5 }),
      emit("session.turn_ended", {}, ids),
      emit("git.commit", { repo: "/w", sha: "abcdef1", parents: [] }, { at: 5 }),
      emit("activity.started", { activity: "testing" }, ids),
      ...call(emit, "t1", "Read", ["a.ts"], 5),
    ];
    expect(recentChanges(events).map((c) => c.kind)).toEqual([
      "tool_call.finished",
      "activity.started",
      "git.commit",
      "session.turn_ended",
      "agent.finished",
      "request.opened",
      "session.turn_failed",
    ]);
  });

  it("folds in the order of the city, where another project's change ends a group", () => {
    const a = eventLog("pa");
    const b = eventLog("pb");
    const edits = [1, 4, 6, 7].flatMap((n) => edit(a, `t${n}`, `${n}.ts`, n));
    const commit = b("git.commit", { repo: "/w", sha: "abcdef1", parents: [] }, { at: 2 });
    const paths = (changes: ReturnType<typeof cityChanges>) =>
      changes.map((c) => (c.kind === "tool_call.finished" ? c.paths.join() : c.kind));
    expect(paths(recentChanges(edits))).toEqual(["1.ts,4.ts,6.ts", "7.ts"]);
    // The five seconds count from the first completion after the commit.
    expect(paths(cityChanges([edits, [commit]]))).toEqual(["1.ts", "git.commit", "4.ts,6.ts,7.ts"]);
    expect(cityChanges([edits, []])).toEqual(recentChanges(edits));
  });

  it("keeps a project's own group ends in the city", () => {
    const a = eventLog("pa");
    const b = eventLog("pb");
    const events = [
      ...edit(a, "t1", "a.ts", 1),
      a("agent.connected", {}, { agentId: "a1", at: 2 }),
      ...edit(a, "t2", "b.ts", 3),
    ];
    const other = edit(b, "t1", "x.ts", 0);
    expect(cityChanges([events, other])).toHaveLength(3);
  });

  it("keeps sequence order when the clock steps back", () => {
    const emit = eventLog("pa");
    const events = [
      emit("session.turn_ended", {}, { agentId: "a1", sessionId: "s", at: 9 }),
      emit("session.turn_failed", {}, { agentId: "a1", sessionId: "s", at: 2 }),
    ];
    expect(recentChanges(events).map((c) => c.sequence)).toEqual([1, 2]);
  });

  it("merges projects by receipt time, then project, then sequence, newest last", () => {
    const a = eventLog("pa");
    const b = eventLog("pb");
    const ids = (seconds: number) => ({ agentId: "a1", sessionId: "s", at: seconds });
    const merged = cityChanges([
      [
        b("session.turn_ended", {}, ids(1)),
        b("session.turn_failed", {}, ids(3)),
        b("session.turn_ended", {}, ids(5)),
      ],
      [a("session.turn_ended", {}, ids(3)), a("session.idle_prompt", {}, ids(4))],
    ]);
    expect(merged.map((c) => [c.projectId, c.sequence])).toEqual([
      ["pb", 1],
      ["pa", 1],
      ["pb", 2],
      ["pa", 2],
      ["pb", 3],
    ]);
  });
});

// M11.58 (#789): an expiry that only ends a hold is no news of the agent. The request still waits.
describe("an expiry that ends a hold", () => {
  const expiry = (stillWaits?: "yes" | "possibly") => {
    const emit = eventLog("pa");
    return brief([
      emit("request.opened", { requestId: "r", kind: "permission" }, { agentId: "a1", at: 1 }),
      emit(
        "request.expired",
        { requestId: "r", ...(stillWaits === undefined ? {} : { stillWaits }) },
        { agentId: "a1", sourceId: "taskville:engine", at: 2 },
      ),
    ]);
  };

  it.each(["yes", "possibly"] as const)("adds no change where it still waits: %s", (word) => {
    expect(expiry(word)).toEqual([["request.opened"]]);
  });

  it("is told where the request is over", () => {
    expect(expiry()).toContainEqual(["request.expired"]);
  });
});
