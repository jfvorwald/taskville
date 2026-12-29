import { createHmac } from "node:crypto";
import {
  type Activity,
  encodeWatchState,
  WATCH_MAX_BYTES,
  WATCH_WORK,
  type WatchState,
} from "@taskville/protocol";
import { describe, expect, it } from "vitest";
import { BRIDGE_SOURCE_ID } from "../../src/reducer/attention/index.ts";
import { initialState, type ProjectState, reduce } from "../../src/reducer/index.ts";
import { projectWatch, type WatchInput } from "../../src/watch/index.ts";
import { type Emit, eventStream } from "../reducer/events.ts";

// M12.01: what of a project state may leave the machine. Invented names only.

const hashWith = (secret: string) => (message: string) =>
  createHmac("sha256", secret).update(message).digest();
const hash = hashWith("invented-id-secret");
const hashed = (...parts: string[]) =>
  createHmac("sha256", "invented-id-secret")
    .update(JSON.stringify(parts))
    .digest("hex")
    .slice(0, 16);
const projectIdOf = (projectId: string) => hashed("project", projectId);
const agentIdOf = (agentId: string, projectId = "p1") => hashed("agent", projectId, agentId);
/** Project IDs in the order they are sent: that of their hashes. */
const inOrder = (projectIds: readonly string[]) =>
  [...projectIds].sort((a, b) => (projectIdOf(a) < projectIdOf(b) ? -1 : 1));

type Fields = Parameters<Emit>[2];
type Steps = (
  emit: Emit,
  apply: <E extends Parameters<typeof reduce>[1]>(event: E) => void,
) => void;

function built(steps: Steps, projectId = "p1"): ProjectState {
  let state = initialState(projectId);
  steps(eventStream(projectId), (event) => {
    state = reduce(state, event);
  });
  return state;
}

const input = (projects: ProjectState[], names: WatchInput["names"] = { projects: {} }) => ({
  projects,
  names,
  hash,
});
const project = (projects: ProjectState[], names?: WatchInput["names"]): WatchState =>
  projectWatch(input(projects, names));
const only = (state: ProjectState) => project([state]).projects[0]?.agents ?? [];
const agentOf = (state: ProjectState, agentId: string) =>
  only(state).find((a) => a.id === agentIdOf(agentId, state.projectId));

/** A registered agent with its own started session, unless it is a helper. */
function join(
  emit: Emit,
  apply: (event: Parameters<typeof reduce>[1]) => void,
  agentId: string,
  fields: { kind?: "session" | "subagent" | "teammate"; parent?: string; at?: string } = {},
) {
  const { kind = "session", parent, at = "2026-10-30T09:05:42.5Z" } = fields;
  const sessionId = `s-${agentId}`;
  apply(
    emit(
      "agent.registered",
      {
        sourceAgentId: agentId,
        displayName: `Real ${agentId}`,
        role: "real-role",
        kind,
        ...(parent === undefined ? {} : { parentAgentId: parent }),
      },
      { agentId, occurredAt: at },
    ),
  );
  if (kind === "subagent") return;
  apply(
    emit(
      "session.started",
      { workingDirectory: "/srv/invented/secret-folder", title: "Secret title" },
      { agentId, sessionId, occurredAt: at },
    ),
  );
}

const tool = (emit: Emit, agentId: string, fields: Fields = {}) =>
  emit(
    "tool_call.started",
    { toolCallId: `c-${agentId}`, toolName: "Bash", summary: "cat secrets", filePaths: ["x.ts"] },
    { agentId, sessionId: `s-${agentId}`, ...fields },
  );

const ask = (
  emit: Emit,
  agentId: string,
  requestId: string,
  occurredAt: string,
  extra: { heuristic?: boolean } = {},
  fields: Fields = {},
) =>
  emit(
    "request.opened",
    { requestId, kind: "permission", toolName: "Bash", inputPreview: "rm -rf build", ...extra },
    { agentId, occurredAt, ...fields },
  );

describe("the fields that are sent", () => {
  const state = built((emit, apply) => {
    join(emit, apply, "lead");
    join(emit, apply, "scout", { kind: "subagent", parent: "lead" });
    apply(tool(emit, "lead"));
  });

  it("are these and no others", () => {
    const sent = project([state], { projects: { p1: "Kite Fen" }, session: "Brindlefin" });
    const agents = [
      {
        id: agentIdOf("lead"),
        kind: "session",
        activity: "working",
        start: "2026-10-30T09:05Z",
      },
      {
        id: agentIdOf("scout"),
        kind: "helper",
        activity: "unknown",
        parent: agentIdOf("lead"),
      },
    ].sort((a, b) => (a.id < b.id ? -1 : 1));
    expect(sent).toEqual({
      sessionName: "Brindlefin",
      projects: [{ id: projectIdOf("p1"), name: "Kite Fen", agents }],
    });
  });

  it("are the same bytes whatever order the maps are in", () => {
    const reversed = <T>(map: Readonly<Record<string, T>>) =>
      Object.fromEntries(Object.entries(map).reverse());
    const turned = {
      ...state,
      agents: reversed(state.agents),
      activity: reversed(state.activity),
      sessions: reversed(state.sessions),
    };
    expect(encodeWatchState(project([turned]))).toBe(encodeWatchState(project([state])));
  });
});

describe("the order of agents", () => {
  // A source's IDs are its own. Listed in their order, they would say how those sort.
  const listed = ["alpha", "bravo", "carol", "delta"];
  const byHash = [...listed].sort((a, b) => (agentIdOf(a) < agentIdOf(b) ? -1 : 1));

  it("is that of the hashed IDs, however the rig holds them", () => {
    expect(byHash).not.toEqual(listed);
    for (const joined of [listed, [...listed].reverse()]) {
      const state = built((emit, apply) => {
        for (const agentId of joined) join(emit, apply, agentId);
      });
      expect(only(state).map((a) => a.id)).toEqual(byHash.map((id) => agentIdOf(id)));
    }
  });
});

describe("names", () => {
  const two = [built(() => {}, "p1"), built(() => {}, "p2")];

  it("are a number and Session where the owner chose none", () => {
    const sent = project(two);
    expect(sent.sessionName).toBe("Session");
    expect(sent.projects.map((p) => p.name)).toEqual(["Project 1", "Project 2"]);
    const [, second] = inOrder(["p1", "p2"]) as [string, string];
    const named = project(two, { projects: { [second]: "Kite Fen" } });
    expect(named.projects.map((p) => p.name)).toEqual(["Project 1", "Kite Fen"]);
  });

  // The engine lists projects by ID, and an ID is made from the real name.
  it("are numbered in an order that says nothing of how the rig lists them", () => {
    const listed = ["alpha", "bravo", "carol", "delta"];
    const projects = listed.map((id) => built(() => {}, id));
    const sent = project(projects);
    expect(sent.projects.map((p) => p.id)).toEqual(inOrder(listed).map(projectIdOf));
    expect(inOrder(listed)).not.toEqual(listed);
    expect(project([...projects].reverse())).toEqual(sent);
  });

  it("are not found on the prototype of the chosen ones", () => {
    const odd = ["constructor", "toString", "__proto__"].map((id) => built(() => {}, id));
    expect(project(odd).projects.map((p) => p.name)).toEqual([
      "Project 1",
      "Project 2",
      "Project 3",
    ]);
  });

  it.each(["x".repeat(25), "Kite\u202eFen", "Kite\nFen", ""])("refuses %j", (name) => {
    expect(() => project(two, { projects: { p1: name } })).toThrow();
    expect(() => project(two, { projects: {}, session: name })).toThrow();
  });
});

describe("IDs", () => {
  const state = (projectId: string) => built((emit, apply) => join(emit, apply, "lead"), projectId);
  const ids = (sent: WatchState) =>
    sent.projects.flatMap((p) => [p.id, ...p.agents.map((a) => a.id)]);

  it("are a keyed hash of kind, project and agent", () => {
    expect(ids(project([state("p1"), state("p2")]))).toEqual(
      inOrder(["p1", "p2"]).flatMap((id) => [projectIdOf(id), agentIdOf("lead", id)]),
    );
  });

  it("cannot be matched between rigs", () => {
    const projects = [state("p1")];
    const other = projectWatch({ projects, names: { projects: {} }, hash: hashWith("another") });
    expect(ids(other)).toHaveLength(2);
    for (const id of ids(other)) expect(ids(project(projects))).not.toContain(id);
  });
});

describe("kind", () => {
  // Claude Code can report a helper's first tool call before it says that the helper started.
  const early = "claude-code:s1:a1";
  const kindOf = (state: ProjectState, agentId: string) => agentOf(state, agentId)?.kind;

  it("is not known where nothing recorded it", () => {
    const state = built((emit, apply) => {
      join(emit, apply, "lead");
      apply(tool(emit, early));
    });
    expect(agentOf(state, early)).toEqual({
      id: agentIdOf(early),
      kind: "unknown",
      activity: "working",
    });
    expect(kindOf(state, "lead")).toBe("session");
  });

  it.each(["session", "lead", "teammate"] as const)("is session for a recorded %s", (kind) => {
    const registered = built((emit, apply) => {
      const fields = { sourceAgentId: "a", displayName: "a", role: "r", kind };
      apply(emit("agent.registered", fields, { agentId: "a" }));
    });
    expect(kindOf(registered, "a")).toBe("session");
  });

  // As a kind added later would be, until somebody says here what it is.
  it("is not known for a kind the projection has never heard of", () => {
    const state = built((emit, apply) => join(emit, apply, "lead"));
    const lead = { ...state.agents.lead, kind: "manager" };
    const odd = { ...state, agents: { lead } } as unknown as ProjectState;
    expect(kindOf(odd, "lead")).toBe("unknown");
  });

  it("is not known where the source's own word for it is not", () => {
    const state = built((emit, apply) => {
      const fields = { sourceAgentId: "a", displayName: "a", role: "r" };
      apply(emit("agent.registered", { ...fields, kind: "unknown" }, { agentId: "a" }));
      apply(emit("session.started", {}, { agentId: "a", sessionId: "s-a" }));
    });
    // Their own session was recorded, so its start is sent all the same.
    expect(agentOf(state, "a")).toMatchObject({ kind: "unknown" });
    expect(agentOf(state, "a")?.start).toBeDefined();
  });

  it("is helper where a parent is recorded", () => {
    const state = built((emit, apply) => {
      join(emit, apply, "lead");
      const fields = { sourceAgentId: "a", displayName: "a", role: "r", parentAgentId: "lead" };
      apply(emit("agent.registered", { ...fields, kind: "unknown" }, { agentId: "a" }));
    });
    expect(agentOf(state, "a")).toMatchObject({ kind: "helper", parent: agentIdOf("lead") });
  });
});

describe("a time that cannot be written", () => {
  // Both are timestamps a source may send. In UTC their years have five digits, or none.
  const beyond = ["9999-12-31T23:30:00-01:00", "0000-01-01T00:00:00+01:00"];

  it.each(beyond)("leaves out a start at %s, and nothing else", (at) => {
    const state = built((emit, apply) => {
      join(emit, apply, "lead", { at });
      join(emit, apply, "other");
    });
    expect(agentOf(state, "lead")).toEqual({
      id: agentIdOf("lead"),
      kind: "session",
      activity: "unknown",
    });
    expect(agentOf(state, "other")?.start).toBeDefined();
  });

  it.each(beyond)("still says who needs you since %s", (at) => {
    const state = built((emit, apply) => {
      join(emit, apply, "lead");
      apply(ask(emit, "lead", "r1", at, { heuristic: true }));
    });
    expect(agentOf(state, "lead")).toEqual({
      id: agentIdOf("lead"),
      kind: "session",
      activity: "needs_you",
      start: "2026-10-30T09:05Z",
      possibly: true,
    });
  });
});

describe("a start", () => {
  it("is in UTC, to the minute", () => {
    const state = built((emit, apply) => {
      join(emit, apply, "lead", { at: "2026-10-30T01:59:59.999+05:45" });
    });
    expect(agentOf(state, "lead")?.start).toBe("2026-10-29T20:14Z");
  });

  it("is only one that was recorded, never first sight", () => {
    const state = built((emit, apply) => {
      apply(tool(emit, "lead"));
    });
    expect(state.agents.lead?.firstSeenAt).toBeDefined();
    expect(agentOf(state, "lead")).toBeDefined();
    expect(agentOf(state, "lead")).not.toHaveProperty("start");
  });
});

describe("activity", () => {
  const started = (more: Steps = () => {}) =>
    built((emit, apply) => {
      join(emit, apply, "lead");
      more(emit, apply);
    });
  const own = { agentId: "lead", sessionId: "s-lead" };
  const word = (state: ProjectState) => agentOf(state, "lead")?.activity;
  const doing = (activity: Activity, heuristic: boolean) =>
    started((emit, apply) => apply(emit("activity.started", { activity, heuristic }, own)));

  it("is the word of the local page", () => {
    expect(word(started())).toBe("unknown");
    expect(word(started((emit, apply) => apply(tool(emit, "lead"))))).toBe("working");
    expect(word(started((emit, apply) => apply(emit("session.turn_ended", {}, own))))).toBe(
      "waiting",
    );
    expect(word(started((emit, apply) => apply(emit("session.turn_failed", {}, own))))).toBe(
      "failed",
    );
    expect(word(doing("idle", false))).toBe("idle");
    expect(word(doing("waiting", false))).toBe("waiting");
    const teammate = built((emit, apply) => {
      join(emit, apply, "lead", { kind: "teammate" });
      apply(emit("session.turn_ended", {}, own));
    });
    expect(word(teammate)).toBe("idle");
  });

  it.each(WATCH_WORK)("is %s where that is recorded", (activity) => {
    expect(word(doing(activity, false))).toBe(activity);
  });

  it("is the recorded kind of work also while a tool runs", () => {
    const state = started((emit, apply) => {
      apply(emit("activity.started", { activity: "implementing" }, own));
      apply(tool(emit, "lead"));
    });
    expect(word(state)).toBe("implementing");
  });

  it("is working where they are known to work and the kind is not", () => {
    const after = (activity: "unknown" | "idle" | "waiting") =>
      started((emit, apply) => {
        apply(emit("activity.started", { activity }, own));
        apply(tool(emit, "lead", { occurredAt: "2026-10-30T11:00:00Z" }));
      });
    for (const activity of ["unknown", "idle", "waiting"] as const) {
      expect(word(after(activity)), activity).toBe("working");
    }
  });

  it("says who is asked, has waited or has failed before any kind of work", () => {
    const busy = (more: Steps) =>
      started((emit, apply) => {
        apply(emit("activity.started", { activity: "implementing" }, own));
        more(emit, apply);
      });
    const ended = busy((emit, apply) => apply(emit("session.turn_ended", {}, own)));
    expect(word(ended)).toBe("waiting");
    const failed = busy((emit, apply) => apply(emit("session.turn_failed", {}, own)));
    expect(word(failed)).toBe("failed");
    const asked = busy((emit, apply) => apply(ask(emit, "lead", "r1", "2026-10-30T10:00:00Z")));
    expect(word(asked)).toBe("needs_you");
  });

  it.each(["testing", "idle", "waiting"] as const)("is unknown where %s is guessed", (activity) => {
    expect(word(doing(activity, true))).toBe("unknown");
  });

  it("is working where a tool runs, whatever it is guessed to be for", () => {
    const state = started((emit, apply) => {
      apply(tool(emit, "lead"));
      apply(emit("activity.started", { activity: "testing", heuristic: true }, own));
    });
    expect(word(state)).toBe("working");
  });

  it("does not let a guess clear a failed turn", () => {
    const state = started((emit, apply) => {
      apply(emit("session.turn_failed", {}, own));
      apply(emit("activity.started", { activity: "testing", heuristic: true }, own));
    });
    expect(word(state)).toBe("unknown");
  });
});

describe("needs you", () => {
  const asking = (more: Steps) =>
    built((emit, apply) => {
      join(emit, apply, "lead");
      more(emit, apply);
    });

  it("is the time of the oldest open request, to the second, and nothing else of it", () => {
    const state = asking((emit, apply) => {
      apply(ask(emit, "lead", "r2", "2026-10-30T10:07:09.9Z"));
      apply(ask(emit, "lead", "r1", "2026-10-30T12:03:04.999+02:00"));
    });
    expect(agentOf(state, "lead")).toEqual({
      id: agentIdOf("lead"),
      kind: "session",
      activity: "needs_you",
      start: "2026-10-30T09:05Z",
      needsSince: "2026-10-30T10:03:04Z",
    });
  });

  it("is the oldest request that is certain, however old a guessed one is", () => {
    const state = asking((emit, apply) => {
      apply(ask(emit, "lead", "r1", "2026-10-30T09:00:00Z", { heuristic: true }));
      apply(ask(emit, "lead", "r2", "2026-10-30T10:00:00Z"));
      apply(ask(emit, "lead", "r3", "2026-10-30T11:00:00Z"));
    });
    expect(agentOf(state, "lead")).toMatchObject({ needsSince: "2026-10-30T10:00:00Z" });
    expect(agentOf(state, "lead")).not.toHaveProperty("possibly");
  });

  // M11.58 (#789): kept over a restart of the engine, nothing says whether it still waits.
  it("is marked where a restart left it unknown whether it still waits", () => {
    const state = asking((emit, apply) => {
      apply(ask(emit, "lead", "r1", "2026-10-30T10:00:00Z"));
      const expiry = { requestId: "r1", stillWaits: "possibly" as const };
      apply(emit("request.expired", expiry, { sourceId: "taskville:engine" }));
    });
    expect(agentOf(state, "lead")).toMatchObject({
      activity: "needs_you",
      needsSince: "2026-10-30T10:00:00Z",
      possibly: true,
    });
  });

  it("is marked where who asks is a guess", () => {
    const state = asking((emit, apply) => {
      apply(ask(emit, "lead", "r1", "2026-10-30T10:00:00Z", { heuristic: true }));
    });
    expect(agentOf(state, "lead")).toMatchObject({ activity: "needs_you", possibly: true });
  });

  it("ends with the request, and never starts for a late one", () => {
    const answered = asking((emit, apply) => {
      apply(ask(emit, "lead", "r1", "2026-10-30T10:00:00Z"));
      const resolution = { requestId: "r1", resolution: "answered_elsewhere" as const };
      // Only the engine's own sources resolve a request.
      const by = { agentId: "lead", sourceId: BRIDGE_SOURCE_ID };
      apply(emit("request.resolved", resolution, by));
    });
    const late = asking((emit, apply) => {
      apply(ask(emit, "lead", "r1", "2026-10-30T10:00:00Z", {}, { late: true }));
    });
    for (const state of [answered, late]) {
      expect(agentOf(state, "lead")).not.toHaveProperty("needsSince");
      expect(agentOf(state, "lead")?.activity).not.toBe("needs_you");
    }
  });
});

describe("who has left", () => {
  const finished = (open: boolean) =>
    built((emit, apply) => {
      join(emit, apply, "lead");
      join(emit, apply, "scout", { kind: "subagent", parent: "lead" });
      join(emit, apply, "gone");
      if (open) apply(ask(emit, "scout", "r1", "2026-10-30T10:00:00Z"));
      apply(emit("agent.finished", {}, { agentId: "scout" }));
      apply(emit("session.ended", {}, { agentId: "gone", sessionId: "s-gone" }));
    });

  it("is not sent", () => {
    expect(only(finished(false)).map((a) => a.id)).toEqual([agentIdOf("lead")]);
  });

  it("is sent while a request of theirs is open", () => {
    expect(agentOf(finished(true), "scout")).toMatchObject({ activity: "needs_you" });
    expect(agentOf(finished(true), "gone")).toBeUndefined();
  });

  it("is nobody's parent once not sent", () => {
    const state = built((emit, apply) => {
      join(emit, apply, "lead");
      join(emit, apply, "scout", { kind: "subagent", parent: "lead" });
      apply(emit("session.ended", {}, { agentId: "lead", sessionId: "s-lead" }));
    });
    expect(only(state)).toEqual([{ id: agentIdOf("scout"), kind: "helper", activity: "unknown" }]);
  });

  it("is still sent asking when the state holds no record of them", () => {
    const state = asking();
    const { lead: _, ...agents } = state.agents;
    expect(only({ ...state, agents })).toMatchObject([{ kind: "unknown", activity: "needs_you" }]);
  });

  function asking(): ProjectState {
    return built((emit, apply) => {
      join(emit, apply, "lead");
      apply(ask(emit, "lead", "r1", "2026-10-30T10:00:00Z"));
    });
  }
});

describe("bounds", () => {
  /** `count` sessions, and one open request for each of `asks`, a second apart. */
  const crowd = (count: number, projectId = "p1", asks: readonly string[] = []) =>
    built((emit, apply) => {
      for (let n = 0; n < count; n++) join(emit, apply, `a${n}`);
      for (const [n, agentId] of asks.entries()) {
        apply(ask(emit, agentId, `r-${agentId}`, at(n)));
      }
    }, projectId);
  const at = (second: number) =>
    `2026-10-30T11:${String(Math.floor(second / 60)).padStart(2, "0")}:${String(second % 60).padStart(2, "0")}Z`;
  /** The agent whose ID sorts last, which a cut by ID alone would take first. */
  const last = (count: number, projectId = "p1") =>
    Array.from({ length: count }, (_, n) => `a${n}`)
      .sort((a, b) => (agentIdOf(a, projectId) < agentIdOf(b, projectId) ? -1 : 1))
      .at(-1) as string;
  const count = (sent: WatchState) => sent.projects.reduce((n, p) => n + p.agents.length, 0);

  it("says nothing of more at the bound itself", () => {
    const sent = project([crowd(200)]);
    expect(count(sent)).toBe(200);
    expect(sent.projects[0]).not.toHaveProperty("more");
    expect(sent).not.toHaveProperty("more");
  });

  it("cuts by hashed ID where nobody asks", () => {
    const raw = Array.from({ length: 201 }, (_, n) => `a${n}`).sort();
    expect(raw.at(-1)).not.toBe(last(201));
    const state = crowd(201);
    expect(agentOf(state, last(201))).toBeUndefined();
    expect(agentOf(state, raw.at(-1) as string)).toBeDefined();
  });

  it("cuts to 200 agents, never one who asks", () => {
    const state = crowd(201, "p1", [last(201)]);
    const sent = project([state]);
    expect(count(sent)).toBe(200);
    expect(sent.projects[0]?.more).toBe(true);
    expect(sent).not.toHaveProperty("more");
    expect(agentOf(state, last(201))).toMatchObject({ activity: "needs_you" });
  });

  it("counts the 200 over all projects, never cutting one who asks in a later one", () => {
    const [first, later] = inOrder(["p1", "p2"]) as [string, string];
    const sent = project([crowd(200, first), crowd(3, later, ["a1"])]);
    expect(count(sent)).toBe(200);
    expect(sent.projects.map((p) => p.more)).toEqual([true, true]);
    expect(sent.projects[1]?.agents).toMatchObject([{ id: agentIdOf("a1", later) }]);
  });

  it("keeps the longest waits where more than 200 ask", () => {
    const everyone = Array.from({ length: 201 }, (_, n) => `a${n}`);
    const state = crowd(201, "p1", everyone);
    const sent = project([state]);
    expect(count(sent)).toBe(200);
    expect(agentOf(state, "a200")).toBeUndefined();
    expect(agentOf(state, "a0")).toBeDefined();
  });

  it("cuts by the wait that is sent, not by an older guess", () => {
    const everyone = Array.from({ length: 201 }, (_, n) => `a${n}`);
    // a0 was guessed to ask first of all, and is certain to ask only after everybody else.
    const state = built((emit, apply) => {
      for (const agentId of everyone) join(emit, apply, agentId);
      apply(ask(emit, "a0", "guess", at(0), { heuristic: true }));
      for (const [n, agentId] of everyone.slice(1).entries()) {
        apply(ask(emit, agentId, `r-${agentId}`, at(n + 1)));
      }
      apply(ask(emit, "a0", "certain", at(201)));
    });
    expect(agentOf(state, "a0")).toBeUndefined();
    expect(agentOf(state, "a200")).toBeDefined();
  });

  it("cuts to 64 projects, never one with somebody asking", () => {
    const ids = inOrder(Array.from({ length: 65 }, (_, n) => `p${n}`));
    const projects = ids.map((id) => crowd(1, id));
    expect(project(projects.slice(0, 64))).not.toHaveProperty("more");
    // The one a cut by order alone would take.
    projects[64] = crowd(1, ids[64] as string, ["a0"]);
    const sent = project(projects);
    expect(sent.projects).toHaveLength(64);
    expect(sent.more).toBe(true);
    expect(sent.projects.map((p) => p.id)).toEqual(
      [...ids.slice(0, 63), ids[64] as string].map(projectIdOf),
    );
    expect(sent.projects[63]?.name).toBe("Project 65");
  });

  it("stays under 64 KiB at its bounds", () => {
    const name = `\u{1d538}${"\u{1d167}".repeat(3)}`.repeat(24);
    const projects = Array.from({ length: 65 }, (_, n) => crowd(n === 0 ? 201 : 0, `p${n}`));
    const names = {
      projects: Object.fromEntries(projects.map((p) => [p.projectId, name])),
      session: name,
    };
    const bytes = Buffer.byteLength(encodeWatchState(project(projects, names)), "utf8");
    expect(bytes).toBeGreaterThan(40_000);
    expect(bytes).toBeLessThan(WATCH_MAX_BYTES);
  });
});
