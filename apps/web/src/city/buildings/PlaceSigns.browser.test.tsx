import { Canvas } from "@react-three/fiber";
import { afterEach, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";
import { worldAnchors } from "../../overlays/host/index.ts";
import { CITY_LAYOUT } from "../layout/index.ts";
import { agentAnchorId } from "../movement/anchorId.ts";
import { movementLabels } from "../movement/labels.ts";
import { PlaceSigns } from "./PlaceSigns.tsx";

// M11.18: the signs are placed by who waits at Security, which is looked at as anchors move.

const ids = Array.from({ length: 12 }, (_, i) => `a${i}`);

afterEach(() => {
  vi.restoreAllMocks();
  for (const id of ids) worldAnchors.removeAnchor(agentAnchorId(id));
});

it("looks at the line once for a frame's moved anchors, not once for each", async () => {
  await render(
    <div style={{ width: 800, height: 600 }}>
      <Canvas orthographic>
        <PlaceSigns layout={CITY_LAYOUT} />
      </Canvas>
    </div>,
  );
  await vi.waitFor(() => expect(document.querySelector("[data-place-sign]")).not.toBeNull());
  // The mount's own frames are over before anything is counted.
  await new Promise((done) => setTimeout(done, 300));
  const looked = vi.spyOn(movementLabels, "getSnapshot");
  for (const [i, id] of ids.entries()) worldAnchors.setAnchor(agentAnchorId(id), [i, 4, 1]);
  await new Promise((done) => setTimeout(done, 0));
  expect(looked).toHaveBeenCalledOnce();
});
