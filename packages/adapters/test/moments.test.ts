import { assert, describe, expect, it } from "vitest";
import { isShimSourceEventId } from "../../../apps/engine/src/sources/claude-code/route.ts";
import {
  EVERYDAY_SCORE_MS,
  EVERYDAY_WALK_FRAMES_MS,
  loadMoment,
  watchEverydayAt,
} from "../../../fixtures/moments/index.ts";

describe("synthetic moments", () => {
  it("starts populated and preserves the scored agent and request totals for each minute", () => {
    for (const [name, agentCount, requestCount] of [
      ["quiet", 1, 0],
      ["everyday", 6, 2],
      ["busy", 12, 3],
    ] as const) {
      const moment = loadMoment(name);
      expect(moment.durationMs).toBe(60_000);
      for (const atMs of [0, EVERYDAY_SCORE_MS]) {
        const agents = Object.values(moment.stateAt(atMs)).flatMap((state) =>
          Object.values(state.agents).filter((agent) => agent.finishedAt === undefined),
        );
        expect(agents).toHaveLength(agentCount);
      }
      const requests = Object.values(moment.stateAt(EVERYDAY_SCORE_MS)).flatMap((state) =>
        Object.values(state.requests).filter((request) => request.state === "open"),
      );
      expect(requests).toHaveLength(requestCount);
      expect(moment.events.every(({ atMs }) => atMs <= moment.durationMs)).toBe(true);
      expect(moment.events).toEqual(loadMoment(name).events);
    }
    expect(
      loadMoment("quiet")
        .events.filter(({ atMs }) => atMs >= 0)
        .map(({ atMs }) => atMs),
    ).toEqual([57_000, 57_000]);
  });

  it("pins the exact scored Workshop calls, permission requests, and Git change", () => {
    expect(EVERYDAY_SCORE_MS).toBe(30_000);
    const moment = loadMoment("everyday");
    const { "kite-fen": kite, "lantern-shoal": lantern } = moment.stateAt(EVERYDAY_SCORE_MS);
    assert(kite && lantern);
    const workshop = Object.values(kite.toolCalls).filter(
      (call) => call.phase === "running" && (call.toolName === "Edit" || call.toolName === "Write"),
    );
    expect(workshop).toHaveLength(2);
    expect(workshop.map((call) => call.toolName)).toEqual(["Edit", "Write"]);
    expect(workshop.map((call) => call.filePaths[0]?.split("/").at(-1))).toEqual([
      "canopy-layer.ts",
      "windward-palette.ts",
    ]);
    for (const call of workshop) {
      expect(call.filePaths[0]?.length).toBeGreaterThan(90);
      expect(kite.agents[call.agentId]?.displayName).toBe("Brindlefin");
      expect(kite.activity[call.agentId]?.activity).toBe("implementing");
      assert(call.sessionId);
      expect(kite.sessions[call.sessionId]?.workingDirectory).toBe("/synthetic/kite-fen");
    }
    expect(new Set(workshop.map((call) => call.sessionId)).size).toBe(2);

    const [held] = Object.values(kite.requests);
    const [telemetry] = Object.values(lantern.requests);
    assert(held && telemetry);
    const raw = moment.sources.find((source) => source.kind === "bridge");
    assert(raw);
    expect(raw.payload).toMatchObject({
      hook_event_name: "PermissionRequest",
      session_id: held.sessionId,
      cwd: "/synthetic/kite-fen",
      tool_name: "Bash",
      tool_input: { command: "pnpm test -- canopy", description: "Check the canopy samples" },
    });
    expect(held).toMatchObject({
      state: "open",
      answerable: true,
      toolName: "Bash",
      openedAt: "2026-01-15T12:00:24.000Z",
      inputPreview: JSON.stringify(raw.payload.tool_input),
    });
    expect(telemetry).toMatchObject({
      state: "open",
      answerable: false,
      openedAt: "2026-01-15T12:00:26.000Z",
    });
    expect(telemetry.toolName).toBeUndefined();
    expect(telemetry.inputPreview).toBeUndefined();
    expect(lantern.activity[telemetry.agentId]?.activity).toBe("unknown");

    const recent = moment.events.filter(({ atMs }) => atMs <= EVERYDAY_SCORE_MS).at(-1);
    expect(recent).toMatchObject({
      atMs: 29_000,
      stored: {
        type: "git.commit",
        projectId: "kite-fen",
        payload: { subject: "Add windward color samples" },
      },
    });
    expect(recent?.input).not.toHaveProperty("agentId");
    expect(recent?.input).not.toHaveProperty("sessionId");
  });

  it("exports the hooks and preserves the walk, guess, helper return, and failed turn", () => {
    const moment = loadMoment("everyday");
    const [walking, working, stopped] = EVERYDAY_WALK_FRAMES_MS;
    const opening = moment.stateAt(0)["kite-fen"];
    const dispatch = Object.values(opening?.activity ?? {}).find(
      (entry) => entry.activity === "dispatching",
    );
    assert(dispatch);
    const agentId = dispatch.agentId;

    for (const atMs of [walking, working]) {
      const kite = moment.stateAt(atMs)["kite-fen"];
      expect(kite?.activity[agentId]).toMatchObject({ activity: "researching", heuristic: false });
      expect(kite?.toolCalls["read-canopy-index"]?.phase).toBe("running");
      expect(kite?.requests).toEqual({});
    }
    expect(moment.stateAt(23_000)["kite-fen"]?.activity[agentId]).toMatchObject({
      activity: "testing",
      heuristic: true,
    });
    expect(moment.stateAt(23_000)["kite-fen"]?.requests).toEqual({});
    const stoppedState = moment.stateAt(stopped)["kite-fen"];
    expect(Object.values(stoppedState?.requests ?? {})).toMatchObject([
      { agentId, answerable: true },
    ]);

    const codex = moment.stateAt(EVERYDAY_SCORE_MS)["lantern-shoal"];
    const tide = codex?.toolCalls["check-tidepool"];
    assert(tide);
    expect(codex?.activity[tide.agentId]).toMatchObject({ activity: "testing", heuristic: true });
    const end = moment.stateAt(60_000);
    expect(end["lantern-shoal"]?.toolCalls["check-tidepool"]?.phase).toBe("returned");
    expect(Object.values(end["kite-fen"]?.agents ?? {})).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "subagent",
          parentAgentId: agentId,
          resultSummary: "Indexed the ridge notes.",
        }),
        expect.objectContaining({ lastTurn: "failed" }),
      ]),
    );
    for (const source of moment.sources) {
      if (source.kind === "claude-code" || source.kind === "codex") {
        expect(isShimSourceEventId(source.sourceEventId)).toBe(true);
        expect(source.payload).not.toHaveProperty("prompt");
      }
    }
  });

  it("adds two extra rigs only to the field-limited watch example", () => {
    const [local, online, offline] = watchEverydayAt(EVERYDAY_SCORE_MS);
    assert(local && online && offline);
    expect(local.name).toBe("Paper Tern");
    expect(local.projects.map((project) => project.name)).toEqual(["Kite Fen", "Lantern Shoal"]);
    const agents = local.projects.flatMap((project) => project.agents);
    expect(agents).toHaveLength(6);
    expect(agents.filter((agent) => agent.needsSince !== undefined)).toHaveLength(2);
    expect(agents.find((agent) => agent.kind === "helper")?.parent?.name).toBe("Brindlefin");
    // The one-word projection cannot qualify a guess. It must not turn it into a fact.
    expect(agents.filter((agent) => agent.activity === "testing")).toEqual([]);
    expect(agents.filter((agent) => agent.activity === "unknown")).toHaveLength(3);
    for (const agent of agents) {
      expect(
        Object.keys(agent).every((key) =>
          ["name", "since", "kind", "activity", "parent", "needsSince"].includes(key),
        ),
      ).toBe(true);
    }
    expect(online).toMatchObject({ name: "Spool Heron", status: "online" });
    const other = (ms: number) => watchEverydayAt(ms)[1]?.projects[0]?.agents[0];
    expect(other(-106_000)).toBeUndefined();
    expect(other(-104_000)?.activity).toBe("unknown");
    expect(other(EVERYDAY_SCORE_MS)).toMatchObject({ name: "Velvetrush", activity: "researching" });
    expect(offline).toMatchObject({ name: "Copper Snipe", status: "offline", projects: [] });
    expect(JSON.stringify(loadMoment("everyday").sources)).not.toMatch(/Spool Heron|Copper Snipe/);
  });
});
