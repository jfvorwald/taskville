import { Canvas, type RootState } from "@react-three/fiber";
import { useSyncExternalStore } from "react";
import type { Object3D } from "three";
import { describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";
import {
  type EventType,
  storedEnvelopeSchemas,
} from "../../../../../packages/protocol/src/index.ts";
import { eventBuilder, PROJECT, registered } from "../../../test/data/fake-engine.ts";
import { initialState } from "../../data/domain.ts";
import { createDataStore } from "../../data/store.ts";
import { AgentList } from "../../overlays/agent-list/AgentList.tsx";
import { createAnchorSource } from "../../overlays/host/index.ts";
import type { OverlayProps } from "../../overlays/host/types.ts";
import { SubagentCrew } from "../crew/subagents/SubagentCrew.tsx";
import { cameraRig } from "../interaction/cameraRig.ts";
import { InteractionLayer } from "../interaction/InteractionLayer.tsx";
import { createSelectionStore, type SelectionStore } from "../interaction/selection.ts";
import { CityAgents } from "./CityAgents.tsx";
import { movementLabels } from "./labels.ts";

const WAIT = { timeout: 10_000 };

function List({ selection }: { selection: SelectionStore }) {
  const selectedId = useSyncExternalStore(selection.subscribe, selection.getSnapshot);
  return (
    // The list reads only the mode and the selection.
    <AgentList
      {...({
        mode: "live",
        selection: { selectedId, select: selection.select },
      } as unknown as OverlayProps)}
    />
  );
}

async function scene(reducedMotion = true) {
  const emit = eventBuilder();
  const began = Date.now();
  const store = createDataStore({
    now: () => Date.parse("2026-10-30T10:01:00Z") + (Date.now() - began),
  });
  store.getState().reset(PROJECT);
  store.getState().applySnapshotState(initialState(PROJECT));
  // Parsed with the stored schema, so no event here is one the engine would refuse.
  const send = (agentId: string, type: EventType, payload: object = {}, extra: object = {}) =>
    store.getState().applyEvent(
      storedEnvelopeSchemas[type].parse({
        ...emit("agent.connected", agentId),
        type,
        payload,
        ...extra,
      }) as ReturnType<typeof emit>,
    );
  for (const e of registered(emit, "main", "other")) store.getState().applyEvent(e);
  store.getState().applyEvent(
    emit("agent.registered", "kid", {
      kind: "subagent",
      parentAgentId: "other",
      displayName: "kid",
    }),
  );
  send("main", "activity.started", { activity: "implementing" });
  send("other", "activity.started", { activity: "testing" });
  const selection = createSelectionStore();
  const anchors = createAnchorSource();
  let root: RootState | undefined;
  await render(
    <div style={{ width: 640, height: 480 }}>
      <div style={{ width: 480, height: 320 }}>
        <Canvas
          camera={{ position: [0, 30, 30], fov: 40 }}
          onCreated={(s) => {
            root = s;
          }}
        >
          <CityAgents
            surface="browser"
            store={store}
            anchors={anchors}
            reducedMotion={reducedMotion}
          />
          <SubagentCrew store={store} anchors={anchors} reducedMotion={reducedMotion} />
          <InteractionLayer store={selection} reducedMotion={true} />
        </Canvas>
      </div>
      <List selection={selection} />
    </div>,
  );
  const bodies = (id: string): Object3D[] => {
    const found: Object3D[] = [];
    root?.scene.traverse((o) => {
      if (o.userData.agentId === id) found.push(o);
    });
    return found;
  };
  const rows = () => movementLabels.getSnapshot().map((r) => [r.id, r.status, r.kind ?? "block"]);
  const settle = async (ms: number) => new Promise((r) => setTimeout(r, ms));
  return { store, send, selection, bodies, rows, settle, root: () => root as RootState };
}

const bridge = { sourceId: "taskville:bridge" };
const engine = { sourceId: "taskville:engine" };

// M11.06: a closed agent has no body, but the decision it left open keeps its row and selection.

describe("a closed agent with a decision open", () => {
  it("has no body, keeps one row, the selection and the camera", async () => {
    const t = await scene();
    await vi.waitFor(() => expect(t.bodies("main")).toHaveLength(1), WAIT);
    t.send("main", "request.opened", { requestId: "r1", kind: "permission" }, bridge);
    t.selection.select("main");
    await t.settle(1200);
    const camera = t.root().camera.position.toArray();
    const rig = JSON.stringify(cameraRig.getSnapshot());

    t.send("main", "session.ended");
    await vi.waitFor(() => expect(t.bodies("main")).toHaveLength(0), WAIT);
    await t.settle(1500);

    expect(t.selection.getSnapshot()).toBe("main");
    expect(t.rows().filter((r) => r[0] === "main")).toEqual([
      ["main", "Permission needed · Input unknown", "block"],
    ]);
    expect(t.root().camera.position.toArray()).toEqual(camera);
    expect(JSON.stringify(cameraRig.getSnapshot())).toBe(rig);
    await expect
      .element(page.getByRole("row", { name: /main/ }))
      .toHaveAttribute("aria-selected", "true");

    // Answered: nothing is left to show.
    t.send(
      "main",
      "request.resolved",
      { requestId: "r1", resolution: "answered_here", decision: "allow" },
      engine,
    );
    await vi.waitFor(() => expect(t.rows().some((r) => r[0] === "main")).toBe(false), WAIT);
    await t.settle(1500);
    expect(t.selection.getSnapshot()).toBe(null);
  });

  it("drops its rows when the project changes, before the next snapshot", async () => {
    const t = await scene();
    await vi.waitFor(() => expect(t.bodies("main")).toHaveLength(1), WAIT);
    t.send("main", "request.opened", { requestId: "r1", kind: "permission" }, bridge);
    t.selection.select("main");
    t.send("main", "session.ended");
    await vi.waitFor(() => expect(t.bodies("main")).toHaveLength(0), WAIT);
    expect(t.rows().map((r) => r[0])).toContain("main");
    t.store.getState().reset("p2");
    await vi.waitFor(() => expect(t.rows()).toEqual([]), WAIT);
    await vi.waitFor(() => expect(t.selection.getSnapshot()).toBe(null), WAIT);
  });

  it.each([
    ["at once", 0],
    ["after a pause", 600],
  ])("brings none of the old project's agents into a next one loaded %s", async (_, pause) => {
    const t = await scene(false);
    await vi.waitFor(() => expect(t.bodies("main")).toHaveLength(1), WAIT);
    const next = eventBuilder();
    t.store.getState().reset("p2");
    if (pause > 0) await t.settle(pause);
    t.store.getState().applySnapshotState(initialState("p2"));
    for (const e of registered(next, "newcomer")) {
      t.store.getState().applyEvent({ ...e, projectId: "p2" });
    }
    await vi.waitFor(() => expect(t.bodies("newcomer")).toHaveLength(1), {
      ...WAIT,
      interval: 10,
    });
    // At once: an agent of the old project must not be seen walking out of this one.
    expect([...t.bodies("main"), ...t.bodies("other")]).toEqual([]);
    await t.settle(300);
    expect([...t.bodies("main"), ...t.bodies("other")]).toEqual([]);
    expect(t.rows().map((r) => r[0])).toEqual(["newcomer"]);
  });

  it("walks out without the work it was doing", async () => {
    const t = await scene(false);
    await vi.waitFor(() => expect(t.bodies("main")).toHaveLength(1), WAIT);
    const status = () => t.rows().find((r) => r[0] === "main")?.[1];
    await vi.waitFor(() => expect(status()).toMatch(/Implementing/), WAIT);
    t.send("main", "session.ended");
    await vi.waitFor(() => expect(status()).not.toMatch(/Implementing/), { timeout: 1000 });
    expect(t.bodies("main"), "still walking out").toHaveLength(1);
  });

  it("walks out of a finished helper's work before its parent is known", async () => {
    const t = await scene(false);
    t.send("stray", "agent.registered", {
      sourceAgentId: "stray",
      role: "Explore",
      kind: "subagent",
      displayName: "stray",
    });
    t.send("stray", "activity.started", { activity: "implementing" });
    await vi.waitFor(() => expect(t.bodies("stray")).toHaveLength(1), WAIT);
    const status = () => t.rows().find((r) => r[0] === "stray")?.[1];
    await vi.waitFor(() => expect(status()).toBe("Implementing"), WAIT);
    t.send("stray", "agent.finished");
    await vi.waitFor(() => expect(status()).toBe("Helper returned"), { timeout: 1000 });
    expect(t.bodies("stray"), "still walking out").toHaveLength(1);
  });

  it("walks out without the trouble its last turn left", async () => {
    const t = await scene(false);
    await vi.waitFor(() => expect(t.bodies("main")).toHaveLength(1), WAIT);
    t.send("main", "session.turn_failed");
    const status = () => t.rows().find((r) => r[0] === "main")?.[1];
    await vi.waitFor(() => expect(status()).toMatch(/^Turn failed/), WAIT);
    t.send("main", "session.ended");
    await vi.waitFor(() => expect(status()).toBe("Finished"), { timeout: 1000 });
    expect(t.bodies("main"), "still walking out").toHaveLength(1);
  });

  it("lists a finished crew bot once, before and after it fades", async () => {
    const t = await scene();
    await vi.waitFor(() => expect(t.rows().some((r) => r[0] === "kid")).toBe(true), WAIT);
    t.send("kid", "request.opened", { requestId: "r2", kind: "permission" }, bridge);
    t.selection.select("kid");
    await t.settle(1200);
    t.send("kid", "agent.finished");
    await t.settle(300);
    expect(t.rows().filter((r) => r[0] === "kid")).toHaveLength(1);
    await vi.waitFor(
      () =>
        expect(t.rows().filter((r) => r[0] === "kid")).toEqual([
          ["kid", "Permission needed · Input unknown", "subagent"],
        ]),
      { timeout: 30_000 },
    );
    await t.settle(1500);
    expect(t.selection.getSnapshot()).toBe("kid");
  }, 60_000);
});
