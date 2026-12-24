import { describe, expect, it } from "vitest";
import { renderStatus } from "../../../../cli/src/status.ts";
import { countsSelector } from "../../../src/city/movement/selectors.ts";
import { attention, initialState, reduce } from "../../../src/data/domain.ts";
import { createDataStore } from "../../../src/data/store.ts";
import { formatCounts } from "../../../src/overlays/header/counts.ts";
import { eventBuilder, PROJECT } from "../../data/fake-engine.ts";

// M11.06 (issue 574): the header and `taskville status` show the same numbers.

describe("header counts and CLI status", () => {
  it("agree with a closed parent and a helper still working", () => {
    const emit = eventBuilder();
    const at = "2026-10-30T10:01:00Z";
    const events = [
      emit("agent.registered", "main"),
      emit("agent.registered", "helper", { kind: "subagent", parentAgentId: "main" }),
      {
        ...emit("agent.connected", "helper"),
        type: "activity.started",
        payload: { activity: "researching" },
      } as never,
      {
        ...emit("agent.connected", "main"),
        type: "session.ended",
        payload: {},
        sessionId: "s-main",
      } as never,
    ];
    const store = createDataStore({ now: () => Date.parse(at) });
    store.getState().reset(PROJECT);
    store.getState().applySnapshotState(initialState(PROJECT));
    const counts = countsSelector(store);
    for (const event of events) store.getState().applyEvent(event);

    const state = events.reduce(reduce, initialState(PROJECT));
    const cli = renderStatus(
      {
        projectId: PROJECT,
        cursor: state.head,
        stateHash: "x",
        state,
        attention: attention(state, Date.parse(at)),
      },
      { projectName: "Demo", all: false },
    ).split("\n")[0];
    expect(cli).toBe("Demo · 1 active · 0 needs you · 0 trouble · 0 waiting");
    expect(formatCounts(counts.getSnapshot())).toBe("1 active · 0 need you");
  });
});
