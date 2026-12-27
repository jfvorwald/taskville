import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadMoment } from "../../../../fixtures/moments/index.ts";
import { attention } from "../../../../packages/domain/src/selectors/index.ts";
import {
  initialState,
  type ProjectState,
  reduce,
  type StoredEnvelope,
} from "../../src/data/domain.ts";
import {
  apartByRecordedName,
  identifyOnPage,
  identitiesOf,
  identityOnPage,
  plainAgents,
  type Recorded,
} from "../../src/data/naming.ts";
import { createSettingsStore } from "../../src/overlays/settings/store.ts";
import {
  createAgentWords,
  type DescribedProject,
  familyName,
  headingName,
  recordedName,
} from "../../src/wiring/agentWords.ts";
import { at, type Emit, eventLog } from "../data/fake-city-engine.ts";

// M11.13: the one place that builds the words the labels and the agent list say.

const CC = "claude-code";
const of = (seconds: number, agentId = "a", sessionId = `s-${agentId}`) => ({
  agentId,
  sessionId,
  sourceId: CC,
  at: seconds,
});

const agent = (emit: Emit, id: string, name = "Ada", folder = `/synthetic/${id}`) => [
  emit(
    "agent.registered",
    { sourceAgentId: id, displayName: name, role: "main", kind: "session" },
    of(0, id),
  ),
  emit("session.started", { workingDirectory: folder }, of(0, id)),
];

const edit = (emit: Emit, seconds: number, call: string, path: string, id = "a") =>
  emit(
    "tool_call.started",
    { toolCallId: call, toolName: "Edit", filePaths: [path] },
    of(seconds, id),
  );

const project = (
  events: readonly StoredEnvelope[],
  over: Partial<DescribedProject> = {},
): DescribedProject => {
  const state: ProjectState = events.reduce(reduce, initialState(over.projectId ?? "p"));
  return {
    projectId: "p",
    state,
    attention: attention(state, Date.parse(at(30))),
    events,
    ...over,
  };
};

function setup(first: readonly DescribedProject[]) {
  let held = first;
  const settings = createSettingsStore(null);
  const repaint = vi.fn();
  const painter = createAgentWords({
    read: () => held,
    now: () => Date.parse(at(30)),
    repaint,
    surface: "browser",
    settings,
    timeZone: "UTC",
  });
  return {
    painter,
    repaint,
    settings,
    show(next: readonly DescribedProject[]) {
      held = next;
    },
    say: (id = "a") => painter.words().of(id),
  };
}

beforeEach(() => vi.useFakeTimers({ now: 0 }));
afterEach(() => vi.useRealTimers());

describe("the city's words", () => {
  it("describes each agent under the id its label has", () => {
    const emit = eventLog("p");
    const events = [...agent(emit, "a"), edit(emit, 1, "t", "/synthetic/a/layer.ts")];
    const plain = setup([project(events)]);
    expect(plain.say()?.line).toBe("Editing layer.ts");
    const renamed = setup([project(events, { labelId: (id) => `p/${id}` })]);
    expect(renamed.say("p/a")?.line).toBe("Editing layer.ts");
    expect(renamed.say("a")).toBeUndefined();
  });

  it("tells namesakes of different projects apart", () => {
    const one = eventLog("p");
    const two = eventLog("q");
    const shown = setup([project(agent(one, "a")), project(agent(two, "b"), { projectId: "q" })]);
    expect([shown.say("a")?.name, shown.say("b")?.name]).toEqual(["Ada a", "Ada b"]);
  });

  // Breaks if a heading is worded from a request that is over, as a card never is: what a line
  // quotes decides which sign tells namesakes apart.
  it("heads someone whose request was answered with what their card says", () => {
    const emit = eventLog("headed");
    const twin = (id: string, title: string) => [
      emit(
        "agent.registered",
        { sourceAgentId: id, displayName: "Ada", role: "main", kind: "session" },
        of(0, id),
      ),
      emit("session.started", { workingDirectory: "/synthetic/one", title }, of(0, id)),
    ];
    const events = [
      ...twin("a", "Kites"),
      ...twin("b", "Sails"),
      emit(
        "request.opened",
        {
          requestId: "r1",
          kind: "permission",
          toolName: "Bash",
          inputPreview: JSON.stringify({ command: "npm test" }),
        },
        { ...of(1), sourceId: "taskville:bridge" },
      ),
      emit(
        "request.resolved",
        { requestId: "r1", resolution: "answered_elsewhere" },
        { ...of(2), sourceId: "taskville:bridge" },
      ),
    ];
    const held = project(events, { projectId: "headed" });
    const card = setup([held]).say()?.name;
    expect(card).toContain("Kites");
    expect(headingName(held.state, "a", false, "Ada", "browser")).toBe(card);
  });

  it("keeps a suffix once given, after the namesake is gone", () => {
    const emit = eventLog("p");
    const one = agent(emit, "a");
    const shown = setup([project([...one, ...agent(emit, "b")])]);
    expect(shown.say()?.name).toBe("Ada a");
    shown.show([project(one)]);
    expect(shown.say()?.name).toBe("Ada a");
  });

  it("keeps a file's short name apart from a namesake another agent has open", () => {
    const emit = eventLog("p");
    const events = [
      ...agent(emit, "a", "Ada"),
      ...agent(emit, "b", "Brook"),
      edit(emit, 1, "t", "/synthetic/one/index.ts"),
      edit(emit, 1, "u", "/synthetic/two/index.ts", "b"),
    ];
    expect(setup([project(events)]).say()?.line).toBe("Editing one/index.ts");
  });

  it("tells files of one name apart across the projects in view", () => {
    const one = eventLog("p");
    const two = eventLog("q");
    const shown = setup([
      project([...agent(one, "a"), edit(one, 1, "t", "/synthetic/one/index.ts")]),
      project([...agent(two, "b", "Brook"), edit(two, 1, "u", "/synthetic/two/index.ts", "b")], {
        projectId: "q",
      }),
    ]);
    expect([shown.say("a")?.line, shown.say("b")?.line]).toEqual([
      "Editing one/index.ts",
      "Editing two/index.ts",
    ]);
  });

  it("sees a tool running in an agent's other open session", () => {
    const emit = eventLog("p");
    const events = [
      ...agent(emit, "a"),
      emit("session.started", {}, of(1, "a", "s-second")),
      emit("tool_call.started", { toolCallId: "t", toolName: "Bash" }, of(2)),
      emit("session.turn_ended", {}, of(3, "a", "s-second")),
    ];
    expect(setup([project(events)]).say()?.line).toBe("Running a command");
  });

  it("shows no outcome of a call that finished at the latest request's instant", () => {
    const emit = eventLog("p");
    const gone = { ...of(4), sourceId: "taskville:bridge" };
    const events = [
      ...agent(emit, "a"),
      edit(emit, 1, "t", "/synthetic/a/layer.ts"),
      emit("request.opened", { requestId: "r", kind: "permission" }, of(3)),
      emit("tool_call.finished", { toolCallId: "t", phase: "succeeded" }, of(3)),
      emit("request.opened", { requestId: "s", kind: "permission" }, of(3)),
      emit("request.expired", { requestId: "r" }, gone),
      emit("request.expired", { requestId: "s" }, gone),
    ];
    const held = project(events);
    const requests = Object.fromEntries(Object.entries(held.state.requests).reverse());
    const reversed = { ...held, state: { ...held.state, requests } };
    for (const view of [held, reversed]) expect(setup([view]).say()?.line).not.toMatch(/Edited/);
  });

  it("shows the outcome of a call that finished after the latest request", () => {
    const emit = eventLog("p");
    const events = [
      ...agent(emit, "a"),
      edit(emit, 1, "t", "/synthetic/a/layer.ts"),
      emit("request.opened", { requestId: "r", kind: "permission" }, of(3)),
      emit("request.expired", { requestId: "r" }, { ...of(4), sourceId: "taskville:bridge" }),
      emit("tool_call.finished", { toolCallId: "t", phase: "succeeded" }, of(5)),
    ];
    expect(setup([project(events)]).say()?.line).toBe("Edited layer.ts");
  });

  it("hides names, paths and commands as soon as privacy is on, known agent or not", () => {
    const emit = eventLog("p");
    const events = [...agent(emit, "a"), edit(emit, 1, "t", "/synthetic/a/layer.ts")];
    const shown = setup([project(events)]);
    shown.say();
    shown.settings.set("privacyMode", true);
    const words = shown.painter.words();
    expect(words.privacy).toBe(true);
    expect(words.of("a")).toMatchObject({ name: "Session 1", line: "Editing a file" });
    expect(words.of("nobody")).toBeUndefined();
    expect(JSON.stringify(words.of("a"))).not.toMatch(/Ada|layer|synthetic/);
  });

  it("gives a guessed request no words under strict attribution", () => {
    const emit = eventLog("p");
    const events = [
      ...agent(emit, "a"),
      emit("request.opened", { requestId: "r", kind: "permission", heuristic: true }, of(2)),
    ];
    const shown = setup([project(events)]);
    expect(shown.say()?.line).toBe("Possibly needs you · Permission needed · Input unknown");
    shown.settings.set("strictAttribution", true);
    expect(shown.say()?.line).toBe("Unknown");
  });

  it("does not bring an earlier call back after a request closed", () => {
    const emit = eventLog("p");
    const events = [
      ...agent(emit, "a"),
      edit(emit, 1, "t", "/synthetic/a/layer.ts"),
      emit("tool_call.finished", { toolCallId: "t", phase: "succeeded" }, of(2)),
    ];
    expect(setup([project(events)]).say()?.line).toBe("Edited layer.ts");
    const asked = [
      ...events,
      emit("request.opened", { requestId: "r", kind: "permission" }, of(3)),
      emit("request.expired", { requestId: "r" }, { ...of(4), sourceId: "taskville:bridge" }),
    ];
    expect(setup([project(asked)]).say()?.line).not.toMatch(/Edited/);
  });

  it("says why a turn failed where the events are kept", () => {
    const emit = eventLog("p");
    const events = [
      ...agent(emit, "a"),
      emit(
        "session.turn_failed",
        { reason: { text: "interrupted", masked: false, truncated: false } },
        of(2),
      ),
    ];
    expect(setup([project(events)]).say()?.line).toBe("Turn failed · interrupted");
    expect(setup([project(events, { events: [] })]).say()?.line).toBe("Turn failed");
  });
});

describe("quick calls", () => {
  const emit = eventLog("p");
  const base = [...agent(emit, "a")];
  const first = [...base, edit(emit, 1, "t", "/synthetic/a/one.ts")];
  const second = [...first, edit(emit, 2, "u", "/synthetic/a/two.ts")];
  const third = [...second, edit(emit, 3, "v", "/synthetic/a/three.ts")];

  it("paints at most every 650 ms, with one timer for the latest words", () => {
    const shown = setup([project(first)]);
    expect(shown.say()?.line).toBe("Editing one.ts");
    vi.advanceTimersByTime(5);
    shown.show([project(second)]);
    expect(shown.say()?.line).toBe("Editing one.ts");
    shown.show([project(third)]);
    expect(shown.say()?.line).toBe("Editing one.ts");
    expect(vi.getTimerCount()).toBe(1);
    vi.advanceTimersByTime(645);
    expect(shown.repaint).toHaveBeenCalledTimes(1);
    expect(shown.say()?.line).toBe("Editing three.ts");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("runs nothing while nothing changes", () => {
    const shown = setup([project(first)]);
    const said = shown.say();
    vi.advanceTimersByTime(10_000);
    expect(shown.say()).toBe(said);
    expect(vi.getTimerCount()).toBe(0);
    expect(shown.repaint).not.toHaveBeenCalled();
  });

  it("clears its timer when disposed", () => {
    const shown = setup([project(first)]);
    shown.say();
    shown.show([project(second)]);
    shown.say();
    shown.painter.dispose();
    expect(vi.getTimerCount()).toBe(0);
  });
});

// M11.19: a heading does not work a name out again. It reads what the card says, so the sign that
// tells namesakes apart is one in the panel, the crew, the review card and the city.
describe("a heading and a card carry the same sign", () => {
  const scoped = (held: DescribedProject): DescribedProject => ({
    ...held,
    labelId: (id) => `${held.projectId}/${id}`,
  });

  /** Holds for everyone in `projects`; returns the signs the cards gave. */
  function same(projects: readonly DescribedProject[]): string[] {
    const shown = setup(projects.map(scoped));
    const words = shown.painter.words();
    return projects.flatMap(({ projectId, state }) =>
      Object.values(state.agents).map((one) => {
        const card = words.of(`${projectId}/${one.id}`)?.name ?? "";
        const identity = identityOnPage(projectId, one.id);
        const sign = card.slice(identity?.name.length ?? 0);
        const plain = one.displayName?.trim() || "Unknown";
        const expected = identity?.name === "Unknown" ? card : `${plain}${sign}`;
        const at = `${projectId}/${one.id} as ${card}`;
        expect(headingName(state, one.id, false, plain, "browser"), at).toBe(expected);
        expect(familyName(state, one.id, false, plain, "browser"), at).toBe(expected);
        return sign;
      }),
    );
  }

  it.each(["quiet", "everyday", "busy"] as const)("in the %s moment, as it goes", (name) => {
    const moment = loadMoment(name);
    for (const atMs of [0, 10_000, 30_000, 60_000]) {
      const states = moment.stateAt(atMs);
      same(
        Object.entries(states).map(([projectId, state]) => ({
          projectId,
          state,
          attention: attention(state, Date.parse(at(30))),
          events: moment.events.map((e) => e.stored).filter((e) => e.projectId === projectId),
        })),
      );
    }
  });

  it("among namesakes: a failed turn, nobody's name, and two projects", () => {
    const emit = eventLog("same");
    const far = eventLog("far");
    const started = (e: Emit, id: string, name: string | undefined, title: string) => [
      e(
        "agent.registered",
        {
          sourceAgentId: id,
          displayName: name ?? " ",
          role: "main",
          kind: "session",
        },
        of(0, id),
      ),
      e("session.started", { workingDirectory: "/synthetic/one", title }, of(0, id)),
    ];
    const events = [
      ...started(emit, "a", "Ada", "Kites"),
      ...started(emit, "b", "Ada", "Sails"),
      ...started(emit, "c", undefined, "Ropes"),
      ...started(emit, "d", undefined, "Masts"),
      // Why the turn failed is quoted, so no title stands beside it.
      emit(
        "session.turn_failed",
        { reason: { text: "“interrupted”", masked: false, truncated: false } },
        of(2),
      ),
    ];
    const signs = same([
      project(events, { projectId: "same" }),
      project(started(far, "e", "Ada", "Oars"), { projectId: "far" }),
    ]);
    expect(signs.filter((sign) => sign !== "")).toHaveLength(5);
  });
});

describe("what History calls two the recording names the same", () => {
  // Breaks if a sign given out for the recording is one somebody else's card already carries.
  it("gives no sign that another in the recording already carries", () => {
    const emit = eventLog("sign-lab");
    // The signs of these two end alike.
    const [elder, twin, other] = ["twin-201", "twin-490", "twin-other"];
    const joins = (id: string, displayName: string, seconds: number) =>
      emit(
        "agent.registered",
        { sourceAgentId: id, displayName, role: "main", kind: "session" },
        of(seconds, id),
      );
    const state = [
      joins(elder, "elder", 0),
      joins(twin, "twin", 1),
      joins(other, "twin", 2),
    ].reduce(reduce, initialState("sign-lab"));
    identifyOnPage(plainAgents(state), "UTC");

    const recorded: Recorded[] = [elder, twin].map((id, n) => ({
      id,
      name: "twin",
      kind: "session",
      firstSeenAt: at(n),
    }));
    const identities = identitiesOf("sign-lab", recorded);
    const apart = apartByRecordedName("sign-lab", recorded);
    const said = recorded.map((one, i) =>
      recordedName(
        "sign-lab",
        one.id,
        identities[i] as (typeof identities)[number],
        apart[i] as (typeof apart)[number],
        one.name,
        "browser",
      ),
    );
    for (const name of said) expect(name).toMatch(/^twin #\w+$/u);
    expect(new Set(said).size).toBe(2);
  });
});

// M11.30 (#621): what the labels, the list and a screen reader say comes from here. Whose
// teammate somebody is follows the agent panel's family rule: recorded, never guessed.
describe("whose teammate somebody is", () => {
  const emit = eventLog("p");
  const member = (id: string, kind: "lead" | "teammate", name: string, teamId?: string) =>
    emit(
      "agent.registered",
      {
        sourceAgentId: id,
        displayName: name,
        role: "main",
        kind,
        ...(teamId === undefined ? {} : { teamId }),
      },
      of(0, id),
    );
  const team = (teamId: string, leadAgentId: string) =>
    emit("team.started", { teamId, leadAgentId }, of(1, leadAgentId));
  const said = (events: Parameters<typeof project>[0]) => setup([project(events)]).say("b")?.parent;

  it("is the lead of the recorded team", () => {
    expect(
      said([
        member("a", "lead", "Lin", "t1"),
        member("c", "lead", "Cy", "t1"),
        team("t1", "c"),
        member("b", "teammate", "Bo", "t1"),
      ]),
    ).toBe("Teammate of Cy");
  });

  it("else the registered lead of the same team", () => {
    expect(said([member("a", "lead", "Lin", "t1"), member("b", "teammate", "Bo", "t1")])).toBe(
      "Teammate of Lin",
    );
  });

  it("is nobody where none is recorded", () => {
    const bo = (teamId?: string) => member("b", "teammate", "Bo", teamId);
    expect(said([bo()])).toBe("Teammate");
    expect(said([bo("t1")])).toBe("Teammate");
    const gone = emit("team.started", { teamId: "t1", leadAgentId: "gone" }, of(1, "b"));
    expect(said([gone, bo("t1")])).toBe("Teammate");
    expect(said([bo("t1"), team("t1", "b")])).toBe("Teammate");
  });
});
