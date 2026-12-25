import { Canvas, type RootState } from "@react-three/fiber";
import type { Object3D, Sprite } from "three";
import { describe, expect, it, vi } from "vitest";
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
import { agentAnchorId } from "./anchorId.ts";
import { CityAgents } from "./CityAgents.tsx";
import { movementLabels } from "./labels.ts";
import { movementLineCounts } from "./lineCounts.ts";

const WAIT = { timeout: 10_000 };

// M11.24: a long line draws those who stand clear and counts the rest; everyone stays listed.

async function scene(n: number, leadOfTeam?: string, activity = "testing") {
  const emit = eventBuilder();
  const store = createDataStore({ now: () => Date.parse("2026-10-30T10:01:00Z") });
  store.getState().reset(PROJECT);
  store.getState().applySnapshotState(initialState(PROJECT));
  const send = (agentId: string, type: EventType, payload: object = {}, extra: object = {}) =>
    store.getState().applyEvent(
      storedEnvelopeSchemas[type].parse({
        ...emit("agent.connected", agentId),
        type,
        payload,
        ...extra,
      }) as ReturnType<typeof emit>,
    );
  const ids = Array.from({ length: n }, (_, i) => `w${String(i).padStart(2, "0")}`);
  const register = (agentId: string, payload: object) =>
    store
      .getState()
      .applyEvent(emit("agent.registered", agentId, payload as Record<string, unknown>));
  for (const id of ids) {
    if (id === leadOfTeam) register(id, { kind: "lead", teamId: "t1" });
    else for (const e of registered(emit, id)) store.getState().applyEvent(e);
  }
  for (const id of ids) send(id, "activity.started", { activity });
  const anchors = createAnchorSource();
  let root: RootState | undefined;
  const view = await render(
    <div style={{ width: 640, height: 480 }}>
      <div style={{ width: 480, height: 320 }}>
        <Canvas
          camera={{ position: [0, 30, 30], fov: 40 }}
          onCreated={(s) => {
            root = s;
          }}
        >
          <CityAgents store={store} anchors={anchors} reducedMotion={true} />
        </Canvas>
      </div>
      <AgentList
        {...({
          mode: "live",
          selection: { selectedId: null, select: () => {} },
        } as unknown as OverlayProps)}
      />
    </div>,
  );
  const named = (name: string) => {
    const found: Object3D[] = [];
    root?.scene.traverse((o) => {
      if (o.name === name) found.push(o);
    });
    return found as Sprite[];
  };
  const drawn = () => ids.filter((id) => anchors.getAnchor(agentAnchorId(id)) !== undefined);
  const hats = () => {
    let found = 0;
    root?.scene.traverse((o) => {
      if (o.userData.hardHat === true) found++;
    });
    return found;
  };
  const ask = (id: string) =>
    send(
      id,
      "request.opened",
      { requestId: `r-${id}`, kind: "permission" },
      { sourceId: "taskville:bridge" },
    );
  return { ids, send, register, ask, named, drawn, hats, view };
}

describe.each([13, 20])("%i workers at the Test Lab", (n) => {
  it("draws who stands clear, counts the rest and lists everyone", async () => {
    const t = await scene(n);
    await vi.waitFor(() => expect(t.named("line-count")).toHaveLength(1), WAIT);
    // Four desks, and one place of the line stands clear of them.
    expect(t.drawn()).toHaveLength(5);
    expect(t.drawn().length - 4).toBeLessThan(n - 4);
    expect(movementLabels.getSnapshot()).toHaveLength(n);
    // Published for the label layout: the place, the number, who, and where in the world.
    const [published] = movementLineCounts.getSnapshot();
    const pillAt = t.named("line-count")[0]?.position;
    expect(published).toEqual({
      area: "test_lab",
      count: n - 5,
      ids: t.ids.filter((id) => !t.drawn().includes(id)),
      x: pillAt?.x,
      y: pillAt?.y,
      z: pillAt?.z,
    });

    // The last in line asks: drawn as a person, and no longer counted.
    const last = t.ids.at(-1) as string;
    expect(t.drawn()).not.toContain(last);
    t.ask(last);
    await vi.waitFor(() => expect(t.drawn()).toContain(last), WAIT);

    // The count opens the list.
    const pill = t.named("line-count")[0] as Sprite & {
      __r3f: { handlers: { onClick: (e: object) => void } };
    };
    pill.__r3f.handlers.onClick({ stopPropagation: () => {} });
    // The list hands its focus to a row of its own.
    expect(document.activeElement?.closest('[data-testid="agent-list"]')).not.toBeNull();
  });
});

it("takes its counts with it when the city goes", async () => {
  const t = await scene(13);
  await vi.waitFor(() => expect(movementLineCounts.getSnapshot()).toHaveLength(1), WAIT);
  await t.view.unmount();
  expect(movementLineCounts.getSnapshot()).toEqual([]);
});

it("draws the whole chain above one who asks, past a parent already in trouble", {
  timeout: 30_000,
}, async () => {
  const t = await scene(13);
  await vi.waitFor(() => expect(t.named("line-count")).toHaveLength(1), WAIT);
  expect(t.drawn()).not.toContain("w12");
  t.register("child", { kind: "subagent", parentAgentId: "w12" });
  t.send("child", "session.turn_failed", {}, { sessionId: "s-child" });
  t.register("grandchild", { kind: "subagent", parentAgentId: "child" });
  t.ask("grandchild");
  await vi.waitFor(() => expect(t.drawn()).toContain("w12"), WAIT);
});

it("shows no hard hat over a counted lead, and draws it once its teammate asks", {
  timeout: 30_000,
}, async () => {
  // A lead with a live team waits at Dispatch.
  const t = await scene(13, "w12", "dispatching");
  t.send("w12", "team.started", { teamId: "t1", leadAgentId: "w12" });
  await vi.waitFor(() => expect(t.named("line-count")).toHaveLength(1), WAIT);
  expect(t.drawn()).not.toContain("w12");
  expect(t.hats()).toBe(0);
  t.register("mate", { kind: "teammate", teamId: "t1" });
  t.ask("mate");
  await vi.waitFor(() => expect(t.drawn()).toContain("w12"), WAIT);
  expect(t.hats()).toBe(1);
});
