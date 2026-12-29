// The page of an engine that this home records may talk to it only while a live record names it:
// once that engine stops, whoever takes the port would get the page's session.
import { describe, expect, it } from "vitest";
import { createRecordGuard } from "../src/rules/record.ts";

const origin = "http://127.0.0.1:4807";
const RECORD = { origin, pid: 10, startedAt: "one", keyListener: true };

/** `null` is no record: `undefined` would take the default. */
function setup(record: typeof RECORD | null = RECORD) {
  const state = {
    record: (record ?? undefined) as typeof RECORD | undefined,
    running: true,
    answers: true,
    asked: 0,
    onAsk: () => {},
    guarded: [] as string[],
  };
  const guard = createRecordGuard({
    read: () => state.record,
    runs: () => state.running,
    answers: async () => {
      state.asked++;
      state.onAsk();
      return state.answers;
    },
    guarded: (at) => state.guarded.push(at),
  });
  return { state, guard };
}

/** What makes a record vouch for nothing at the address. */
const GONE = [
  ["the record is gone", { record: undefined }],
  ["its process is gone", { running: false }],
  ["it names another port", { record: { ...RECORD, origin: "http://127.0.0.1:1" } }],
] as const;

describe("the record guard, for an address known from a record", () => {
  it("lets the page talk, asking the engine once for each start", async () => {
    const { state, guard } = setup();
    guard.guard(origin);
    expect([await guard.allows(origin), await guard.allows(origin)]).toEqual([true, true]);
    expect(state.asked).toBe(1);
  });

  it.each(GONE)("stops it once %s", async (_what, change) => {
    const { state, guard } = setup();
    guard.guard(origin);
    expect(await guard.allows(origin)).toBe(true);
    Object.assign(state, change);
    expect(await guard.allows(origin)).toBe(false);
  });

  // Chosen by its record, and gone before the first page load.
  it("lets nothing go out where the record went before the first request", async () => {
    const { state, guard } = setup(null);
    guard.guard(origin);
    expect(await guard.allows(origin)).toBe(false);
    state.record = RECORD;
    expect(await guard.allows(origin)).toBe(true);
  });

  it("lets nothing go out where the record goes while the engine is asked", async () => {
    const { state, guard } = setup();
    guard.guard(origin);
    state.onAsk = () => {
      state.record = undefined;
    };
    expect(await guard.allows(origin)).toBe(false);
  });

  it("lets it talk again when the engine is back under a new record that answers", async () => {
    const { state, guard } = setup();
    guard.guard(origin);
    await guard.allows(origin);
    state.record = undefined;
    expect(await guard.allows(origin)).toBe(false);
    state.record = { ...RECORD, pid: 11, startedAt: "two" };
    state.answers = false;
    expect(await guard.allows(origin)).toBe(false);
    state.answers = true;
    expect(await guard.allows(origin)).toBe(true);
  });
});

describe("the record guard, for an address known only by a link", () => {
  it("does not hold it to any record while none names it", async () => {
    const { state, guard } = setup(null);
    expect(await guard.allows(origin)).toBe(true);
    expect([state.asked, guard.knows(origin), state.guarded]).toEqual([0, false, []]);
  });

  it("guards it for good from the request at which a record names it", async () => {
    const { state, guard } = setup(null);
    await guard.allows(origin);
    state.record = RECORD;
    expect(await guard.allows(origin)).toBe(true);
    await guard.allows(origin);
    expect([guard.knows(origin), state.guarded]).toEqual([true, [origin]]);
    state.record = undefined;
    expect(await guard.allows(origin)).toBe(false);
  });

  it("guards it when the record that names it is not live", async () => {
    const { state, guard } = setup();
    state.running = false;
    expect(await guard.allows(origin)).toBe(false);
    state.record = undefined;
    expect(await guard.allows(origin)).toBe(false);
  });
});

describe("the record guard, asked about a link before anything is sent", () => {
  it("has nothing against an address no record names, or a live one names", () => {
    expect(setup(null).guard.blocks(origin)).toBe(false);
    expect(setup().guard.blocks(origin)).toBe(false);
  });

  // A link to an engine that started after the form was shown: it can go again before the page is
  // asked for, and its record with it.
  it("guards one that a live record names, also when the record goes before the first request", async () => {
    const { state, guard } = setup();
    expect(guard.blocks(origin)).toBe(false);
    expect([guard.knows(origin), state.guarded]).toEqual([true, [origin]]);
    state.record = undefined;
    expect(await guard.allows(origin)).toBe(false);
    expect(guard.blocks(origin)).toBe(true);
  });

  it("is against one whose record is not live, without guarding it yet", async () => {
    const { state, guard } = setup();
    state.running = false;
    expect(guard.blocks(origin)).toBe(true);
    // The person deletes the stale record: the link may be used after all.
    state.record = undefined;
    expect(guard.blocks(origin)).toBe(false);
    expect(await guard.allows(origin)).toBe(true);
  });

  it("is against a guarded one for as long as no live record names it", () => {
    const { state, guard } = setup();
    guard.guard(origin);
    state.record = undefined;
    expect(guard.blocks(origin)).toBe(true);
    state.record = RECORD;
    expect(guard.blocks(origin)).toBe(false);
  });
});

describe("the p key, by the record that is live now", () => {
  it("is what that record says, and unknown without one", () => {
    const { state, guard } = setup();
    expect(guard.keyListener(origin)).toBe(true);
    state.record = { ...RECORD, keyListener: false };
    expect(guard.keyListener(origin)).toBe(false);
    for (const [, change] of GONE) {
      Object.assign(state, { record: RECORD, running: true }, change);
      expect(guard.keyListener(origin)).toBeUndefined();
    }
  });
});
