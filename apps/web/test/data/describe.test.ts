import { describe, expect, it } from "vitest";
import { EVERYDAY_SCORE_MS, loadMoment } from "../../../../fixtures/moments/index.ts";
import { redactText } from "../../../../packages/adapters/src/redact/index.ts";
import { CALM, generateDemo } from "../../../../packages/demo/src/index.ts";
import { initialState, reduce } from "../../../../packages/domain/src/reducer/index.ts";
import { attention } from "../../../../packages/domain/src/selectors/index.ts";
import type { StoredEnvelope } from "../../../../packages/protocol/src/index.ts";
import { buildLabelEntries } from "../../src/city/agents/labelEntries.ts";
import { DEFAULT_ACTIVITY_AREAS } from "../../src/city/movement/areas.ts";
import { labelRows, type Presentation } from "../../src/city/movement/labels.ts";
import { buildModels } from "../../src/city/movement/models.ts";
import { createCityStore, selectScopedAgents } from "../../src/data/city.ts";
import type { ScopedAgent } from "../../src/data/cityTypes.ts";
import {
  type Description,
  type DescriptionOptions,
  describeAgent,
  describeChange,
  paceDescription,
} from "../../src/data/describe.ts";
import { identify, projectNumber } from "../../src/data/identity.ts";
import { recentChanges } from "../../src/data/recent.ts";
import { agentListRows } from "../../src/overlays/agent-list/rows.ts";
import { at, type Emit, eventLog } from "./fake-city-engine.ts";

// M11.13: what each surface says about an agent (design "Recorded words").

const CODEX = "codex:f1100000-0000-4000-8000-000000000004";
const main = (n: number) => `claude-code:f1100000-0000-4000-8000-00000000000${n}`;
const HELPER = `${main(1)}:ridge-scout`;

const walking = (): Presentation => ({
  state: "walking",
  onTheWay: true,
  toward: "test_lab",
  guessed: true,
});
const standing = (): Presentation => ({ state: "working", onTheWay: false });

const CC = "claude-code";
/** A claude-code event of agent `a` in session `s`, `seconds` after the fixed start. */
const of = (seconds: number, agentId = "a", sessionId = "s") => ({
  agentId,
  sessionId,
  sourceId: CC,
  at: seconds,
});

function scoped(
  projects: Record<string, readonly StoredEnvelope[]>,
  names: Record<string, string> = {},
): readonly ScopedAgent[] {
  const store = createCityStore();
  for (const [id, events] of Object.entries(projects)) {
    store.getState().addProject(id, names[id] ?? id, false);
    store.getState().loadProject(id, {
      state: events.reduce(reduce, initialState(id)),
      observedAt: null,
      recent: { status: "complete", events },
    });
  }
  return selectScopedAgents(store.getState());
}

/** Agent `a` of project `p`, with session `s`, after the given events. */
function one(build: (emit: Emit) => StoredEnvelope[], name = "Ada"): ScopedAgent {
  const emit = eventLog("p");
  const events = [
    emit(
      "agent.registered",
      { sourceAgentId: "src-a", displayName: name, role: "main", kind: "session" },
      of(0),
    ),
    emit("session.started", { workingDirectory: "/synthetic/p" }, of(0)),
    ...build(emit),
  ];
  const [agent] = scoped({ p: events });
  if (agent === undefined) throw new Error("no agent");
  return agent;
}

const options = (seconds: number, over: Partial<DescriptionOptions> = {}): DescriptionOptions => ({
  now: Date.parse(at(seconds)),
  timeZone: "UTC",
  privacy: false,
  surface: "browser",
  ...over,
});

const start = (
  emit: Emit,
  seconds: number,
  toolCallId: string,
  toolName: string,
  more: Record<string, unknown> = {},
) => emit("tool_call.started", { toolCallId, toolName, ...more }, of(seconds));
const finish = (emit: Emit, seconds: number, toolCallId: string, phase: string) =>
  emit("tool_call.finished", { toolCallId, phase }, of(seconds));

/** The fields of what the engine writes at its start. */
const restarted = (seconds: number) => ({ sourceId: "taskville:engine", at: seconds });

const line = (agent: ScopedAgent, seconds = 30, over: Partial<DescriptionOptions> = {}) =>
  describeAgent(agent, options(seconds, over)).line;

/** Every agent of the Everyday score, as the paired city holds it. */
function everyday() {
  const moment = loadMoment("everyday");
  const states = moment.stateAt(EVERYDAY_SCORE_MS);
  const store = createCityStore({ now: () => Date.parse(moment.startsAt) + EVERYDAY_SCORE_MS });
  for (const { id, name } of moment.projects) {
    const state = states[id];
    if (state === undefined) throw new Error(`no ${id}`);
    store.getState().addProject(id, name, false);
    store
      .getState()
      .loadProject(id, { state, observedAt: null, recent: { status: "complete", events: [] } });
  }
  const agents = selectScopedAgents(store.getState());
  const identities = identify(agents, "UTC");
  const now = Date.parse(moment.startsAt) + EVERYDAY_SCORE_MS;
  const say = (privacy: boolean) =>
    new Map(
      agents.map((a) => [
        a.agentId,
        describeAgent(a, {
          now,
          timeZone: "UTC",
          privacy,
          surface: "browser",
          identities,
          projectName: moment.projects.find((p) => p.id === a.projectId)?.name ?? "",
        }),
      ]),
    );
  return { moment, states, agents, identities, now, say };
}

/** Everything a screen or a screen reader could be given from a description. */
const spoken = (d: Description) => JSON.stringify(d);

describe("an inferred test", () => {
  const rowsOf = (privacy?: { say: Map<string, Description>; on: boolean }) => {
    const state = loadMoment("everyday").stateAt(EVERYDAY_SCORE_MS)["lantern-shoal"];
    if (state === undefined) throw new Error("no lantern-shoal");
    const models = buildModels(
      {
        agents: Object.values(state.agents),
        activity: state.activity,
        sessions: state.sessions,
        toolCalls: state.toolCalls,
        attention: [],
      },
      DEFAULT_ACTIVITY_AREAS,
      () => ({ x: 0, y: 0, z: 0, heading: 0 }),
    );
    const entries = buildLabelEntries(models.views);
    const words =
      privacy === undefined
        ? undefined
        : { privacy: privacy.on, of: (id: string) => privacy.say.get(id) };
    const none = new Set<string>();
    const rows = labelRows(entries, standing, none, none, none, words);
    const label = rows.find((r) => r.id === CODEX)?.status ?? "";
    const list = agentListRows(rows).find((r) => r.id === CODEX)?.description ?? "";
    const moving =
      labelRows(entries, walking, none, none, none, words).find((r) => r.id === CODEX)?.status ??
      "";
    return [label, list, moving];
  };
  const qualified = (s: string) => s.includes("Possibly running tests");

  it("stays qualified on the label, in the list and while walking", () => {
    expect(rowsOf().map(qualified)).toEqual([true, true, true]);
  });

  it.each([false, true])("stays qualified with described words, privacy %s", (on) => {
    const city = everyday();
    const say = city.say(on);
    const codex = say.get(CODEX) as Description;
    expect(codex.line).toBe("Possibly running tests");
    expect(codex.guessed).toBe(true);
    const [label, list, moving] = rowsOf({ say, on });
    expect([label, list, moving].map((s) => qualified(s as string))).toEqual([true, true, true]);
    expect(moving).toBe("Possibly toward Test Lab · Possibly running tests");
    if (on) {
      for (const text of [label, list, moving, spoken(codex)]) {
        expect(text).not.toMatch(/Brindlefin|pnpm|tidepool|Lantern/);
      }
      expect(list).toContain("Session");
    } else {
      expect(list).toContain("Brindlefin 11:51");
      expect(codex.command).toBe("“pnpm test -- tidepool”");
    }
  });
});

describe("the Everyday score", () => {
  const { say } = everyday();
  const words = say(false);
  const get = (id: string) => words.get(id) as Description;

  it("names each person and what each is doing", () => {
    expect([main(1), main(5), main(2), main(3), HELPER, CODEX].map((id) => get(id).name)).toEqual([
      "Brindlefin 11:52",
      "Brindlefin 11:54",
      "Brindlefin 11:53",
      "Brindlefin 11:55",
      "index-scout",
      "Brindlefin 11:51",
    ]);
    expect([main(2), main(3), HELPER, CODEX].map((id) => get(id).line)).toEqual([
      "Editing canopy-layer.ts",
      "Writing windward-palette.ts",
      "Reading ridge-notes.md",
      "Possibly running tests",
    ]);
    expect(get(HELPER).parent).toBe("Helper of Brindlefin 11:52");
    expect(get(main(2)).project).toBe("Kite Fen");
  });

  it("gives the two requests their known and unknown input", () => {
    expect(get(main(1))).toMatchObject({
      state: "needs_you",
      line: "Permission needed · Run “pnpm test -- canopy”",
      waitedMs: 6000,
    });
    expect(get(main(5))).toMatchObject({
      state: "needs_you",
      line: "Permission needed · Input unknown",
      waitedMs: 4000,
    });
  });

  it("hides every name, path, command and quote under privacy, keeping stable numbers", () => {
    const city = everyday();
    const hidden = city.say(true);
    const all = [...hidden.values()].map(spoken).join("\n");
    expect(all).not.toMatch(
      /Brindlefin|index-scout|canopy|windward|ridge|pnpm|tidepool|synthetic|Kite|Lantern|“/i,
    );
    expect(hidden.get(main(1))).toMatchObject({ line: "Permission needed", private: true });
    expect(hidden.get(main(2))?.line).toBe("Editing a file");
    expect(hidden.get(main(1))?.name).toMatch(/^Session \d+$/);
    expect(hidden.get(HELPER)?.name).toMatch(/^Helper \d+$/);
    expect(hidden.get(HELPER)?.parent).toBe(`Helper of ${hidden.get(main(1))?.name}`);
    // Numbered in start order: the 11:51 session is in Lantern Shoal.
    expect([main(5), main(2)].map((id) => hidden.get(id)?.project)).toEqual([
      "Project 1",
      "Project 2",
    ]);
    expect(new Set([...hidden.values()].map((d) => d.name)).size).toBe(6);
  });
});

describe("returned is not succeeded", () => {
  const after = (toolName: string, phase: string, more: Record<string, unknown> = {}) =>
    one((e) => [start(e, 1, "t", toolName, more), finish(e, 2, "t", phase)]);
  const edit = { filePaths: ["/synthetic/p/a.ts"] };
  const bash = { summary: "pnpm test" };

  it.each([
    ["Edit", "succeeded", edit, "Edited a.ts"],
    ["Write", "succeeded", edit, "Wrote a.ts"],
    ["Read", "succeeded", edit, "Read a.ts"],
    ["Grep", "succeeded", { summary: "needle" }, "Searched “needle”"],
    ["Edit", "failed", edit, "Edit failed · a.ts"],
    ["Edit", "returned", edit, "Tool returned"],
    ["Bash", "succeeded", bash, "Command finished"],
    ["Bash", "returned", bash, "Command returned"],
    ["Bash", "failed", bash, "Command failed"],
    ["WebFetch", "returned", {}, "Tool returned"],
  ])("%s %s reads %o as %s", (tool, phase, more, expected) => {
    expect(line(after(tool, phase, more))).toBe(expected);
  });

  it("never claims that a returned call did its work", () => {
    for (const tool of ["Edit", "Write", "Bash", "WebFetch"]) {
      const agent = after(tool, "returned", edit);
      const text = spoken(describeAgent(agent, options(30)));
      expect(text).not.toMatch(/succe|passed|finished|Edited|Wrote/i);
    }
  });

  it("says a call with no recorded outcome as nothing", () => {
    const agent = one((e) => [
      start(e, 1, "t", "Edit", edit),
      e(
        "session.turn_failed",
        { reason: { text: "interrupted", masked: false, truncated: false } },
        of(2),
      ),
      e("session.prompt_submitted", {}, of(3)),
    ]);
    expect(agent.tools[0]?.phase).toBe("unfinished");
    expect(line(agent)).toBe("New prompt");
  });
});

describe("running work", () => {
  const running = (toolName: string, more: Record<string, unknown> = {}) =>
    one((e) => [start(e, 1, "t", toolName, more)]);

  it("names files by their shortest unambiguous suffix and counts the rest", () => {
    const paths = ["/synthetic/p/src/a/index.ts", "/synthetic/p/src/b/index.ts", "/synthetic/p/c"];
    expect(line(running("Edit", { filePaths: paths }))).toBe("Editing a/index.ts and 2 more files");
    expect(line(running("Read", { filePaths: [paths[0]] }), 30, { knownPaths: paths })).toBe(
      "Reading a/index.ts",
    );
    expect(line(running("apply_patch", { filePaths: paths.slice(1) }))).toBe(
      "Editing index.ts and 1 more file",
    );
    expect(line(running("Grep", { summary: "needle" }))).toBe("Searching “needle”");
    expect(line(running("Read"))).toBe("Reading a file");
  });

  it("quotes a command, never reading it as a fact about the work", () => {
    expect(line(running("Bash", { summary: "Build the web client" }))).toBe(
      "Running “Build the web client”",
    );
    expect(line(running("Bash"))).toBe("Running a command");
    expect(line(running("WebFetch"))).toBe("Using WebFetch");
  });

  it("takes the latest started call that runs", () => {
    const agent = one((e) => [
      start(e, 1, "t1", "Read", { filePaths: ["/synthetic/p/a.ts"] }),
      start(e, 2, "t2", "Write", { filePaths: ["/synthetic/p/b.ts"] }),
      start(e, 3, "t3", "Edit", { filePaths: ["/synthetic/p/c.ts"] }),
      finish(e, 4, "t3", "succeeded"),
    ]);
    expect(line(agent)).toBe("Writing b.ts");
  });

  it("uses the category alone under privacy", () => {
    const hidden = (toolName: string, more: Record<string, unknown> = {}) =>
      line(running(toolName, more), 30, { privacy: true });
    expect(hidden("Edit", { filePaths: ["/x/a.ts", "/x/b.ts"] })).toBe("Editing 2 files");
    expect(hidden("Grep", { summary: "needle" })).toBe("Searching");
    expect(hidden("Bash", { summary: "cat secret.txt" })).toBe("Running a command");
    expect(hidden("mcp__payroll__lookup")).toBe("Using a tool");
  });
});

describe("unknown and inferred work", () => {
  const acting = (activity: string, heuristic: boolean) =>
    one((e) => [e("activity.started", { activity, heuristic }, of(1))]);

  it("says Unknown without evidence", () => {
    expect(
      describeAgent(
        one(() => []),
        options(30),
      ),
    ).toMatchObject({
      state: "unknown",
      line: "Unknown",
      guessed: false,
    });
  });

  it.each([
    ["testing", "Possibly running tests", "Testing"],
    ["implementing", "Possibly implementing", "Implementing"],
    ["reviewing", "Possibly reviewing", "Reviewing"],
    ["handing_off", "Possibly handing off", "Handing off"],
  ])("qualifies an inferred %s and not a recorded one", (activity, guessed, recorded) => {
    expect(line(acting(activity, true))).toBe(guessed);
    expect(line(acting(activity, false))).toBe(recorded);
  });

  it("says Possibly where the source guessed whose request it is", () => {
    const agent = one((e) => [
      e("request.opened", { requestId: "r", kind: "permission", heuristic: true }, of(1)),
    ]);
    expect(line(agent)).toBe("Possibly needs you · Permission needed · Input unknown");
  });

  // M11.58 (#789): kept over a restart of the engine, nothing says whether it still waits.
  it("says Possibly where the engine was restarted over the request", () => {
    const agent = one((e) => [
      e("request.opened", { requestId: "r", kind: "permission" }, of(1)),
      e("request.expired", { requestId: "r", stillWaits: "possibly" }, restarted(2)),
    ]);
    expect(line(agent)).toBe("Possibly needs you · Permission needed · Input unknown");
  });

  it("adds a task title only from a recorded assignment", () => {
    const agent = one(() => []);
    expect(describeAgent(agent, options(30))).not.toHaveProperty("task");
    expect(describeAgent(agent, options(30, { task: "Sort the kites" })).task).toBe(
      "“Sort the kites”",
    );
    expect(describeAgent(agent, options(30, { task: "Sort", privacy: true }))).not.toHaveProperty(
      "task",
    );
  });
});

describe("quick calls", () => {
  const read = (seconds: number[], until: number) =>
    one((e) => {
      const events = [start(e, seconds[0] as number, "t1", "Read", { filePaths: ["/p/a.ts"] })];
      if (until >= 1) events.push(finish(e, seconds[1] as number, "t1", "succeeded"));
      if (until >= 2)
        events.push(start(e, seconds[2] as number, "t2", "Read", { filePaths: ["/p/b.ts"] }));
      if (until >= 3) events.push(finish(e, seconds[3] as number, "t2", "succeeded"));
      return events;
    });
  const times = [1, 1.005, 1.01, 1.015];
  const t0 = Date.parse(at(1));
  const said = (until: number) => describeAgent(read(times, until), options(2));

  it("paints at most once every 650 ms and shows only the outcome of 5 ms calls", () => {
    const first = paceDescription(undefined, said(0), t0);
    expect(first.description.line).toBe("Reading a.ts");
    const second = paceDescription(first, said(1), t0 + 5);
    const third = paceDescription(second, said(2), t0 + 10);
    const fourth = paceDescription(third, said(3), t0 + 15);
    for (const held of [second, third, fourth]) {
      expect(held.description.line).toBe("Reading a.ts");
      expect(held.dueAt).toBe(t0 + 650);
    }
    const due = paceDescription(fourth, said(3), t0 + 650);
    expect(due.description.line).toBe("Read b.ts");
    expect(due).not.toHaveProperty("dueAt");
    expect(due.at).toBe(t0 + 650);
  });

  it("keeps the past tense through a short gap, until a call, request or turn", () => {
    expect(said(1).line).toBe("Read a.ts");
    expect(said(1).state).toBe("last");
    expect(line(read(times, 1), 60)).toBe("Read a.ts");
    expect(said(2).line).toBe("Reading b.ts");
  });

  it("interrupts the wait for a decision, a failure, privacy and a closure", () => {
    const first = paceDescription(undefined, said(0), t0);
    const now = t0 + 5;
    const next = (over: Partial<Description>) =>
      paceDescription(first, { ...said(0), ...over }, now).description;
    expect(next({ state: "needs_you", line: "Permission needed" }).line).toBe("Permission needed");
    expect(next({ state: "failed", line: "Turn failed" }).line).toBe("Turn failed");
    expect(next({ state: "finished", line: "Finished" }).line).toBe("Finished");
    expect(next({ private: true, line: "Reading a file" }).line).toBe("Reading a file");
    const asking = paceDescription(undefined, { ...said(0), state: "needs_you" }, t0);
    expect(paceDescription(asking, said(1), now).description.line).toBe("Read a.ts");
    const hidden = paceDescription(undefined, { ...said(0), private: true }, t0);
    expect(paceDescription(hidden, said(1), now).description.line).toBe("Read a.ts");
  });

  it("does not hold Unknown over the work that follows it", () => {
    // A new turn and its first activity arrive as two events, a moment apart.
    const unknown: Description = { ...said(0), state: "unknown", line: "Unknown" };
    const first = paceDescription(undefined, unknown, t0);
    const next = paceDescription(first, said(0), t0 + 5);
    expect(next.description.line).toBe("Reading a.ts");
    expect(next).not.toHaveProperty("dueAt");
  });

  it("does not restart the wait when only details change", () => {
    const first = paceDescription(undefined, said(0), t0);
    const same = paceDescription(first, { ...said(0), moreRequests: 1 }, t0 + 600);
    expect(same.at).toBe(t0);
    expect(same.description.moreRequests).toBe(1);
  });
});

describe("a clipped tail with a missing start", () => {
  it.each([
    ["succeeded", "Tool finished"],
    ["returned", "Tool returned"],
    ["failed", "Tool failed"],
  ])("a %s call says %s", (phase, expected) => {
    const agent = one((e) => [finish(e, 2, "gone", phase)]);
    expect(line(agent)).toBe(expected);
    const emit = eventLog("p");
    const changes = recentChanges([finish(emit, 2, "gone", phase)]);
    expect(describeChange(changes[0] as never, options(3, { projectName: "Kite Fen" }))).toBe(
      `Kite Fen · Unknown · ${expected} · 1s ago`,
    );
  });
});

describe("a change that is a call's marker", () => {
  const change = () => {
    const emit = eventLog("p");
    return recentChanges([
      emit("activity.started", { activity: "researching" }, of(1)),
    ])[0] as never;
  };
  const call = { toolName: "Read", filePaths: ["/synthetic/p/notes/canopy-index.md"] };
  const said = (over: Partial<DescriptionOptions>) =>
    describeChange(change(), options(3, { call, ...over }));

  it("names what the call is doing", () => {
    expect(said({})).toBe("Unknown · Reading canopy-index.md · 2s ago");
  });

  it.each([{ privacy: true }, { surface: "watch" as const }])("keeps the file from %o", (over) => {
    expect(said(over)).toContain("Reading a file");
    expect(said(over)).not.toContain("canopy");
  });
});

describe("turns", () => {
  const edited = (more: (e: Emit) => StoredEnvelope[]) =>
    one((e) => [
      start(e, 1, "t", "Edit", { filePaths: ["/p/a.ts"] }),
      finish(e, 2, "t", "succeeded"),
      ...more(e),
    ]);

  it("says an interrupted turn failed, with its recorded reason", () => {
    const agent = one((e) => [
      start(e, 1, "t", "Bash", { summary: "sleep 60" }),
      e(
        "session.turn_failed",
        { reason: { text: "interrupted", masked: false, truncated: false } },
        of(2),
      ),
    ]);
    const plain = describeAgent(agent, options(30));
    expect(plain).toMatchObject({ state: "failed", line: "Turn failed" });
    expect(line(agent, 30, { failureReason: "interrupted" })).toBe("Turn failed · interrupted");
    expect(line(agent, 30, { failureReason: "interrupted", privacy: true })).toBe(
      "Turn failed · interrupted",
    );
    expect(line(agent, 30, { failureReason: "Overloaded" })).toBe("Turn failed · “Overloaded”");
    // A line that names a credential is not quoted at all.
    expect(line(agent, 30, { failureReason: "API key sk-x is bad" })).toBe("Turn failed");
    expect(line(agent, 30, { failureReason: "Quota of Ada", privacy: true })).toBe("Turn failed");
  });

  it("says Waiting after a turn ends, without the last call or prompt", () => {
    const agent = edited((e) => [
      e("session.prompt_submitted", { promptLine: "Sort the kites" }, of(0)),
      e("session.turn_ended", {}, of(3)),
    ]);
    const said = describeAgent(agent, options(30));
    expect(said).toMatchObject({ state: "waiting", line: "Waiting" });
    expect(said).not.toHaveProperty("context");
  });

  it("says New prompt in a turn with no call yet, quoting what was asked", () => {
    const agent = edited((e) => [
      e("session.turn_ended", {}, of(3)),
      e("session.prompt_submitted", { promptLine: "Sort the kites" }, of(4)),
    ]);
    const said = describeAgent(agent, options(30));
    expect(said).toMatchObject({
      state: "working",
      line: "New prompt",
      guessed: false,
      context: "You asked “Sort the kites”",
      asked: "You asked “Sort the kites”",
    });
    const quiet = edited((e) => [
      e("session.turn_ended", {}, of(3)),
      e("session.prompt_submitted", {}, of(4)),
    ]);
    expect(line(quiet)).toBe("New prompt");
  });

  it("forgets the last call once the next prompt arrives mid-turn", () => {
    const agent = edited((e) => [e("session.prompt_submitted", {}, of(4))]);
    expect(line(agent)).toBe("New prompt");
  });

  it("shows the asked line only where the tool names nothing", () => {
    const asked = (toolName: string, more: Record<string, unknown>) =>
      describeAgent(
        one((e) => [
          e("session.prompt_submitted", { promptLine: "Sort the kites" }, of(0)),
          start(e, 1, "t", toolName, more),
        ]),
        options(30),
      );
    expect(asked("WebFetch", {}).context).toBe("You asked “Sort the kites”");
    expect(asked("Edit", { filePaths: ["/p/a.ts"] })).not.toHaveProperty("context");
    expect(asked("Bash", { summary: "ls" })).not.toHaveProperty("context");
    expect(asked("Edit", { filePaths: ["/p/a.ts"] }).asked).toBe("You asked “Sort the kites”");
    expect(asked("Edit", {}).line).not.toContain("Sort the kites");
  });

  it("hides the asked line and the title under privacy", () => {
    const emit = eventLog("p");
    const events = [
      emit(
        "agent.registered",
        { sourceAgentId: "x", displayName: "Ada", role: "main", kind: "session" },
        of(0),
      ),
      emit("session.started", { title: "Kite plan" }, of(0)),
      emit("session.prompt_submitted", { promptLine: "Sort the kites" }, of(1)),
    ];
    const [agent] = scoped({ p: events });
    expect(describeAgent(agent as ScopedAgent, options(30)).title).toBe("“Kite plan”");
    expect(spoken(describeAgent(agent as ScopedAgent, options(30, { privacy: true })))).not.toMatch(
      /Kite|Sort|You asked/,
    );
  });
});

describe("requests", () => {
  const asking = (
    payload: Record<string, unknown>,
    registered: Record<string, unknown> = {},
    over: Partial<DescriptionOptions> = {},
  ) => {
    const emit = eventLog("p");
    const events = [
      emit(
        "agent.registered",
        {
          sourceAgentId: "x",
          displayName: "Ada",
          role: "main",
          kind: "session",
          ...registered,
        },
        of(0),
      ),
      emit("request.opened", { requestId: "r", kind: "permission", ...payload }, of(10)),
    ];
    return describeAgent(scoped({ p: events })[0] as ScopedAgent, options(20, over));
  };
  const input = (toolName: string, value: unknown) => ({
    toolName,
    inputPreview: JSON.stringify(value),
  });

  it("takes a command or file from complete input of a known tool", () => {
    expect(asking(input("Bash", { command: "ls -la\nrm x" })).line).toBe(
      "Permission needed · Run “ls -la…”",
    );
    expect(asking(input("Edit", { file_path: "/p/a.ts", old_string: "x" })).line).toBe(
      "Permission needed · Edit a.ts",
    );
    expect(asking(input("Write", { file_path: "/p/b.ts" })).line).toBe(
      "Permission needed · Write b.ts",
    );
  });

  it("says Input unknown only where no tool is named", () => {
    for (const payload of [{}, { inputPreview: '{"command":"ls"}' }]) {
      expect(asking(payload).line).toBe("Permission needed · Input unknown");
    }
    // A name of which nothing may be shown is no name.
    expect(asking({ toolName: "\u202e" }).line).toBe("Permission needed · Input unknown");
  });

  // M11.59 (#790): a known tool is named, whatever can be said of its input.
  const long = "x".repeat(2000);
  const capped = (toolName: string, value: unknown) => ({
    toolName,
    inputPreview: JSON.stringify(value).slice(0, 2000),
  });
  const SECRET = "[REDACTED:github-token]";

  it.each([
    ["a long command", capped("Bash", { command: long }), "Bash, long command"],
    [
      "a long PowerShell command",
      capped("PowerShell", { command: long }),
      "PowerShell, long command",
    ],
    ["a long Write", capped("Write", { file_path: "/p/n.md", content: long }), "Write, long input"],
    ["a long Edit", capped("Edit", { file_path: "/p/a.ts", old_string: long }), "Edit, long input"],
    [
      "a long fetch",
      capped("WebFetch", { url: "https://a.test/", prompt: long }),
      "WebFetch, long input",
    ],
    [
      "a long MCP call",
      capped("mcp__github__create_issue", { body: long }),
      "github: create_issue, long input",
    ],
    [
      "a command with something masked",
      input("Bash", { command: `curl -H "x: ${SECRET}z" a` }),
      "Bash, part masked",
    ],
    [
      "a query with something masked",
      input("WebSearch", { query: `what is ${SECRET}` }),
      "WebSearch, part masked",
    ],
    [
      "a fetch with something masked",
      input("WebFetch", { url: "https://a.test/", prompt: SECRET }),
      "WebFetch, part masked",
    ],
    [
      "a command that may pass a password",
      input("Bash", { command: "redis-cli -a synthetic-dummy ping" }),
      "Bash, command not shown",
    ],
    ["a command without its field", input("Bash", { description: "List" }), "Bash"],
    ["no preview", { toolName: "Bash" }, "Bash"],
    ["a preview of no known shape", { toolName: "Bash", inputPreview: "ls" }, "Bash"],
    ["an MCP tool", input("mcp__github__create_issue", { title: "Bug" }), "github: create_issue"],
    ["an MCP tool with a plain name", input("mcp__solo", {}), "mcp__solo"],
    ["a search by pattern", input("Grep", { pattern: "x" }), "Grep"],
    ["a helper", input("Agent", { prompt: "look" }), "Agent"],
  ])("names the tool of %s", (_, payload, says) => {
    expect(asking(payload).line).toBe(`Permission needed · ${says}`);
    expect(asking(payload)).not.toHaveProperty("input");
  });

  it("cuts a long tool name and drops what would reorder it, saying that it is cut", () => {
    const name = `mcp__${"s".repeat(40)}__\u202e${"t".repeat(60)}`;
    expect(asking(input(name, {})).line).toBe(
      `Permission needed · ${"s".repeat(21)}...: ${"t".repeat(29)}...`,
    );
  });

  it.each([
    [
      "the host of a fetch",
      "WebFetch",
      { url: "https://example.com/docs?q=1", prompt: "Sum up" },
      "WebFetch example.com",
    ],
    [
      "the query of a search",
      "WebSearch",
      { query: "how to boil an egg" },
      "WebSearch “how to boil an egg”",
    ],
    ["the name of a skill", "Skill", { skill: "review" }, "Skill “review”"],
  ])("names %s where it is short and whole", (_, toolName, value, says) => {
    expect(asking(input(toolName, value))).toMatchObject({
      line: `Permission needed · ${says}`,
      input: says,
    });
  });

  it.each([
    ["a long host", "WebFetch", { url: `https://${"a".repeat(60)}.test/` }],
    ["no address", "WebFetch", { url: "not an address" }],
    ["another scheme", "WebFetch", { url: "file:///etc/passwd" }],
    ["a long query", "WebSearch", { query: "egg ".repeat(20) }],
    ["a query of two lines", "WebSearch", { query: "boil\nan egg" }],
    ["a query that may pass a password", "WebSearch", { query: "password=synthetic-dummy" }],
    ["a long skill name", "Skill", { skill: "r".repeat(60) }],
  ])("names no more than the tool for %s", (_, toolName, value) => {
    expect(asking(input(toolName, value)).line).toBe(`Permission needed · ${toolName}`);
  });

  it("says nothing of the tool under privacy, and nothing new to a watch", () => {
    const asked = input("mcp__github__create_issue", { title: "Bug" });
    expect(asking(asked, {}, { privacy: true }).line).toBe("Permission needed");
    expect(asking(asked, {}, { surface: "watch" }).line).toBe("Permission needed");
    expect(asking(input("WebSearch", { query: "egg" }), {}, { surface: "watch" }).line).toBe(
      "Permission needed",
    );
  });

  it("says what ends the line where no operation is known", () => {
    expect(asking(capped("Bash", { command: long })).unread).toBe(" · Bash, long command");
    expect(asking({}).unread).toBe(" · Input unknown");
    expect(asking(input("Bash", { command: "ls" }))).not.toHaveProperty("unread");
  });

  it("gives a known input on its own, for where the need goes without saying", () => {
    const run = input("Bash", { command: "pnpm test -- canopy" });
    expect(asking(run)).toMatchObject({
      line: "Permission needed · Run “pnpm test -- canopy”",
      input: "Run “pnpm test -- canopy”",
    });
    expect(asking({ toolName: "Bash" })).not.toHaveProperty("input");
    expect(asking(run, {}, { privacy: true })).not.toHaveProperty("input");
    // A guess is said in the line, so the line is shown whole.
    expect(asking({ ...run, heuristic: true })).not.toHaveProperty("input");
  });

  it("says an answer is needed for a question", () => {
    expect(asking({ kind: "elicitation" }).line).toBe("Answer needed · Input unknown");
    expect(asking({ kind: "input" }, {}, { privacy: true }).line).toBe("Answer needed");
  });

  const codexAsking = (requestId: string, inputPreview: string, toolName = "Bash") => {
    const emit = eventLog("p");
    const events = [
      emit(
        "request.opened",
        { requestId, kind: "permission", toolName, inputPreview },
        { agentId: "c", sessionId: "s", sourceId: "codex", at: 1 },
      ),
    ];
    return line(scoped({ p: events })[0] as ScopedAgent);
  };

  it.each(["pnpm lint", "{ pwd; }", '{"command":"ls"}'])(
    "quotes the plain command %s that the Codex hook mapping recorded",
    (command) => {
      expect(codexAsking("codex:request:e1", command)).toBe(`Permission needed · Run “${command}”`);
    },
  );

  it("parses a Codex input held by the bridge, and never quotes a clipped one", () => {
    expect(codexAsking("bridge:request:1", '{"command":"ls"}')).toBe(
      "Permission needed · Run “ls”",
    );
    expect(codexAsking("bridge:request:2", '{"command":"rm -rf /tm')).toBe(
      "Permission needed · Bash",
    );
  });

  // M11.34: a patch names its files in its own headers.
  const patch = (...lines: string[]) => ["*** Begin Patch", ...lines, "*** End Patch"].join("\n");
  const EDIT = ["*** Update File: /p/src/greet.py", "@@", "-a", "+b"];

  it.each([
    ["an edit", EDIT, "Edit greet.py"],
    ["a new file", ["*** Add File: /p/new.py", "+print(1)"], "Write new.py"],
    ["a deletion", ["*** Delete File: /p/old.py"], "Delete old.py"],
    ["one file in two parts", [...EDIT, ...EDIT], "Edit greet.py"],
    [
      "one file in two spellings",
      ["*** Update File: ./p/x.py", "@@", "-a", "+b", "*** Update File: p/x.py", "@@", "+b"],
      "Edit x.py",
    ],
    [
      "two files, one from the root",
      ["*** Update File: /p/x.py", "@@", "-a", "+b", "*** Update File: ./p/x.py", "@@", "+b"],
      "Edit 2 files",
    ],
    [
      "one kind in several files",
      [...EDIT, "*** Update File: /p/src/main.py", "@@", "-a", "+b"],
      "Edit 2 files",
    ],
    [
      "several kinds",
      [
        ...EDIT,
        "*** Add File: /p/a.py",
        "+a",
        "*** Add File: /p/b.py",
        "+b",
        "*** Delete File: /p/old.py",
      ],
      "Delete old.py, edit greet.py, write 2 files",
    ],
    [
      "two files of one name",
      ["*** Update File: /p/a/x.py", "@@", "-a", "+b", "*** Delete File: /p/b/x.py"],
      "Delete b/x.py, edit a/x.py",
    ],
    [
      "text that looks like a header",
      ["*** Add File: /p/notes.md", "+*** Delete File: /p/keep.py", "+done"],
      "Write notes.md",
    ],
  ])("says what a patch does: %s", (_, lines, says) => {
    const text = patch(...lines);
    expect(asking(input("apply_patch", { command: text })).line).toBe(
      `Permission needed · ${says}`,
    );
    expect(codexAsking("codex:request:e1", text, "apply_patch")).toBe(
      `Permission needed · ${says}`,
    );
  });

  it.each([
    ["clipped", patch(...EDIT).slice(0, -15)],
    ["without a file", patch("@@", "-a", "+b")],
    ["not a patch", "rm -rf /tmp/x"],
    // Codex writes the new file and then removes the old one. If both paths lead to one file it is
    // gone, and no short line says that.
    ["a move", patch("*** Update File: /p/a.py", "*** Move to: /p/b.py", "@@", " a", "+b")],
    ["a move without a file", patch("*** Move to: /p/a.py")],
    ["a move after an edit", patch(...EDIT, "*** Move to: /p/a.py")],
    // Codex takes an indented header too, where the lines above it are not an edit's.
    ["one with an indented header", patch("*** Add File: /p/a", "+a", " *** Delete File: /p/b")],
    ["one with a header among an edit's lines", patch(...EDIT, " *** Delete File: /p/b")],
    ["one that seems to end early", patch(...EDIT, "*** End", "*** Delete File: /p/b")],
    ["one that ends twice", patch(...EDIT, "*** End Patch", "*** Delete File: /p/b")],
    ["one that ends in an empty hunk", patch(...EDIT, "@@")],
    ["one with an empty hunk before another", patch(EDIT[0] as string, "@@", "@@ x", "-a", "+b")],
    ["one with an empty hunk before a file", patch(...EDIT, "@@ x", "*** Delete File: /p/b")],
    ["one with a line that starts with a tab", patch(...EDIT, "\tc")],
    ["one with other text", patch("*** Delete File: /p/old.py", "and tidy up")],
    ["one with an unsigned line", patch("*** Add File: /p/a", "+a", "b")],
  ])("says only the tool when a patch is %s", (_, text) => {
    expect(asking(input("apply_patch", { command: text })).line).toBe(
      "Permission needed · apply_patch",
    );
  });

  it("names no file of a patch with something masked, which may have been a header", () => {
    const key = [
      "+-----BEGIN PRIVATE KEY-----",
      "*** Delete File: /p/b",
      "+-----END PRIVATE KEY-----",
    ];
    const text = patch("*** Add File: /p/a", key[0] as string, ...key.slice(1));
    const masked = redactText(text).text;
    expect(masked).not.toContain("Delete File");
    const token = patch("*** Delete File: /p/ghp_abcdefghijklmnopqrstuvwxyz0123456789");
    for (const shown of [masked, redactText(token).text]) {
      expect(asking(input("apply_patch", { command: shown })).line).toBe(
        "Permission needed · apply_patch, part masked",
      );
    }
  });

  it("masks a secret in a patch's path, also one that came unmasked", () => {
    const secret = "ghp_abcdefghijklmnopqrstuvwxyz0123456789";
    const asked = asking(input("apply_patch", { command: patch(`*** Delete File: /p/${secret}`) }));
    expect(asked.line).toMatch(/^Permission needed · Delete /u);
    expect(asked.line).not.toContain(secret);
  });

  it("names no file of a patch under privacy", () => {
    const asked = input("apply_patch", { command: patch("*** Delete File: /p/old.py") });
    expect(asking(asked, {}, { privacy: true }).line).toBe("Permission needed");
  });

  it("stays cautious where nothing says the preview is a plain command", () => {
    expect(codexAsking("r", "{ pwd; }")).toBe("Permission needed · Bash");
    expect(codexAsking("r", "pnpm lint")).toBe("Permission needed · Bash");
  });

  it("counts the wait from the first of several requests, never below zero", () => {
    const emit = eventLog("p");
    const events = [
      emit("request.opened", { requestId: "r2", kind: "permission", toolName: "Edit" }, of(12)),
      emit("request.opened", { requestId: "r1", kind: "permission", toolName: "Bash" }, of(10)),
    ];
    const [agent] = scoped({ p: events }) as [ScopedAgent];
    expect(describeAgent(agent, options(20))).toMatchObject({ waitedMs: 10_000, moreRequests: 1 });
    expect(describeAgent(agent, options(0))).toMatchObject({ waitedMs: 0 });
  });
});

describe("hostile text", () => {
  const BIDI = "‮";
  const TOKEN = `ghp_${"a1B2c3D4e5".repeat(4)}`;

  it("removes control and bidirectional characters, and quotes no text that hides them", () => {
    const agent = one(
      (e) => [
        e("session.prompt_submitted", { promptLine: `a${BIDI}b\u0000c` }, of(0)),
        start(e, 1, "t", "Bash", { summary: `pnpm${BIDI} te\u0007st\nrm -rf /` }),
      ],
      `Ada${BIDI}\u0007`,
    );
    const said = describeAgent(agent, options(30, { projectName: `Ki${BIDI}te` }));
    expect(spoken(said)).not.toMatch(/[\p{Cc}\p{Cf}]|\\u|rm -rf/u);
    expect(said.line).toBe("Running a command");
    expect(said.name).toBe("Ada");
    expect(said.project).toBe("Kite");
  });

  it("gives no quote for a blank first line", () => {
    expect(line(one((e) => [start(e, 1, "t", "Bash", { summary: "\nrm -rf /" })]))).toBe(
      "Running a command",
    );
  });

  it("masks a secret in a path, a title, a command and a subject", () => {
    const emit = eventLog("p");
    const events = [
      emit(
        "agent.registered",
        { sourceAgentId: "x", displayName: "Ada", role: "main", kind: "session" },
        of(0),
      ),
      emit(
        "session.started",
        { title: `token=${TOKEN}`, workingDirectory: `/synthetic/${TOKEN}` },
        of(0),
      ),
      emit(
        "tool_call.started",
        { toolCallId: "t", toolName: "Read", filePaths: [`/synthetic/p/${TOKEN}.env`] },
        of(1),
      ),
      emit("git.commit", { repo: "/r", sha: "aa11000", parents: [], subject: `use ${TOKEN}` }, {}),
    ];
    const [agent] = scoped({ p: events }) as [ScopedAgent];
    const identities = identify([agent], "UTC");
    const said = describeAgent(agent, options(30, { identities }));
    expect(spoken(said)).not.toContain("a1B2c3D4e5");
    expect(said.line).toContain("[REDACTED:");
    for (const change of recentChanges(events)) {
      expect(describeChange(change, options(30, { identities }))).not.toContain("a1B2c3D4e5");
    }
    const bash = one((e) => [start(e, 1, "t", "Bash", { summary: `echo ${TOKEN}` })]);
    expect(line(bash)).not.toContain("a1B2c3D4e5");
  });

  it("bounds very long names, files and commands", () => {
    const agent = one(
      (e) => [start(e, 1, "t", "Read", { filePaths: [`/p/${"n".repeat(500)}.ts`] })],
      "N".repeat(300),
    );
    const said = describeAgent(agent, options(30));
    expect(said.name.length).toBeLessThanOrEqual(24);
    expect([...said.line].length).toBeLessThanOrEqual(60);
    expect(said.line).toMatch(/…n*\.ts$/);
    const bash = one((e) => [start(e, 1, "t", "Bash", { summary: "echo word ".repeat(40) })]);
    expect([...line(bash)].length).toBeLessThanOrEqual(110);
    expect(line(bash)).toMatch(/…”$/);
  });
});

describe("helpers, silence and trouble", () => {
  const helper = (more: (e: Emit) => StoredEnvelope[]) => {
    const emit = eventLog("p");
    const events = [
      emit(
        "agent.registered",
        {
          sourceAgentId: "h",
          displayName: "scout",
          role: "explore",
          kind: "subagent",
          parentAgentId: "a",
        },
        { agentId: "h", sourceId: CC },
      ),
      ...more(emit),
    ];
    return scoped({ p: events })[0] as ScopedAgent;
  };

  it("says a helper returned, with its quoted result and no prompt", () => {
    const agent = helper((e) => [
      e("agent.finished", { summary: "Indexed 4 notes" }, { agentId: "h", sourceId: CC, at: 3 }),
    ]);
    expect(describeAgent(agent, options(30))).toMatchObject({
      state: "finished",
      line: "Helper returned",
      context: "“Indexed 4 notes”",
    });
    expect(spoken(describeAgent(agent, options(30, { privacy: true })))).not.toContain("Indexed");
  });

  // The store gives a helper no session; this holds the rule if one is ever handed in.
  it("never assigns the user's words to a helper", () => {
    const main = one((e) => [e("session.prompt_submitted", { promptLine: "Parent words" }, of(0))]);
    const handed = { ...main, agent: { ...main.agent, kind: "subagent" as const } };
    expect(spoken(describeAgent(main, options(30)))).toContain("Parent words");
    expect(spoken(describeAgent(handed, options(30)))).not.toContain("Parent words");
  });

  it("says Possibly gone quiet only past ten minutes, from the selector's record", () => {
    const agent = one((e) => [start(e, 1, "t", "Bash", { summary: "sleep" })]);
    const quiet = (seconds: number) => {
      const state = {
        agents: { a: agent.agent },
        requests: {},
        sessions: { s: agent.session as never },
        toolCalls: { t: agent.tools[0] as never },
        activity: { a: agent.activity as never },
      };
      return line(agent, seconds, {
        attention: attention(state, Date.parse(at(seconds))),
      });
    };
    expect(quiet(600)).toBe("Running “sleep”");
    expect(quiet(1 + 11 * 60)).toBe("Possibly gone quiet · 11 min");
  });

  it("says trouble after three failed calls", () => {
    const agent = one((e) =>
      [1, 2, 3].flatMap((n) => [
        start(e, n, `t${n}`, "Bash"),
        finish(e, n + 0.5, `t${n}`, "failed"),
      ]),
    );
    expect(describeAgent(agent, options(30))).toMatchObject({
      state: "trouble",
      line: "Trouble: tool failures",
    });
  });
});

describe("an agent whose last session ended", () => {
  it("reads as finished, not idle or waiting", () => {
    const agent = one((e) => [e("session.ended", {}, of(2))]);
    expect(describeAgent(agent, options(30))).toMatchObject({
      state: "finished",
      line: "Finished",
    });
  });

  it("still needs you for a request it left open", () => {
    const agent = one((e) => [
      e("session.ended", {}, of(2)),
      e("request.opened", { requestId: "r", kind: "permission" }, of(3)),
    ]);
    expect(describeAgent(agent, options(30)).state).toBe("needs_you");
  });
});

describe("testing belongs to the call that shows it", () => {
  const bash = (emit: Emit, id: string, summary?: string) =>
    start(emit, 1, id, "Bash", summary === undefined ? {} : { summary });
  const tested = (emit: Emit) =>
    emit("activity.started", { activity: "testing", heuristic: true }, of(1));

  it("says so for a call whose own command looks like a test", () => {
    expect(
      describeAgent(
        one((e) => [bash(e, "t", "pnpm test")]),
        options(30),
      ),
    ).toMatchObject({
      line: "Possibly running tests",
      guessed: true,
      command: "“pnpm test”",
    });
    const agent = one((e) => [bash(e, "t", "pnpm test"), tested(e)]);
    expect(line(agent, 30, { privacy: true })).toBe("Possibly running tests");
  });

  it("goes by what was recorded of the command, not by the description of the call", () => {
    const described = (summary: string, testRun: boolean) =>
      describeAgent(
        one((e) => [start(e, 1, "t", "Bash", { summary, testRun })]),
        options(30),
      );
    expect(described("Check the canopy samples", true)).toMatchObject({
      line: "Possibly running tests",
      guessed: true,
      command: "“Check the canopy samples”",
    });
    expect(described("pnpm test", false)).toMatchObject({
      line: "Running “pnpm test”",
      guessed: false,
    });
  });

  it("never says so for a call whose own command does not", () => {
    // The test call is gone, and an unrelated one that started with it is still open.
    const agent = one((e) => [bash(e, "t2", "git status"), tested(e)]);
    expect(agent.activity?.activity).toBe("testing");
    expect(describeAgent(agent, options(30))).toMatchObject({
      line: "Running “git status”",
      guessed: false,
    });
    expect(line(agent, 30, { privacy: true })).toBe("Running a command");
  });

  it("is not lent to a later command of the same second", () => {
    const agent = one((e) => [
      bash(e, "t1", "pnpm test"),
      tested(e),
      finish(e, 1, "t1", "succeeded"),
      bash(e, "t2", "ls"),
    ]);
    expect(line(agent)).toBe("Running “ls”");
  });

  it("uses the ordinary wording for a call with no summary", () => {
    expect(line(one((e) => [bash(e, "t"), tested(e)]))).toBe("Running a command");
  });
});

describe("a request ends the past tense of an earlier call", () => {
  const edited = (emit: Emit) => [
    start(emit, 1, "t", "Edit", { filePaths: ["/synthetic/p/a.ts"] }),
    finish(emit, 2, "t", "succeeded"),
  ];
  const asked = (emit: Emit, ...after: StoredEnvelope[]) => [
    emit("request.opened", { requestId: "r", kind: "permission" }, of(3)),
    ...after,
  ];

  it.each([
    ["expired", "request.expired", { requestId: "r" }],
    ["answered", "request.resolved", { requestId: "r", resolution: "answered_elsewhere" }],
  ] as const)("does not bring the call back once it %s", (_, type, payload) => {
    const agent = one((e) => [
      ...edited(e),
      ...asked(e, e(type, payload, { ...of(4), sourceId: "taskville:bridge" })),
    ]);
    expect(agent.requests).toEqual([]);
    expect(line(agent, 30, { askedAt: at(3) })).not.toMatch(/Edited/);
  });

  it("keeps a call that finished after the request", () => {
    const agent = one(edited);
    expect(line(agent, 30, { askedAt: at(1) })).toBe("Edited a.ts");
  });
});

describe("one quoted line", () => {
  const quotes = (d: Description) => [d.name, d.line, d.context].join(" ").match(/“/g)?.length ?? 0;
  /** Two namesakes that only their titles tell apart, the first running a command. */
  const twins = () => {
    const emit = eventLog("p");
    const events = ["Kites", "Sails"].flatMap((title, i) => [
      emit(
        "agent.registered",
        { sourceAgentId: `s${i}`, displayName: "Ada", role: "main", kind: "session" },
        of(0, `a${i}`, `s${i}`),
      ),
      emit("session.started", { title, workingDirectory: "/synthetic/p" }, of(0, `a${i}`, `s${i}`)),
    ]);
    events.push(
      emit(
        "tool_call.started",
        { toolCallId: "t", toolName: "Bash", summary: "ls" },
        of(1, "a0", "s0"),
      ),
    );
    const agents = scoped({ p: events });
    const identities = identify(agents, "UTC");
    return { agents, identities };
  };

  it("swaps a quoted title in the name for a stable suffix when the status quotes", () => {
    const { agents, identities } = twins();
    const [busy, quiet] = agents.map((a) => describeAgent(a, options(30, { identities })));
    expect(busy?.line).toBe("Running “ls”");
    expect(busy?.name).toMatch(/^Ada #[0-9a-z]{3,}$/);
    expect(busy?.title).toBe("“Kites”");
    expect(quiet?.name).toBe("Ada 10:00:00 · “Sails”");
    for (const d of [busy, quiet] as Description[]) expect(quotes(d)).toBeLessThanOrEqual(1);
    const again = describeAgent(agents[0] as ScopedAgent, options(40, { identities }));
    expect(again.name).toBe(busy?.name);
  });

  it("quotes no title for the recent line beside a quote", () => {
    const { identities } = twins();
    const log = eventLog("p");
    const prompt = log("session.prompt_submitted", { promptLine: "Sort" }, of(1, "a0", "s0"));
    const said = describeChange(recentChanges([prompt])[0] as never, options(2, { identities }));
    expect(said.match(/“/g)).toHaveLength(1);
  });
});

describe("recent changes", () => {
  const unnamed = `Project ${projectNumber("kite-fen")}`;
  const emit = eventLog("kite-fen");
  const events = [
    emit(
      "agent.registered",
      { sourceAgentId: "x", displayName: "Ada", role: "main", kind: "session" },
      of(0),
    ),
    emit("session.started", { title: "Kite plan" }, of(0)),
  ];
  const identities = identify(scoped({ "kite-fen": events }), "UTC");
  const say = (event: StoredEnvelope, over: Partial<DescriptionOptions> = {}) =>
    describeChange(
      recentChanges([event])[0] as never,
      options(11, { identities, projectName: "Kite Fen", ...over }),
    );
  const commit = emit(
    "git.commit",
    { repo: "/synthetic/kite-fen", sha: "aa110000", parents: [], subject: "Add color samples" },
    { at: 10, agentId: "a" },
  );

  it("credits a commit and a merge to no one", () => {
    expect(say(commit)).toBe("Kite Fen · Commit aa11000 · “Add color samples” · 1s ago");
    expect(say(commit, { privacy: true })).toBe(`${unnamed} · Commit · 1s ago`);
    const merge = emit(
      "git.merge",
      { repo: "/r", sha: "bb220000", parents: ["aa11000", "cc33000"] },
      { at: 10 },
    );
    expect(say(merge)).toBe("Kite Fen · Merge bb22000 · 1s ago");
  });

  it.each([
    ["request.opened", { requestId: "r", kind: "permission" }, "Permission needed"],
    [
      "request.opened",
      { requestId: "r", kind: "permission", heuristic: true },
      "Permission needed",
    ],
    // The wait ended, by an interrupt too: nothing says that anybody answered.
    ["request.resolved", { requestId: "r", resolution: "answered_elsewhere" }, "Request closed"],
    ["request.expired", { requestId: "r" }, "Request expired"],
    ["session.turn_ended", {}, "Turn ended"],
    ["session.turn_failed", {}, "Turn failed"],
    ["session.ended", {}, "Session ended"],
    ["session.started", { title: "Kite plan" }, "Session started · “Kite plan”"],
    ["session.prompt_submitted", { promptLine: "Sort" }, "You asked “Sort”"],
    ["session.prompt_submitted", {}, "New prompt"],
    ["activity.started", { activity: "testing", heuristic: true }, "Possibly running tests"],
    ["agent.finished", { summary: "Done" }, "Finished · “Done”"],
    ["test.result", { passed: 3, failed: 1, skipped: 0 }, "Tests · 3 passed, 1 failed"],
  ] as const)("%s %o says %s", (type, payload, what) => {
    const event = emit(type, payload, of(10));
    const heuristic = "heuristic" in payload && type === "request.opened";
    expect(say(event)).toBe(`Kite Fen · ${heuristic ? "Possibly " : ""}Ada · ${what} · 1s ago`);
    const hidden = say(event, { privacy: true });
    expect(hidden).toMatch(new RegExp(`^${unnamed} · (Possibly )?Session 1 · `));
    expect(hidden).not.toMatch(/Ada|Kite|Sort|Done|“/);
  });

  it("asks for nothing when a request arrives late, and claims no end of it", () => {
    for (const kind of ["permission", "input"] as const) {
      const event = emit("request.opened", { requestId: "r", kind }, of(10));
      const said = "Kite Fen · Ada · Earlier request reported · 1s ago";
      expect(say({ ...event, late: true })).toBe(said);
    }
  });

  it.each([
    ["answered_here", "allow", "Sent, unconfirmed"],
    ["answered_here", "deny", "Sent, unconfirmed"],
    ["answered_elsewhere", "allow", "Permission allowed"],
    ["answered_elsewhere", "deny", "Permission denied"],
  ])("says %s %s as %s", (resolution, decision, what) => {
    const event = emit("request.resolved", { requestId: "r", resolution, decision }, of(10));
    expect(say(event)).toBe(`Kite Fen · Ada · ${what} · 1s ago`);
  });

  it("says a helper returned only of a helper", () => {
    const registered = emit(
      "agent.registered",
      { sourceAgentId: "h", displayName: "scout", role: "explore", kind: "subagent" },
      of(0, "h"),
    );
    const known = identify(scoped({ "kite-fen": [...events, registered] }), "UTC");
    const returned = emit("agent.finished", {}, of(10, "h"));
    expect(say(returned, { identities: known })).toBe(
      "Kite Fen · scout · Helper returned · 1s ago",
    );
    expect(say(returned, { identities: new Map() })).toBe("Kite Fen · Unknown · Finished · 1s ago");
  });

  it("says each file change, with its count when folded", () => {
    const log = eventLog("kite-fen");
    const edits = ["a", "b"].flatMap((name, i) => [
      log(
        "tool_call.started",
        { toolCallId: name, toolName: "Edit", filePaths: [`/p/${name}.ts`] },
        of(i),
      ),
      log("tool_call.finished", { toolCallId: name, phase: "succeeded" }, of(i)),
    ]);
    const folded = recentChanges(edits).at(-1) as never;
    const said = (privacy: boolean) =>
      describeChange(folded, options(61, { identities, projectName: "Kite Fen", privacy }));
    expect(said(false)).toBe("Kite Fen · Ada · Edited 2 files · 1m ago");
    expect(said(true)).toBe(`${unnamed} · Session 1 · Edited 2 files · 1m ago`);
  });

  it("names a recorded message recipient and nothing else", () => {
    const message = emit("team.message", { to: "Ada", kind: "message" }, of(10));
    expect(say(message)).toBe("Kite Fen · Ada · Message to Ada · 1s ago");
    expect(say(message, { privacy: true })).toBe(
      `${unnamed} · Session 1 · Message to an agent · 1s ago`,
    );
  });

  it("never gives a negative age", () => {
    expect(say(commit, { now: 0 })).toContain("0s ago");
  });
});

// Review job 294.

describe("a command that may pass a credential", () => {
  // Synthetic: the value stands for a password.
  const COMMAND = "redis-cli -a synthetic-dummy ping";
  const asking = (requestId: string, inputPreview: string) =>
    one((e) => [
      e("request.opened", { requestId, kind: "permission", toolName: "Bash", inputPreview }, of(1)),
    ]);
  const running = (toolName: string, summary: string) =>
    one((e) => [start(e, 1, "t", toolName, { summary })]);

  it.each([
    ["a Claude", "r", JSON.stringify({ command: COMMAND })],
    ["a Codex", "codex:request:e1", COMMAND],
  ])("is no part of %s request that is waiting", (_, requestId, preview) => {
    const said = describeAgent(asking(requestId, preview), options(30));
    expect(said.line).toBe("Permission needed · Bash, command not shown");
    expect(spoken(said)).not.toContain("synthetic-dummy");
  });

  it("is not quoted while it runs, nor behind a testing activity", () => {
    expect(spoken(describeAgent(running("Bash", COMMAND), options(30)))).not.toContain("dummy");
    expect(line(running("Bash", COMMAND))).toBe("Running a command");
    const tested = one((e) => [
      start(e, 1, "t", "Bash", { summary: COMMAND }),
      e("activity.started", { activity: "testing", heuristic: true }, of(1)),
    ]);
    expect(spoken(describeAgent(tested, options(30)))).not.toContain("dummy");
  });

  it("is not quoted as another tool's summary or a search pattern", () => {
    expect(line(running("WebFetch", "https://ada:synthetic-dummy@host.test/x"))).toBe(
      "Using WebFetch",
    );
    expect(line(running("Grep", "password=synthetic-dummy"))).toBe("Searching");
    const searched = one((e) => [
      start(e, 1, "t", "Grep", { summary: "password=synthetic-dummy" }),
      finish(e, 2, "t", "succeeded"),
    ]);
    expect(line(searched)).toBe("Searched");
  });

  it("is kept out of every other ambient quote", () => {
    const failed = one((e) => [e("session.turn_failed", {}, of(1))]);
    expect(line(failed, 30, { failureReason: COMMAND })).toBe("Turn failed");
    const done = one((e) => [e("agent.finished", { summary: COMMAND }, of(1))]);
    expect(spoken(describeAgent(done, options(30)))).not.toContain("dummy");
    const tasked = describeAgent(
      one(() => []),
      options(30, { task: COMMAND }),
    );
    expect(spoken(tasked)).not.toContain("dummy");

    const emit = eventLog("p");
    for (const event of [
      emit("git.commit", { repo: "/r", sha: "aa110000", parents: [], subject: COMMAND }, of(1)),
      emit("agent.finished", { summary: COMMAND }, of(1)),
      emit(
        "session.turn_failed",
        { reason: { text: COMMAND, masked: false, truncated: false } },
        of(1),
      ),
    ]) {
      expect(describeChange(recentChanges([event])[0] as never, options(3))).not.toContain("dummy");
    }
  });

  it("keeps a safe command's quote, marking what was left out", () => {
    expect(line(running("Bash", "pnpm build\npnpm lint"))).toBe("Running “pnpm build…”");
    expect(line(asking("r", JSON.stringify({ command: "pnpm lint" })))).toBe(
      "Permission needed · Run “pnpm lint”",
    );
  });
});

describe("an agent with two open sessions", () => {
  const registered = (e: Emit) =>
    e(
      "agent.registered",
      { sourceAgentId: "x", displayName: "Ada", role: "main", kind: "session" },
      of(0),
    );
  const emit = eventLog("p");
  const events = [
    registered(emit),
    emit("session.started", {}, of(0, "a", "other")),
    emit("session.started", {}, of(1)),
    emit("tool_call.started", { toolCallId: "t", toolName: "Bash" }, of(2, "a", "other")),
    emit("session.turn_ended", {}, of(3)),
  ];
  const state = events.reduce(reduce, initialState("p"));
  const [agent] = scoped({ p: events }) as [ScopedAgent];

  it("works while the other one runs a tool", () => {
    expect(agent.session?.id).toBe("s");
    expect(line(agent, 30, { sessions: Object.values(state.sessions) })).toBe("Running a command");
  });

  it("is not said to run what a session that ended reports late", () => {
    const log = eventLog("p");
    const late = [
      registered(log),
      log("session.started", {}, of(0, "a", "other")),
      log("session.started", {}, of(1)),
      log("session.started", {}, of(1, "a", "gone")),
      log("session.ended", {}, of(2, "a", "gone")),
      log("tool_call.started", { toolCallId: "t", toolName: "WebFetch" }, of(2, "a", "other")),
      log("session.turn_ended", {}, of(3)),
      log("tool_call.started", { toolCallId: "u", toolName: "Bash" }, of(2, "a", "gone")),
    ];
    const held = late.reduce(reduce, initialState("p"));
    const [now] = scoped({ p: late }) as [ScopedAgent];
    expect(now.session?.id).toBe("s");
    expect(held.toolCalls.u?.phase).toBe("running");
    expect(line(now, 30, { sessions: Object.values(held.sessions) })).toBe("Using WebFetch");
  });
});

describe("the prompt of a turn that ended", () => {
  it("does not come back on the label when a tool starts after it", () => {
    const agent = one((e) => [
      e("session.prompt_submitted", { promptLine: "Sort the kites" }, of(0)),
      e("session.turn_ended", {}, of(3)),
      start(e, 4, "t", "WebFetch"),
    ]);
    const said = describeAgent(agent, options(30));
    expect(said.line).toBe("Using WebFetch");
    expect(said).not.toHaveProperty("context");
    expect(said.asked).toBe("You asked “Sort the kites”");
  });
});

describe("a finish and a request of the same instant", () => {
  const edit = (e: Emit) => start(e, 1, "t", "Edit", { filePaths: ["/p/a.ts"] });
  const asked = (e: Emit) =>
    e("request.opened", { requestId: "r", kind: "permission" }, { ...of(3), sourceId: CC });
  const expired = (e: Emit) =>
    e("request.expired", { requestId: "r" }, { ...of(4), sourceId: "taskville:bridge" });
  const done = (e: Emit, seconds: number) => finish(e, seconds, "t", "succeeded");

  it("says nothing of the finish, whichever was recorded first", () => {
    const before = one((e) => [edit(e), done(e, 3), asked(e), expired(e)]);
    const after = one((e) => [edit(e), asked(e), done(e, 3), expired(e)]);
    for (const agent of [before, after]) {
      expect(line(agent, 30, { askedAt: at(3) })).toBe("Unknown");
    }
  });

  it("shows a finish that is strictly later", () => {
    const agent = one((e) => [edit(e), asked(e), expired(e), done(e, 4)]);
    expect(line(agent, 30, { askedAt: at(3) })).toBe("Edited a.ts");
  });
});

describe("a failure inside 650 ms", () => {
  const t0 = Date.parse(at(2));
  const calls = (phase?: string) =>
    describeAgent(
      one((e) => [
        start(e, 1, "t", "Bash", { summary: "pnpm lint" }),
        ...(phase === undefined ? [] : [finish(e, 2, "t", phase)]),
      ]),
      options(2),
    );

  it("is shown at once, where a success waits", () => {
    const first = paceDescription(undefined, calls(), t0);
    expect(paceDescription(first, calls("failed"), t0 + 5).description.line).toBe("Command failed");
    expect(paceDescription(first, calls("succeeded"), t0 + 5).dueAt).toBe(t0 + 650);
    expect(paceDescription(first, calls("returned"), t0 + 5).dueAt).toBe(t0 + 650);
  });
});

describe("a demo's Bash request", () => {
  const recorded = (seed: number) =>
    generateDemo({ seed, pace: CALM, durationMs: 40 * 60_000 })
      .flatMap((step) => step.events)
      .find((event) => event.type === "request.opened")?.payload as {
      requestId: string;
      inputPreview: string;
    };
  const demo = recorded(7);
  const asking = (requestId: string, toolName: string, inputPreview: string) =>
    describeAgent(
      one((e) => [
        e("request.opened", { requestId, kind: "permission", toolName, inputPreview }, of(1)),
      ]),
      options(30),
    ).line;

  // The CLI takes a negative seed too, and the seed is part of the ID.
  it.each([7, -7])("quotes the complete plain command the demo records with seed %i", (seed) => {
    const { requestId, inputPreview } = recorded(seed);
    expect(asking(requestId, "Bash", inputPreview)).toBe(
      `Permission needed · Run “${inputPreview}”`,
    );
  });

  it("goes through the same check as any command", () => {
    expect(asking(demo.requestId, "Bash", "redis-cli -a synthetic-dummy ping")).toBe(
      "Permission needed · Bash, command not shown",
    );
  });

  it.each([
    ["any other ID", "r", "Bash"],
    ["an ID only like a demo's", `${demo.requestId}x`, "Bash"],
    ["another tool", demo.requestId, "PowerShell"],
  ])("gives no special reading to %s", (_, requestId, toolName) => {
    expect(asking(requestId, toolName, "pnpm lint")).toBe(`Permission needed · ${toolName}`);
  });
});

// M11.30 (#621): the team is said in words, as a helper says whose it is.
describe("a teammate", () => {
  const emit = eventLog("p");
  const member = (id: string, kind: "lead" | "teammate", name: string) =>
    emit(
      "agent.registered",
      { sourceAgentId: id, displayName: name, role: "main", kind, teamId: "t1" },
      of(0, id, `s-${id}`),
    );
  const agents = scoped({
    p: [member("lin", "lead", "Lin"), member("bo", "teammate", "Bo")],
  });
  const identities = identify(agents, "UTC");
  const say = (id: string, over: Partial<DescriptionOptions> = {}) =>
    describeAgent(agents.find((a) => a.agentId === id) as ScopedAgent, {
      now: Date.parse(at(5)),
      timeZone: "UTC",
      privacy: false,
      surface: "browser",
      identities,
      ...over,
    });

  it("names the recorded lead as the lead's own card does", () => {
    expect(say("bo", { leadAgentId: "lin" }).parent).toBe(`Teammate of ${say("lin").name}`);
    expect(say("lin").parent).toBeUndefined();
  });

  it("says only Teammate where no lead is recorded or known", () => {
    expect(say("bo").parent).toBe("Teammate");
    expect(say("bo", { leadAgentId: "nobody" }).parent).toBe("Teammate");
  });

  it("follows a helper's rules under privacy", () => {
    const lead = say("lin", { privacy: true }).name;
    expect(lead).toMatch(/^Session \d+$/u);
    expect(say("bo", { privacy: true, leadAgentId: "lin" }).parent).toBe(`Teammate of ${lead}`);
  });
});
