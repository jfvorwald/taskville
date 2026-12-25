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

const WAIT = { timeout: 10_000 };

// M11.24: a long line draws those who stand clear and counts the rest; everyone stays listed.

async function scene(n: number) {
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
  for (const e of registered(emit, ...ids)) store.getState().applyEvent(e);
  for (const id of ids) send(id, "activity.started", { activity: "testing" });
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
  return { ids, send, named, drawn };
}

describe.each([13, 20])("%i workers at the Test Lab", (n) => {
  it("draws who stands clear, counts the rest and lists everyone", async () => {
    const t = await scene(n);
    await vi.waitFor(() => expect(t.named("line-count")).toHaveLength(1), WAIT);
    // Four desks, and one place of the line stands clear of them.
    expect(t.drawn()).toHaveLength(5);
    expect(t.drawn().length - 4).toBeLessThan(n - 4);
    expect(movementLabels.getSnapshot()).toHaveLength(n);

    // The last in line asks: drawn as a person, and no longer counted.
    const last = t.ids.at(-1) as string;
    expect(t.drawn()).not.toContain(last);
    t.send(
      last,
      "request.opened",
      { requestId: "r1", kind: "permission" },
      {
        sourceId: "taskville:bridge",
      },
    );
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
