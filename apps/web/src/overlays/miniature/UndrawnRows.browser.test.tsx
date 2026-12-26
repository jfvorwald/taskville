import { afterEach, expect, it } from "vitest";
import { render } from "vitest-browser-react";
import { replay } from "../../../../../packages/domain/src/reducer/index.ts";
import { eventLog } from "../../../test/data/fake-city-engine.ts";
import { createLabelStore } from "../../city/movement/labels.ts";
import { createDataStore } from "../../data/store.ts";
import { getSettingsStore } from "../settings/store.ts";
import { UndrawnRows } from "./UndrawnRows.tsx";

// M11.19: the rows kept for those a filter leaves out follow Hide code at once, as the city's do.

afterEach(() => getSettingsStore().set("privacyMode", false));

it("says numbers the moment Hide code goes on, not a render later", async () => {
  const emit = eventLog("alpha");
  const store = createDataStore();
  store
    .getState()
    .applySnapshotState(
      replay("alpha", [
        emit(
          "agent.registered",
          { sourceAgentId: "a1", displayName: "Ada", role: "dev", kind: "session" },
          { agentId: "a1" },
        ),
      ]),
    );
  const labels = createLabelStore();
  const view = await render(<UndrawnRows surface="browser" store={store} labels={labels} />);
  await expect.poll(() => labels.getSnapshot()[0]?.name).toBe("Ada");
  getSettingsStore().set("privacyMode", true);
  expect(labels.getSnapshot()[0]?.name).toMatch(/^Session \d+$/u);
  await view.unmount();
});
