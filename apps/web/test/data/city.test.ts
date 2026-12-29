import { describe, expect, it } from "vitest";
import { replay } from "../../../../packages/domain/src/reducer/index.ts";
import type { StoredEnvelope } from "../../../../packages/protocol/src/index.ts";
import { createCityStore, selectScopedAgents, selectScopedRequests } from "../../src/data/city.ts";
import { at, eventLog, NOW, register } from "./fake-city-engine.ts";

function load(
  store: ReturnType<typeof createCityStore>,
  projectId: string,
  events: readonly StoredEnvelope[],
) {
  store.getState().addProject(projectId, `Project ${projectId}`, false);
  store.getState().loadProject(projectId, {
    state: replay(projectId, events),
    observedAt: at(30),
    recent: { status: "complete", events },
  });
  store.getState().setProjectConnection(projectId, "live");
}

const view = (store: ReturnType<typeof createCityStore>, projectId: string) => {
  const found = store.getState().projects.get(projectId);
  if (found === undefined) throw new Error(`no view of ${projectId}`);
  return found;
};

/** Two projects whose agents and requests share their IDs. */
function twoProjects(now = () => NOW) {
  const store = createCityStore({ now });
  const a = eventLog("pa");
  const b = eventLog("pb");
  const events = (emit: typeof a) => [
    register(emit, "shared"),
    emit("session.started", {}, { agentId: "shared", sessionId: "s1" }),
    emit(
      "tool_call.started",
      { toolCallId: "t1", toolName: "Read" },
      { agentId: "shared", sessionId: "s1" },
    ),
    emit("request.opened", { requestId: "r1", kind: "input" }, { agentId: "shared" }),
  ];
  load(store, "pa", events(a));
  load(store, "pb", events(b));
  return { store, a, b };
}

describe("the city store", () => {
  it("marks an agent closed only when every session it owns has ended", () => {
    const emit = eventLog("p");
    const main = { agentId: "a", sessionId: "s1" };
    const events = [
      register(emit, "a"),
      emit("session.started", {}, main),
      emit("session.started", {}, { agentId: "a", sessionId: "s2" }),
      emit(
        "agent.registered",
        { sourceAgentId: "h", displayName: "h", role: "explore", kind: "subagent" },
        { agentId: "h" },
      ),
      emit("activity.started", { activity: "testing" }, { agentId: "h", sessionId: "s1" }),
    ];
    const store = createCityStore({ now: () => NOW });
    store.getState().addProject("p", "P", false);
    load(store, "p", events);
    const closed = () =>
      selectScopedAgents(store.getState()).map((agent) => [agent.agentId, agent.closed ?? false]);
    const held = selectScopedAgents(store.getState());
    store.getState().applyEvent("p", emit("session.ended", {}, main), { live: true });
    expect(closed()).toEqual([
      ["a", false],
      ["h", false],
    ]);
    store.getState().applyEvent("p", emit("session.ended", {}, { agentId: "a", sessionId: "s2" }), {
      live: true,
    });
    expect(closed()).toEqual([
      ["a", true],
      ["h", false],
    ]);
    expect(selectScopedAgents(store.getState())[1]).toBe(held[1]);
  });

  it("starts connecting with nothing", () => {
    const state = createCityStore().getState();
    expect(state).toMatchObject({ mode: "connecting", connection: "connecting", error: null });
    expect(state.projects.size).toBe(0);
    expect(state.partial).toBe(false);
    expect(selectScopedAgents(state)).toEqual([]);
    expect(selectScopedRequests(state)).toEqual([]);
  });

  it("gives an agent named like an object's own members nothing it does not have", () => {
    const store = createCityStore({ now: () => NOW });
    const events = [register(eventLog("pa"), "constructor")];
    store.getState().addProject("pa", "Project pa", false);
    store.getState().loadProject("pa", {
      state: { ...replay("pa", events), activity: {} },
      observedAt: at(30),
      recent: { status: "complete", events },
    });
    const [agent] = selectScopedAgents(store.getState());
    expect(agent?.agentId).toBe("constructor");
    expect(agent).not.toHaveProperty("activity");
    expect(agent).not.toHaveProperty("session");
  });

  it("is partial while any listed project is not live", () => {
    const { store } = twoProjects();
    expect(store.getState().partial).toBe(false);
    store.getState().addProject("pc", "Project pc", false);
    expect(store.getState().partial).toBe(true);
    expect(view(store, "pc")).toMatchObject({ connection: "loading", state: null, cursor: 0 });
    store.getState().removeProject("pc");
    expect(store.getState().partial).toBe(false);
    store.getState().setProjectConnection("pa", "stale");
    expect(store.getState().partial).toBe(true);
  });

  it("keys agents and requests by project and original ID", () => {
    const { store } = twoProjects();
    const agents = selectScopedAgents(store.getState());
    expect(agents.map((a) => [a.key, a.projectId, a.agentId])).toEqual([
      ['["pa","shared"]', "pa", "shared"],
      ['["pb","shared"]', "pb", "shared"],
    ]);
    expect(agents[0]?.session?.id).toBe("s1");
    expect(agents[0]?.activity?.sessionId).toBe("s1");
    expect(agents[0]?.tools.map((t) => t.id)).toEqual(["t1"]);
    expect(agents[0]?.requests.map((r) => r.id)).toEqual(["r1"]);
    expect(selectScopedRequests(store.getState()).map((r) => [r.key, r.requestId])).toEqual([
      ['["pa","r1"]', "r1"],
      ['["pb","r1"]', "r1"],
    ]);
    expect(view(store, "pa").attention.map((r) => r.kind)).toEqual(["input"]);
  });

  it("keeps the other project's references when one project has an event", () => {
    const { store, b } = twoProjects();
    const before = store.getState();
    const [agentA] = selectScopedAgents(before);
    const [requestA] = selectScopedRequests(before);
    const viewA = view(store, "pa");

    store
      .getState()
      .applyEvent(
        "pb",
        b("request.expired", { requestId: "r1" }, { sourceId: "taskville:bridge" }),
        {
          live: true,
        },
      );

    expect(view(store, "pa")).toBe(viewA);
    expect(selectScopedAgents(store.getState())[0]).toBe(agentA);
    expect(selectScopedRequests(store.getState())).toEqual([requestA]);
    expect(selectScopedRequests(store.getState())[0]).toBe(requestA);
    expect(selectScopedAgents(store.getState())[1]?.requests).toEqual([]);
  });

  it("keeps the arrays themselves when only a connection changes", () => {
    const { store } = twoProjects();
    const before = store.getState();
    store.getState().setProjectConnection("pa", "stale");
    expect(selectScopedAgents(store.getState())).toBe(selectScopedAgents(before));
    expect(selectScopedRequests(store.getState())).toBe(selectScopedRequests(before));
  });

  it("applies an event once to state, tail, position and time, then tells listeners", () => {
    const { store, a } = twoProjects();
    const seen: [string, number, boolean][] = [];
    store.onEvent(() => {
      throw new Error("a broken listener");
    });
    const off = store.onEvent((projectId, event, { live }) => {
      expect(view(store, projectId).cursor).toBe(event.ingestSequence);
      seen.push([projectId, event.ingestSequence, live]);
    });
    const event = a("agent.connected", {}, { agentId: "shared", at: 12 });
    store.getState().applyEvent("pa", event, { live: false });
    expect(view(store, "pa")).toMatchObject({ cursor: 5, observedAt: at(12) });
    expect(view(store, "pa").recent.events.at(-1)).toBe(event);
    off();
    store.getState().applyEvent("pa", a("agent.connected", {}, { agentId: "shared" }), {
      live: true,
    });
    expect(seen).toEqual([["pa", 5, false]]);
  });

  it("tells nobody of an event for a project that is not listed", () => {
    const { store, a } = twoProjects();
    let calls = 0;
    store.onEvent(() => {
      calls += 1;
    });
    store.getState().removeProject("pa");
    const event = a("agent.connected", {}, { agentId: "shared" });
    store.getState().applyEvent("pa", event, { live: true });
    expect(calls).toBe(0);
  });

  it("keeps at most 200 events of a tail, which is then clipped", () => {
    const store = createCityStore({ now: () => NOW });
    const emit = eventLog("pa");
    load(store, "pa", [register(emit, "a1")]);
    for (let i = 0; i < 200; i += 1) {
      store.getState().applyEvent("pa", emit("agent.connected", {}, { agentId: "a1" }), {
        live: true,
      });
    }
    const { recent } = view(store, "pa");
    expect(recent.status).toBe("clipped");
    expect(recent.events).toHaveLength(200);
    expect(recent.events[0]?.ingestSequence).toBe(2);
  });

  it("finds silence on refresh, but never for a stale project", () => {
    let now = NOW;
    const store = createCityStore({ now: () => now });
    const emit = eventLog("pa");
    load(store, "pa", [register(emit, "a1"), emit("agent.connected", {}, { agentId: "a1" })]);
    const quiet = view(store, "pa");
    store.getState().refreshAttention();
    expect(view(store, "pa")).toBe(quiet);

    now += 11 * 60_000;
    store.getState().refreshAttention();
    expect(view(store, "pa").attention.map((r) => r.kind)).toEqual(["silent"]);
    store.getState().setProjectConnection("pa", "stale");
    expect(view(store, "pa").attention).toEqual([]);
    store.getState().refreshAttention();
    expect(view(store, "pa").attention).toEqual([]);
  });

  it("forgets everything on clear", () => {
    const { store } = twoProjects();
    store.getState().setStream({ mode: "city", connection: "live" });
    store.getState().clear();
    expect(store.getState()).toMatchObject({ mode: "connecting", connection: "connecting" });
    expect(store.getState().projects.size).toBe(0);
    expect(selectScopedAgents(store.getState())).toEqual([]);
    expect(selectScopedRequests(store.getState())).toEqual([]);
  });
});

// M11.45: while a project is not live, nobody knows whether its agents still wait, so their waits
// stop at the time kept here, one for each project.
describe("until when a project was last known to be up to date", () => {
  const known = (store: ReturnType<typeof createCityStore>) =>
    ["pa", "pb"].map((id) => view(store, id).knownAt);

  it("is now, and so not kept, while the project is live", () => {
    const { store } = twoProjects();
    expect(known(store)).toEqual([undefined, undefined]);
  });

  it("is when the project fell behind, and no other project's", () => {
    let clock = NOW;
    const { store } = twoProjects(() => clock);
    clock = NOW + 10_000;
    store.getState().setProjectConnection("pa", "stale");
    clock = NOW + 20_000;
    store.getState().setProjectConnection("pa", "failed", "bad_response");
    expect(known(store)).toEqual([NOW + 10_000, undefined]);
    store.getState().setProjectConnection("pa", "live");
    expect(known(store)).toEqual([undefined, undefined]);
  });

  it("is no later than the engine was last heard, once it goes silent", () => {
    let clock = NOW;
    const { store } = twoProjects(() => clock);
    clock = NOW + 10_000;
    store.getState().setProjectConnection("pa", "stale");
    clock = NOW + 60_000;
    for (const id of ["pa", "pb"]) {
      store.getState().setProjectConnection(id, "stale", undefined, NOW + 30_000);
    }
    // The one that was behind already keeps its earlier time.
    expect(known(store)).toEqual([NOW + 10_000, NOW + 30_000]);
    // Fallen behind after the last word, it is known only to that word.
    store.getState().setProjectConnection("pa", "live");
    store.getState().setProjectConnection("pa", "stale");
    store.getState().setProjectConnection("pa", "stale", undefined, NOW + 30_000);
    expect(known(store)).toEqual([NOW + 30_000, NOW + 30_000]);
  });
});

// M11.45: a snapshot put in place while the project is not live says how things were until then.
describe("until when a snapshot read while not live is known", () => {
  function behind(clock: () => number) {
    const store = createCityStore({ now: clock });
    const emit = eventLog("pa");
    const registered = register(emit, "a1");
    const asked = emit(
      "request.opened",
      { requestId: "r1", kind: "input" },
      { agentId: "a1", at: 40 },
    );
    const read = (events: readonly StoredEnvelope[]) =>
      store.getState().loadProject("pa", {
        state: replay("pa", events),
        observedAt: at(30),
        recent: { status: "complete", events },
      });
    store.getState().addProject("pa", "Project pa", false);
    return { store, read, first: [registered], second: [registered, asked] };
  }

  it("is the time of its first one", () => {
    const { store, read, first } = behind(() => NOW);
    read(first);
    expect(view(store, "pa")).toMatchObject({ connection: "loading", knownAt: NOW });
    // Falling behind after it takes nothing from that.
    store.getState().setProjectConnection("pa", "stale");
    expect(view(store, "pa").knownAt).toBe(NOW);
  });

  it("moves on with a newer one, and is gone once the project is live", () => {
    let clock = NOW;
    const { store, read, first, second } = behind(() => clock);
    read(first);
    store.getState().setProjectConnection("pa", "live");
    clock = Date.parse(at(35));
    store.getState().setProjectConnection("pa", "stale");
    clock = Date.parse(at(70));
    read(second);
    const known = view(store, "pa").knownAt;
    expect(known).toBe(clock);
    // Opened while the project was behind, and known to have waited until the snapshot.
    const opened = view(store, "pa").state?.requests.r1?.openedAt as string;
    expect(Number(known) - Date.parse(opened)).toBe(30_000);
    store.getState().setProjectConnection("pa", "live");
    expect(view(store, "pa").knownAt).toBeUndefined();
    // A live project's snapshot leaves none behind.
    read(second);
    expect(view(store, "pa").knownAt).toBeUndefined();
  });
});
