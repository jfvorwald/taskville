import { Canvas, type RootState } from "@react-three/fiber";
import type { Object3D } from "three";
import { afterEach, describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";
import {
  PROJECT,
  TEAM,
  teamScenario,
} from "../../../../test/city/crew/teams/integration.fixture.ts";
import { createDataStore } from "../../../data/store.ts";
import { AnchorLayer } from "../../../overlays/host/AnchorLayer.tsx";
import { createAnchorSource } from "../../../overlays/host/anchors.ts";
import { getSettingsStore } from "../../../overlays/settings/store.ts";
import type { AgentView } from "../../agents/types.ts";
import { agentAnchorId } from "../../movement/anchorId.ts";
import { TeamAttribution } from "../attention/TeamAttribution.tsx";
import { FileScreen } from "../file-screen/FileScreen.tsx";
import { TeamDecorations } from "./TeamDecorations.tsx";

// M11.19, review 396: under privacy the city draws no task title, team name, file name or a
// teammate's name. Status, counts and paging stay. The sprites are canvases, so what they are
// given to draw is what is read here.

const privacy = (on: boolean) => getSettingsStore().set("privacyMode", on);

afterEach(() => {
  privacy(false);
  vi.restoreAllMocks();
});

/** Every text drawn on a canvas from now on. */
function drawnText() {
  const texts: string[] = [];
  const real = CanvasRenderingContext2D.prototype.fillText;
  vi.spyOn(CanvasRenderingContext2D.prototype, "fillText").mockImplementation(function (
    this: CanvasRenderingContext2D,
    ...args: Parameters<typeof real>
  ) {
    texts.push(args[0]);
    real.apply(this, args);
  });
  return texts;
}

function city() {
  const scenario = teamScenario();
  const store = createDataStore();
  store.getState().reset(PROJECT);
  store.getState().applySnapshotState(scenario.state);
  store.setState({
    attention: [
      {
        agentId: "lead",
        level: "needs_you",
        kind: "permission",
        heuristic: true,
        since: "2026-11-01T12:00:00.000Z",
        requestId: "r1",
        reason: { text: "for: bo (Bash)", masked: false, truncated: false },
      },
    ],
  });
  const views: AgentView[] = Object.values(scenario.state.agents).map((agent) => ({
    id: agent.id,
    kind: agent.kind,
    teamId: TEAM,
    activity: "idle",
    placement: { x: 0, y: 0, z: 0, heading: 0 },
  }));
  return { store, views };
}

describe("the city's words under privacy", () => {
  it("draws no task title, team name or teammate name, and keeps status and count", async () => {
    const texts = drawnText();
    const { store, views } = city();
    privacy(true);
    let root: RootState | undefined;
    const screen = await render(
      <div style={{ width: 320, height: 240 }}>
        <Canvas
          frameloop="never"
          onCreated={(s) => {
            root = s;
          }}
        >
          <TeamDecorations surface="browser" views={views} store={store} />
          <TeamAttribution surface="browser" views={views} store={store} />
        </Canvas>
      </div>,
    );
    const rows = () => {
      const all: Object3D[] = [];
      root?.scene.traverse((o) => all.push(o));
      return all.filter((o) => typeof o.userData.taskId === "string").length;
    };
    try {
      await vi.waitFor(() => expect(rows()).toBeGreaterThan(0));
      await vi.waitFor(() => expect(texts).toContain("Task"));
      expect(texts).toContain("Team tasks");
      expect(texts).toContain("for: a teammate");
      expect(texts.some((text) => /completed$/u.test(text))).toBe(true);
      expect(texts.filter((text) => /parser|Other team|\bbo\b|integration/u.test(text))).toEqual(
        [],
      );

      // Off again the recorded words are drawn, and on again they are gone at once.
      privacy(false);
      await vi.waitFor(() => expect(texts).toContain("Test the parser"));
      expect(texts).toContain("for: bo");
      texts.length = 0;
      privacy(true);
      await vi.waitFor(() => expect(texts).toContain("Task"));
      expect(texts.filter((text) => /parser|\bbo\b/u.test(text))).toEqual([]);
    } finally {
      await screen.unmount();
    }
  });

  it("names no teammate a source wrote in the label of a watch", async () => {
    const texts = drawnText();
    const { store, views } = city();
    const screen = await render(
      <div style={{ width: 320, height: 240 }}>
        <Canvas frameloop="never">
          <TeamDecorations surface="watch" views={views} store={store} />
        </Canvas>
      </div>,
    );
    try {
      await vi.waitFor(() => expect(texts).toContain("for: a teammate"));
      expect(texts).not.toContain("for: bo");
    } finally {
      await screen.unmount();
    }
  });

  it("names no file on the file screen", async () => {
    const anchors = createAnchorSource();
    anchors.setAnchor(agentAnchorId("pip"), [0, 0, 0]);
    anchors.setProjection([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], {
      width: 800,
      height: 600,
    });
    privacy(true);
    await render(
      <AnchorLayer source={anchors} gap={4} margin={48}>
        <FileScreen surface="browser" agentId="pip" path="/synthetic/harbour/secret-ledger.ts" />
      </AnchorLayer>,
    );
    const screen = () => page.getByTestId("file-screen").element();
    await expect.element(page.getByTestId("file-screen")).toHaveTextContent("file hidden");
    expect(screen().outerHTML).not.toContain("ledger");
    privacy(false);
    await expect.element(page.getByTestId("file-screen")).toHaveTextContent("secret-ledger.ts");
  });
});
