// How the app knows an engine decides which store its page gets (contracts/desktop.md). The home's
// store sends only where a live record of that home says, so whoever takes an engine's port finds
// nothing of what was stored through a record.
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { createRecordRule, homeStore, LINK_STORE } from "../src/rules/record.ts";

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
  };
  const rule = createRecordRule({
    read: () => state.record,
    runs: () => state.running,
    answers: async () => {
      state.asked++;
      state.onAsk();
      return state.answers;
    },
  });
  return { state, rule };
}

/** What makes a record vouch for nothing at the address. */
const GONE = [
  ["there is no record", { record: undefined }],
  ["its process is gone", { running: false }],
  ["it names another port", { record: { ...RECORD, origin: "http://127.0.0.1:1" } }],
] as const;

describe("what the home's store may send", () => {
  it("goes to the address a live record names, the engine asked once for each start", async () => {
    const { state, rule } = setup();
    expect([await rule.allows(origin), await rule.allows(origin)]).toEqual([true, true]);
    expect(state.asked).toBe(1);
  });

  // No exception and nothing remembered: the first request is asked like every other.
  it.each(GONE)("goes nowhere when %s", async (_what, change) => {
    const { state, rule } = setup();
    Object.assign(state, change);
    expect(await rule.allows(origin)).toBe(false);
    expect(state.asked).toBe(0);
  });

  it.each(GONE)("stops once %s", async (_what, change) => {
    const { state, rule } = setup();
    expect(await rule.allows(origin)).toBe(true);
    Object.assign(state, change);
    expect(await rule.allows(origin)).toBe(false);
  });

  it("goes nowhere where the record goes while the engine is asked", async () => {
    const { state, rule } = setup();
    state.onAsk = () => {
      state.record = undefined;
    };
    expect(await rule.allows(origin)).toBe(false);
  });

  it("goes again when the engine is back under a new record that answers", async () => {
    const { state, rule } = setup();
    await rule.allows(origin);
    state.record = { ...RECORD, pid: 11, startedAt: "two" };
    state.answers = false;
    expect(await rule.allows(origin)).toBe(false);
    state.answers = true;
    expect(await rule.allows(origin)).toBe(true);
  });
});

describe("what a record says of an address", () => {
  it("names it, live or not", () => {
    const { state, rule } = setup();
    expect([rule.names(origin), rule.live(origin)]).toEqual([true, true]);
    state.running = false;
    expect([rule.names(origin), rule.live(origin)]).toEqual([true, false]);
    state.record = undefined;
    expect([rule.names(origin), rule.live(origin)]).toEqual([false, false]);
  });

  it("says whether the p key is read only while it is live", () => {
    const { state, rule } = setup();
    expect(rule.keyListener(origin)).toBe(true);
    state.record = { ...RECORD, keyListener: false };
    expect(rule.keyListener(origin)).toBe(false);
    for (const [, change] of GONE) {
      Object.assign(state, { record: RECORD, running: true }, change);
      expect(rule.keyListener(origin)).toBeUndefined();
    }
  });
});

describe("the home's store", () => {
  const scratch = mkdtempSync(join(tmpdir(), "tv-desktop-store-"));
  afterAll(() => rmSync(scratch, { recursive: true, force: true }));

  it("is one for each home, kept on disk, and never the link store", () => {
    const [a, b] = [join(scratch, "a"), join(scratch, "b")];
    expect(homeStore(a)).toMatch(/^persist:home-[0-9a-f]{32}$/);
    expect(homeStore(a)).toBe(homeStore(a));
    expect(homeStore(a)).not.toBe(homeStore(b));
    expect(LINK_STORE).toBe("persist:link");
  });

  // The name must not change when the engine first makes the home.
  it("goes by the real path, also of a home that is not there yet", () => {
    const real = join(scratch, "real");
    mkdirSync(real);
    symlinkSync(real, join(scratch, "other-way"), "junction");
    expect(homeStore(join(scratch, "other-way"))).toBe(homeStore(real));
    const later = join(scratch, "other-way", "later", "home");
    const before = homeStore(later);
    mkdirSync(join(real, "later", "home"), { recursive: true });
    expect(homeStore(later)).toBe(before);
    expect(before).toBe(homeStore(join(real, "later", "home")));
  });
});
