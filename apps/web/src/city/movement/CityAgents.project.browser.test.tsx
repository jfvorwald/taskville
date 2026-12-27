import { Canvas, type RootState } from "@react-three/fiber";
import type { Object3D } from "three";
import { expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";
import { eventBuilder, PROJECT, registered } from "../../../test/data/fake-engine.ts";
import { initialState, reduce } from "../../data/domain.ts";
import { createDataStore } from "../../data/store.ts";
import { createAnchorSource } from "../../overlays/host/index.ts";
import { projectColor } from "../agents/identity.ts";
import { ROLES } from "../agents/robot/geometry.ts";
import { suitColor } from "../agents/robot/materials.ts";
import { materialsOf } from "../agents/robot/testRobot.ts";
import { SubagentCrew } from "../crew/subagents/SubagentCrew.tsx";
import { CityAgents } from "./CityAgents.tsx";
import { createLabelStore } from "./labels.ts";

// M11.16: where one city shows several projects, each robot, helpers too, wears the colour of its
// own project. Without `projectOf` the store's project colours them all, as before.

const WAIT = { timeout: 10_000 };
const OF: Record<string, string> = { a1: "p-kite", a2: "p-fen", kid: "p-fen" };

/** The colour on the chest of the robot drawn for `id`. */
function mark(root: RootState, id: string): string | undefined {
  let body: Object3D | undefined;
  root.scene.traverse((o) => {
    if (o.userData.agentId === id) body = o;
  });
  if (body === undefined) return undefined;
  const material = materialsOf(body)[ROLES.indexOf("mark")] as unknown as {
    color: { getHexString(): string };
  };
  return `#${material.color.getHexString()}`;
}

it.each([
  ["each project's", (id: string) => OF[id], OF],
  ["the store's", undefined, { a1: PROJECT, a2: PROJECT, kid: PROJECT }],
])(
  "gives robots %s colour",
  async (_, projectOf, expected) => {
    const b = eventBuilder();
    const state = [
      ...registered(b, "a1", "a2"),
      b("agent.registered", "kid", { kind: "subagent", parentAgentId: "a2", displayName: "kid" }),
    ].reduce(reduce, initialState(PROJECT));
    const store = createDataStore({ now: () => 10_000 });
    store.getState().reset(PROJECT);
    store.getState().applySnapshotState(state);
    const anchors = createAnchorSource();

    let root: RootState | undefined;
    const of = projectOf === undefined ? {} : { projectOf };
    const screen = await render(
      <div style={{ width: 240, height: 180 }}>
        <Canvas
          onCreated={(s) => {
            root = s;
          }}
        >
          <CityAgents
            store={store}
            anchors={anchors}
            labels={createLabelStore()}
            surface="browser"
            {...of}
          />
          <SubagentCrew store={store} anchors={anchors} {...of} />
        </Canvas>
      </div>,
    );
    try {
      for (const [id, project] of Object.entries(expected)) {
        await vi.waitFor(
          () => expect(mark(root as RootState, id)).toBe(suitColor(projectColor(project))),
          WAIT,
        );
      }
      expect(projectColor("p-kite")).not.toBe(projectColor("p-fen"));
    } finally {
      await screen.unmount();
    }
  },
  30_000,
);
