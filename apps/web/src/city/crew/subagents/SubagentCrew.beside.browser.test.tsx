import { Canvas, type RootState } from "@react-three/fiber";
import { type Object3D, Vector3 } from "three";
import { describe, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";
import { EVERY_POSE, pixelsOf, screenOf, shared } from "../../../../test/city/layout/drawnRobot.ts";
import { PROJECT } from "../../../../test/data/fake-engine.ts";
import { type Agent, initialState, type ProjectState } from "../../../data/domain.ts";
import { createDataStore } from "../../../data/store.ts";
import { createAnchorSource } from "../../../overlays/host/index.ts";
import { agentScale } from "../../agents/scale.ts";
import { CITY_LAYOUT, type WorkstationSlot } from "../../layout/index.ts";
import { agentAnchorId } from "../../movement/AgentLabels.tsx";
import { SubagentCrew } from "./SubagentCrew.tsx";
import { CrewFormation } from "./spots.ts";

// M11.16: in the mounted scene, helpers keep off the other sessions that are standing by.

const FRAME_WAIT = { timeout: 10_000 };
const T = "2026-10-31T10:00:00.000Z";
const IDS = ["s1", "s2", "s3"] as const;
// An edge may brush: under a twentieth of a helper's 1,843 pixels, tools and palm counted.
const BRUSH = 90;

function agent(id: string, extra: Partial<Agent> = {}): Agent {
  return {
    id,
    sourceId: "demo:7",
    sourceAgentId: id,
    displayName: id.toUpperCase(),
    kind: "session",
    registered: true,
    connection: "connected",
    firstSeenAt: T,
    lastSeenAt: T,
    toolCallCount: 0,
    consecutiveToolFailures: 0,
    ...extra,
  } as Agent;
}

const AGENTS = [
  agent("lead", { kind: "lead" }),
  agent("other"),
  ...IDS.map((id) => agent(id, { kind: "subagent", parentAgentId: "lead", role: "Explore" })),
];

interface Point {
  readonly x: number;
  readonly z: number;
}

const spotsAt = (slot: WorkstationSlot) =>
  new CrewFormation().at(slot, 1, IDS.length).map(({ angle, radius }) => ({
    x: slot.x + Math.sin(angle) * radius,
    z: slot.z + Math.cos(angle) * radius,
    angle,
  }));

/** How many pixels of a session at `other` a helper at `helper` covers. */
function covered(other: Point, helper: Point, heading: number): number {
  const from = screenOf(other.x, other.z);
  const to = screenOf(helper.x, helper.z);
  const session = pixelsOf(0, EVERY_POSE);
  const bot = pixelsOf(heading, EVERY_POSE, "pip", agentScale("subagent"));
  return shared(session, bot, to.x - from.x, to.y - from.y);
}

/** Where the three helpers of the lead at `slot` are drawn once at work, beside `other`. */
async function helpersBeside(slot: WorkstationSlot, other: Point, asking: boolean) {
  const clock = { now: 0 };
  const store = createDataStore({ now: () => clock.now });
  store.getState().reset(PROJECT);
  store.getState().applySnapshotState({
    ...initialState(PROJECT),
    agents: Object.fromEntries(AGENTS.map((a) => [a.id, a])),
    requests: asking
      ? {
          r1: {
            id: "r1",
            agentId: "other",
            kind: "permission",
            answerable: false,
            openedAt: T,
            state: "open",
            late: false,
          },
        }
      : {},
  } as unknown as ProjectState);
  const anchors = createAnchorSource();
  anchors.setAnchor(agentAnchorId("lead"), [slot.x, 0, slot.z]);
  anchors.setAnchor(agentAnchorId("other"), [other.x, 0, other.z]);
  let captured: RootState | undefined;
  const screen = await render(
    <div style={{ width: 240, height: 180 }}>
      <Canvas
        onCreated={(s) => {
          captured = s;
        }}
      >
        <SubagentCrew store={store} anchors={anchors} />
      </Canvas>
    </div>,
  );
  try {
    await vi.waitFor(() => expect(captured).toBeDefined(), FRAME_WAIT);
    const root = captured as RootState;
    const frames = async (n: number) => {
      const target = root.gl.info.render.frame + n;
      await vi.waitFor(
        () => expect(root.gl.info.render.frame).toBeGreaterThanOrEqual(target),
        FRAME_WAIT,
      );
    };
    await frames(2);
    clock.now = 60_000;
    await frames(3);
    return IDS.map((id) => {
      let bot: Object3D | undefined;
      root.scene.traverse((o) => {
        if (o.userData.agentId === id) bot = o;
      });
      if (!bot) throw new Error(`No bot for ${id}`);
      const { x, z } = bot.getWorldPosition(new Vector3());
      return { x, z, angle: bot.rotation.y };
    });
  } finally {
    await screen.unmount();
  }
}

/** A workstation whose session the helpers of another one would stand on. */
function neighbours() {
  for (const slot of CITY_LAYOUT.slots) {
    for (const other of CITY_LAYOUT.slots) {
      if (other === slot) continue;
      if (spotsAt(slot).some((spot) => covered(other, spot, spot.angle) > 100)) {
        return { slot, other };
      }
    }
  }
  throw new Error("No workstation is covered by another's helpers");
}

const worst = (other: Point, helpers: readonly (Point & { angle: number })[]) =>
  Math.max(...helpers.map((helper) => covered(other, helper, helper.angle)));

describe("SubagentCrew beside another session", () => {
  const slot = CITY_LAYOUT.slots[0] as WorkstationSlot;

  it("keeps off one that is asking", { timeout: 60_000 }, async () => {
    const taken = spotsAt(slot)[0] as Point;
    expect(worst(taken, await helpersBeside(slot, taken, true))).toBeLessThanOrEqual(BRUSH);
  });

  it("keeps off one at a workstation", { timeout: 60_000 }, async () => {
    const pair = neighbours();
    expect(
      worst(pair.other, await helpersBeside(pair.slot, pair.other, false)),
    ).toBeLessThanOrEqual(BRUSH);
  });

  it("does not give way to one that is only passing", { timeout: 60_000 }, async () => {
    const taken = spotsAt(slot)[0] as Point;
    const helpers = await helpersBeside(slot, taken, false);
    expect(Math.hypot(helpers[0].x - taken.x, helpers[0].z - taken.z)).toBeLessThan(0.1);
  });
});
