// The page of an engine that this home records may talk to it only while the record vouches for
// it: once that engine stops, whoever takes the port would get the page's session.
import { describe, expect, it } from "vitest";
import { createRecordGuard } from "../src/rules/record.ts";

const origin = "http://127.0.0.1:4807";

function setup() {
  const state = {
    record: { origin, pid: 10, startedAt: "one" } as
      | { origin: string; pid: number; startedAt: string }
      | undefined,
    running: true,
    answers: true,
    asked: 0,
  };
  const guard = createRecordGuard({
    read: () => state.record,
    runs: () => state.running,
    answers: async () => {
      state.asked++;
      return state.answers;
    },
  });
  return { state, guard };
}

describe("the record guard", () => {
  it("lets the page of a recorded engine talk, asking the engine once for each start", async () => {
    const { state, guard } = setup();
    guard.note(origin);
    expect([await guard.allows(origin), await guard.allows(origin)]).toEqual([true, true]);
    expect(state.asked).toBe(1);
  });

  it.each([
    ["the record is gone", { record: undefined }],
    ["its process is gone", { running: false }],
    [
      "it names another port",
      { record: { origin: "http://127.0.0.1:1", pid: 10, startedAt: "one" } },
    ],
  ])("stops it once %s", async (_what, change) => {
    const { state, guard } = setup();
    guard.note(origin);
    expect(await guard.allows(origin)).toBe(true);
    Object.assign(state, change);
    expect(await guard.allows(origin)).toBe(false);
  });

  it("lets it talk again when the engine is back under a new record that answers", async () => {
    const { state, guard } = setup();
    guard.note(origin);
    await guard.allows(origin);
    state.record = undefined;
    expect(await guard.allows(origin)).toBe(false);
    state.record = { origin, pid: 11, startedAt: "two" };
    state.answers = false;
    expect(await guard.allows(origin)).toBe(false);
    state.answers = true;
    expect(await guard.allows(origin)).toBe(true);
  });

  it("does not hold an engine known only by its link to any record", async () => {
    const { state, guard } = setup();
    state.record = undefined;
    guard.note(origin);
    expect(await guard.allows(origin)).toBe(true);
    expect(state.asked).toBe(0);
  });

  // The person gave a link for an address the record no longer names: it is theirs to say.
  it("lets go of an address only when the person gives a link for it", async () => {
    const { state, guard } = setup();
    guard.note(origin);
    guard.release(origin);
    state.record = undefined;
    guard.note(origin);
    expect(await guard.allows(origin)).toBe(false);
    guard.release(origin);
    expect(await guard.allows(origin)).toBe(true);
  });
});
