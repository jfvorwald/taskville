import { describe, expect, it, vi } from "vitest";
import { BRIDGE_SOURCE_ID } from "../../../../../packages/domain/src/reducer/attention/index.ts";
import type { MovementLabel } from "../../../src/city/movement/labels.ts";
import {
  initialState,
  type PendingRequest,
  type ProjectState,
  reduce,
} from "../../../src/data/domain.ts";
import { identify } from "../../../src/data/identity.ts";
import { countKey } from "../../../src/overlays/miniature/counts.tsx";
import {
  createCardModel,
  type ModelInput,
  refsOf,
  requestRef,
} from "../../../src/overlays/miniature/model.ts";
import { createSettingsStore } from "../../../src/overlays/settings/store.ts";
import { createAgentWords, type DescribedProject } from "../../../src/wiring/agentWords.ts";
import { at, eventLog, register } from "../../data/fake-city-engine.ts";

// M11.18: what the cards say. The cards are drawn again on every step of a walk and every move
// of the camera, so they are built only when what they say can have changed.

vi.mock("../../../src/data/identity.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../src/data/identity.ts")>();
  return { ...actual, identify: vi.fn(actual.identify) };
});

const project = (...ids: string[]): DescribedProject => {
  const emit = eventLog("p");
  const state = ids.map((id) => register(emit, id)).reduce(reduce, initialState("p"));
  return { projectId: "p", name: "Kite Fen", state, attention: [] };
};

const rows: readonly MovementLabel[] = [
  { id: "a", name: "a", status: "Unknown", onTheWay: false, state: "idle", urgent: false },
];

const input = (over: Partial<ModelInput> = {}): ModelInput => ({
  rows,
  projects: [],
  selectedId: null,
  privacy: false,
  strict: false,
  history: false,
  surface: "browser",
  paired: true,
  connectionOf: () => "live",
  now: Date.parse(at(30)),
  timeZone: "UTC",
  ...over,
});

describe("createCardModel", () => {
  it("builds the cards again only when what they say can have changed", () => {
    const cards = createCardModel();
    const first = project("a");
    const projects = [first];
    const now = Date.parse(at(30));
    const made = cards(input({ projects }));
    expect(made[0]).toMatchObject({ name: "a", project: "Kite Fen", action: "Unknown" });

    // A step of a walk: the same rows and the same projects, a moment later.
    expect(cards(input({ projects: [first], now: now + 50 }))).toBe(made);
    // Seconds pass with nothing held and nothing new: the words say no time of their own.
    expect(cards(input({ projects, now: now + 1_000 }))).toBe(made);
    // Later they may, as how long somebody has been quiet.
    expect(cards(input({ projects, now: now + 10_000 }))).not.toBe(made);
    // Nobody came or went, so nobody was told apart again.
    expect(vi.mocked(identify)).toHaveBeenCalledTimes(1);

    const renamed = cards(
      input({ projects, rows: [{ ...(rows[0] as MovementLabel), status: "Editing" }] }),
    );
    expect(renamed[0]?.action).toBe("Editing");
    const hidden = cards(input({ projects, privacy: true }));
    expect(hidden[0]?.project).not.toBe("Kite Fen");

    cards(input({ projects: [project("a", "b")] }));
    expect(vi.mocked(identify)).toHaveBeenCalledTimes(2);
  });
});

// M11.50: a card cuts the name before what tells it apart, so it has to know where that begins.
describe("the sign that tells a card's name apart", () => {
  const emit = eventLog("p");
  const session = (id: string, folder: string) => [
    register(emit, id),
    emit("session.started", { workingDirectory: `/w/${folder}` }, { agentId: id, sessionId: id }),
  ];
  const state = [...session("a", "red integration"), ...session("b", "blue integration")]
    .map((e) =>
      e.type === "agent.registered" ? { ...e, payload: { ...e.payload, displayName: "Ada" } } : e,
    )
    .reduce(reduce, initialState("p"));
  const projects = [{ projectId: "p", name: "Kite Fen", state, attention: [] }];
  const card = (name: string) =>
    createCardModel()(input({ projects, rows: [{ ...(rows[0] as MovementLabel), name }] }))[0];

  it("is the whole folder, without the time that stands apart", () => {
    expect(card("Ada red integration")).toMatchObject({ sign: "red integration" });
    expect(card("Ada red integration 11:55")).toMatchObject({
      name: "Ada red integration",
      sign: "red integration",
      time: "11:55",
    });
  });

  it("is absent where the name is not followed by one", () => {
    for (const name of ["Ada", "Session 3", "Adam red integration"]) {
      expect(card(name)?.sign, name).toBeUndefined();
    }
  });
});

describe("what a request card offers (the review card's own rules)", () => {
  /** One agent with one open request, as a source told it. */
  const asking = (request: Record<string, unknown>, sourceId = "claude-code"): DescribedProject => {
    const emit = eventLog("p");
    const state = [
      register(emit, "a"),
      emit("session.started", {}, { agentId: "a", sessionId: "s1" }),
      emit(
        "request.opened",
        { requestId: "r1", kind: "permission", toolName: "Bash", ...request },
        { agentId: "a", sessionId: "s1", sourceId: BRIDGE_SOURCE_ID },
      ),
    ].reduce(reduce, initialState("p"));
    const agents = { ...state.agents };
    const held = agents.a;
    if (held !== undefined) agents.a = { ...held, sourceId };
    return { projectId: "p", name: "Kite Fen", state: { ...state, agents }, attention: [] };
  };
  const offer = (project: DescribedProject, over: Partial<ModelInput> = {}) =>
    createCardModel()(input({ projects: [project], ...over }))[0]?.request?.offer;

  it("invites a review only where the viewer could answer", () => {
    const project = asking({});
    expect(offer(project)).toBe("Review here · Open session");
    expect(offer(project, { paired: false })).toBeUndefined();
    for (const connection of ["connecting", "stale", "failed"] as const) {
      expect(offer(project, { connectionOf: () => connection })).toBeUndefined();
    }
    expect(offer(project, { privacy: true })).toBeUndefined();
    expect(offer(project, { history: true })).toBeUndefined();
  });

  it("asks each project's own connection", () => {
    const seen: string[] = [];
    offer(asking({}), {
      connectionOf: (projectId) => {
        seen.push(projectId);
        return "live";
      },
    });
    expect(seen).toContain("p");
  });

  it("follows a connection that drops while nothing else changes", () => {
    const cards = createCardModel();
    const projects = [asking({})];
    const made = cards(input({ projects }));
    const offline = cards(input({ projects, connectionOf: () => "stale" }));
    expect(made[0]?.request?.offer).toBeDefined();
    expect(offline[0]?.request?.offer).toBeUndefined();
  });

  it("sends the viewer to the session where this page cannot answer", () => {
    expect(offer(asking({ toolName: "ExitPlanMode" }))).toBe("Open session only");
    expect(offer(asking({ kind: "input" }))).toBe("Open session only");
    expect(offer(asking({ kind: "input" }, "codex"))).toBe("Answer in terminal");
  });
});

describe("the lines under a card's sentence", () => {
  /** One agent whose running call is `tool`, after the user asked `asked`. */
  const running = (toolName: string, detail: Record<string, unknown>, asked?: string) => {
    const emit = eventLog("p");
    const ids = { agentId: "a", sessionId: "s1" };
    const state = [
      register(emit, "a"),
      emit("session.started", {}, ids),
      ...(asked === undefined
        ? []
        : [emit("session.prompt_submitted", { promptLine: asked }, ids)]),
      emit("tool_call.started", { toolCallId: "t1", toolName, ...detail }, ids),
    ].reduce(reduce, initialState("p"));
    return { projectId: "p", name: "Kite Fen", state, attention: [] };
  };
  /** The row as the city's words would paint it for that project. */
  const rowOf = (project: DescribedProject): MovementLabel => {
    const words = createAgentWords({
      read: () => [project],
      now: () => Date.parse(at(30)),
      repaint: () => {},
      surface: "browser",
      settings: createSettingsStore(null),
      timeZone: "UTC",
    });
    const described = words.words().of("a");
    words.dispose();
    const { line = "", context } = described ?? {};
    const status = context === undefined ? line : `${line} · ${context}`;
    return { ...(rows[0] as MovementLabel), status };
  };

  it("waits for the row to repaint before it changes what is under it", () => {
    const tests = running("Bash", { summary: "pnpm test -- tide" });
    const edit = running("Edit", { filePaths: ["/synthetic/reef.ts"] });
    const cards = createCardModel();
    const now = Date.parse(at(30));
    const first = cards(input({ projects: [tests], rows: [rowOf(tests)], now }));
    expect(first[0]?.second.join(" ")).toContain("pnpm test -- tide");
    // The news has arrived; the row still says what it did.
    const held = cards(input({ projects: [edit], rows: [rowOf(tests)], now: now + 1_000 }));
    expect(held[0]?.action).toBe(first[0]?.action);
    expect(held[0]?.second).toEqual(first[0]?.second);
    const painted = cards(input({ projects: [edit], rows: [rowOf(edit)], now: now + 1_300 }));
    expect(painted[0]?.second).toEqual([]);
  });

  it("changes the command under one sentence no faster than the sentence itself", () => {
    const tide = running("Bash", { summary: "pnpm test -- tide" });
    const reef = running("Bash", { summary: "pnpm test -- reef" });
    expect(rowOf(reef)).toEqual(rowOf(tide));
    const cards = createCardModel();
    const now = Date.parse(at(30));
    cards(input({ projects: [tide], rows: [rowOf(tide)], now: now + 900 }));
    // The next call, a tenth of a second later, in another second on the clock.
    const soon = cards(input({ projects: [reef], rows: [rowOf(tide)], now: now + 1_000 }));
    expect(soon[0]?.second.join(" ")).toContain("tide");
    const later = cards(input({ projects: [reef], rows: [rowOf(tide)], now: now + 2_000 }));
    expect(later[0]?.second.join(" ")).toContain("reef");
  });

  it("holds at most one quoted line", () => {
    const project = running("Bash", { summary: "pnpm test -- tide" }, "Settle the tide tables");
    const [card] = createCardModel()(input({ projects: [project], rows: [rowOf(project)] }));
    const quoted = [card?.name ?? "", card?.action ?? "", ...(card?.second ?? [])].filter((line) =>
      line.includes("“"),
    );
    expect(quoted).toHaveLength(1);
  });
});

describe("the sentence of a request card", () => {
  const asking = (payload: Record<string, unknown>) => {
    const emit = eventLog("p");
    const ids = { agentId: "a", sessionId: "s1" };
    const state = [
      register(emit, "a"),
      emit("session.started", {}, ids),
      emit(
        "request.opened",
        { requestId: "r1", kind: "permission", toolName: "Bash", ...payload },
        { ...ids, sourceId: BRIDGE_SOURCE_ID },
      ),
    ].reduce(reduce, initialState("p"));
    return { projectId: "p", name: "Kite Fen", state, attention: [] };
  };
  const run = { inputPreview: JSON.stringify({ command: "pnpm test -- canopy" }) };
  const card = (project: DescribedProject, status: string) =>
    createCardModel()(
      input({ projects: [project], rows: [{ ...(rows[0] as MovementLabel), status }] }),
    )[0];

  it("shows a known input, and keeps the need for those who listen", () => {
    const made = card(asking(run), "Permission needed · Run “pnpm test -- canopy”");
    expect(made).toMatchObject({
      need: "Permission needed",
      action: "Run “pnpm test -- canopy”",
      second: [],
    });
  });

  it("sets the walk of one who asks under the input", () => {
    const made = card(
      asking(run),
      "Toward Test Lab · Permission needed · Run “pnpm test -- canopy”",
    );
    expect(made).toMatchObject({
      action: "Run “pnpm test -- canopy”",
      second: ["Toward Test Lab"],
    });
  });

  it("says the need where the input is unknown", () => {
    const made = card(asking({}), "Permission needed · Input unknown");
    expect(made?.action).toBe("Permission needed · Input unknown");
    expect(made).not.toHaveProperty("need");
  });
});

describe("the keys cards are laid out by", () => {
  it("never mistakes an agent for a request or a count, whatever ID a source gave it", () => {
    const emit = eventLog("p");
    // IDs a source may well send: the count's own key, and a request's.
    const ids = ["count:archives", JSON.stringify(["p", "r1"]), "a"];
    const state = [
      ...ids.map((id) => register(emit, id)),
      emit("session.started", {}, { agentId: "a", sessionId: "s1" }),
      emit(
        "request.opened",
        { requestId: "r1", kind: "permission", toolName: "Bash" },
        { agentId: "a", sessionId: "s1", sourceId: BRIDGE_SOURCE_ID },
      ),
    ].reduce(reduce, initialState("p"));
    const cards = createCardModel()(
      input({
        projects: [{ projectId: "p", name: "Kite Fen", state, attention: [] }],
        rows: ids.map((id) => ({ ...(rows[0] as MovementLabel), id, name: id })),
      }),
    );
    const keys = cards.map((card) => card.key);
    expect(cards).toHaveLength(3);
    expect(
      new Set([...keys, countKey({ area: "archives", count: 2, ids: [], x: 0, y: 0, z: 0 })]).size,
    ).toBe(4);
  });
});

describe("the numbers on the requests", () => {
  /** A project whose one agent asked for each of `asked` in turn; `closed` were since answered. */
  const asking = (projectId: string, asked: string[], closed: string[] = []): DescribedProject => {
    const emit = eventLog(projectId);
    const agentId = `${projectId}-agent`;
    const from = { agentId, sessionId: "s1", sourceId: BRIDGE_SOURCE_ID };
    const state = [
      register(emit, agentId),
      emit("session.started", {}, { agentId, sessionId: "s1" }),
      ...asked.map((requestId, i) =>
        emit(
          "request.opened",
          { requestId, kind: "permission", toolName: "Bash" },
          { ...from, at: i + 1 },
        ),
      ),
      ...closed.map((requestId) =>
        emit(
          "request.resolved",
          { requestId, resolution: "answered_elsewhere" },
          { ...from, at: 20 },
        ),
      ),
    ].reduce(reduce, initialState(projectId));
    return { projectId, name: projectId, state, attention: [] };
  };

  /** The numbered requests of one view after another, over the one model. */
  const views = () => {
    const cards = createCardModel();
    return (...projects: DescribedProject[]) =>
      cards(
        input({
          projects,
          rows: projects.map(({ projectId }) => ({
            ...(rows[0] as MovementLabel),
            id: `${projectId}-agent`,
          })),
        }),
      )
        .flatMap(({ request }) =>
          request === undefined ? [] : [`${request.number} ${request.id}`],
        )
        .sort();
  };

  it("stays on an open request while another project is shown, and is never shown twice", () => {
    const see = views();
    expect(see(asking("p", ["r1", "r2"]))).toEqual(["1 r1", "2 r2"]);
    const p = asking("p", ["r1", "r2"], ["r1"]);
    expect(see(p)).toEqual(["2 r2"]);
    // Another project's view says nothing of p's requests.
    const q = asking("q", ["s1"]);
    expect(see(q)).toEqual(["1 s1"]);
    expect(see(p)).toEqual(["2 r2"]);
    expect(see(p, q)).toEqual(["1 s1", "2 r2"]);
  });

  it("is freed when its own project shows the request closed", () => {
    const see = views();
    expect(see(asking("p", ["r1", "r2"]))).toEqual(["1 r1", "2 r2"]);
    expect(see(asking("q", ["s1"]))).toEqual(["3 s1"]);
    expect(see(asking("p", ["r1", "r2"], ["r1", "r2"]))).toEqual([]);
    expect(see(asking("p", ["r1", "r2", "r3"], ["r1", "r2"]))).toEqual(["1 r3"]);
  });
});

describe("what a request is found by", () => {
  const view = (projectId: string, state: ProjectState) =>
    createCardModel()(
      input({
        projects: [{ projectId, name: projectId, state, attention: [] }],
        rows: [{ ...(rows[0] as MovementLabel), id: "a" }],
      }),
    );
  const asked = (projectId: string, ...ids: string[]) => {
    const emit = eventLog(projectId);
    const from = { agentId: "a", sessionId: "s1", sourceId: BRIDGE_SOURCE_ID };
    return [
      register(emit, "a"),
      emit("session.started", {}, { agentId: "a", sessionId: "s1" }),
      ...ids.map((requestId, i) =>
        emit(
          "request.opened",
          { requestId, kind: "permission", toolName: "Bash" },
          { ...from, at: i + 1 },
        ),
      ),
    ].reduce(reduce, initialState(projectId));
  };

  it("is its project and ID, as one word whatever they hold", () => {
    const refs = (projectId: string) => refsOf(view(projectId, asked(projectId, 'r 1"', "r2")));
    expect(refs("p").split(" ")).toEqual([requestRef("p", 'r 1"'), requestRef("p", "r2")]);
    expect(refs("q")).not.toContain(requestRef("p", "r2"));
  });

  it("is also what the shown state merged into it, for as long as it does", () => {
    const apart = asked("p", "notice", "hold");
    const { notice: _, hold } = apart.requests;
    const merged = {
      ...apart,
      requests: { hold: { ...(hold as PendingRequest), mergedRequestIds: ["notice"] } },
    };
    const cards = view("p", merged);
    expect(cards).toHaveLength(1);
    expect(cards[0]?.request?.refs.split(" ")).toEqual([
      requestRef("p", "hold"),
      requestRef("p", "notice"),
    ]);
    const again = view("p", apart).find((card) => card.request?.id === "hold");
    expect(again?.request?.refs).toBe(requestRef("p", "hold"));
  });
});

describe("a numbered notice that becomes the bridge's request", () => {
  it("keeps its number, also when it does while its project is not shown", () => {
    const emit = eventLog("p");
    // Claude Code session agents, whose notices and holds the reducer knows for one request.
    const of = (session: string) => ({ agentId: `claude-code:${session}`, sessionId: session });
    const bridged = (requestId: string, session: string, seconds: number) => ({
      ...emit(
        "request.opened",
        { requestId, kind: "permission", toolName: "Bash" },
        { ...of(session), sourceId: BRIDGE_SOURCE_ID, at: seconds },
      ),
      correlationId: `prompt-${session}`,
    });
    const notice = {
      ...emit(
        "request.opened",
        { requestId: "claude-code:request:n1", kind: "permission" },
        { ...of("b"), sourceId: "claude-code", at: 7 },
      ),
      sourceEventId: "n1:request.opened",
      correlationId: "prompt-b",
    };
    const start = (session: string) => [
      register(emit, `claude-code:${session}`),
      emit("session.started", {}, of(session)),
    ];
    const before = [...start("a"), ...start("b"), bridged("first", "a", 0), notice].reduce(
      reduce,
      initialState("p"),
    );
    const after = [
      emit(
        "request.resolved",
        { requestId: "first", resolution: "answered_elsewhere" },
        { ...of("a"), sourceId: BRIDGE_SOURCE_ID, at: 8 },
      ),
      // Its hold arrives after the notice of it.
      bridged("held", "b", 1),
    ].reduce(reduce, before);
    expect(after.requests.held?.mergedRequestIds).toContain("claude-code:request:n1");

    const cards = createCardModel();
    const see = (projectId: string, state: typeof before) =>
      cards(
        input({
          projects: [{ projectId, name: projectId, state, attention: [] }],
          rows: ["a", "b"].map((session) => ({
            ...(rows[0] as MovementLabel),
            id: `claude-code:${session}`,
          })),
        }),
      ).flatMap(({ request }) =>
        request === undefined ? [] : [`${request.number} ${request.id}`],
      );
    expect(see("p", before)).toEqual(["1 first", "2 claude-code:request:n1"]);
    expect(see("q", initialState("q"))).toEqual([]);
    expect(see("p", after)).toEqual(["2 held"]);
  });
});

describe("the numbers in a recording", () => {
  it("starts again with each project's recording, which is of that project alone", () => {
    const cards = createCardModel();
    const see = (projectId: string) => {
      const emit = eventLog(projectId);
      const agentId = `${projectId}-agent`;
      const state = [
        register(emit, agentId),
        emit("session.started", {}, { agentId, sessionId: "s1" }),
        emit(
          "request.opened",
          { requestId: `${projectId}1`, kind: "permission", toolName: "Bash" },
          { agentId, sessionId: "s1", sourceId: BRIDGE_SOURCE_ID },
        ),
      ].reduce(reduce, initialState(projectId));
      return cards(
        input({
          history: true,
          projects: [{ projectId, name: projectId, state, attention: [] }],
          rows: [{ ...(rows[0] as MovementLabel), id: agentId }],
        }),
      ).flatMap(({ request }) =>
        request === undefined ? [] : [`${request.number} ${request.id}`],
      );
    };
    expect(see("p")).toEqual(["1 p1"]);
    expect(see("q")).toEqual(["1 q1"]);
  });
});
