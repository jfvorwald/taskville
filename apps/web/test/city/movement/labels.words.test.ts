import { describe, expect, it, vi } from "vitest";
import type { AgentLabelEntry } from "../../../src/city/agents/types.ts";
import { createLabelStore, labelRows } from "../../../src/city/movement/labels.ts";

// M11.13: handed the described words, the rows say them, and the walk keeps its "Possibly".

const entry: AgentLabelEntry = {
  id: "kid",
  name: "Recorded name",
  status: "Testing",
  anchor: { x: 0, y: 0, z: 0, heading: 0 },
  offsetY: 1,
};
const said = { name: "Helper 2", line: "Possibly running tests", parent: "Helper of Session 1" };
const rows = (words?: Parameters<typeof labelRows>[5], crew = new Set<string>()) =>
  labelRows([entry], () => undefined, undefined, crew, undefined, words);

describe("labelRows with described words", () => {
  it("says the described name, line and parent", () => {
    expect(rows({ privacy: true, of: () => said }, new Set(["kid"]))).toEqual([
      expect.objectContaining({
        name: "Helper 2",
        status: "Possibly running tests",
        kind: "subagent",
        parent: "Helper of Session 1",
      }),
    ]);
  });

  it("shows no recorded name under privacy when an agent has no words", () => {
    expect(rows({ privacy: true, of: () => undefined })[0]?.name).toBe("An agent");
    expect(rows({ privacy: false, of: () => undefined })[0]?.name).toBe("Recorded name");
  });

  it("keeps Possibly through the walk and the stopped walk", () => {
    const [row] = labelRows(
      [entry],
      () => ({
        state: "walking",
        onTheWay: true,
        toward: "test_lab",
        stoppedToward: "archives",
        guessed: true,
      }),
      undefined,
      undefined,
      undefined,
      { privacy: false, of: () => said },
    );
    expect(row?.status).toBe("Possibly toward Test Lab · Possibly running tests");
    expect(row?.stopped).toMatch(/^Was possibly heading to /);
  });

  it("publishes again when only the parent changes", () => {
    const store = createLabelStore();
    const listener = vi.fn();
    store.subscribe(listener);
    const words = (parent: string) => ({ privacy: false, of: () => ({ ...said, parent }) });
    store.set(rows(words("Helper of Ada")));
    store.set(rows(words("Helper of Ada")));
    store.set(rows(words("Helper of Lin")));
    expect(listener).toHaveBeenCalledTimes(2);
  });
});
