import { describe, expect, it } from "vitest";
import {
  CREW_INDIVIDUAL_LIMIT,
  collapseCrew,
  crewMarkerLabel,
  FAN_OUT_MS,
  recordedWork,
} from "../../../../src/city/crew/subagents/crew.ts";

const ids = (n: number): string[] => Array.from({ length: n }, (_, i) => `s${i + 1}`);

describe("recordedWork", () => {
  it("acts out what was recorded and leaves a guess alone, which no label marks as one", () => {
    expect(recordedWork({ activity: "testing" })).toBe("testLab");
    expect(recordedWork({ activity: "testing", heuristic: false })).toBe("testLab");
    expect(recordedWork({ activity: "testing", heuristic: true })).toBeUndefined();
    expect(recordedWork({ activity: "unknown" })).toBeUndefined();
    expect(recordedWork(undefined)).toBeUndefined();
  });
});

describe("collapseCrew", () => {
  it("gives up to three subagents their own bot and no marker", () => {
    expect(CREW_INDIVIDUAL_LIMIT).toBe(3);
    for (const n of [0, 1, 2, 3]) {
      const view = collapseCrew(ids(n), { nowMs: 0 });
      expect(view.individual).toEqual(ids(n));
      expect(view.marker).toBeUndefined();
    }
  });

  it("puts the first three in order and the rest behind one marker beyond three", () => {
    const view = collapseCrew(ids(4), { nowMs: 0 });
    expect(view.individual).toEqual(["s1", "s2", "s3"]);
    expect(view.marker).toEqual({ count: 1, hiddenIds: ["s4"] });

    const many = collapseCrew(ids(9), { nowMs: 0 });
    expect(many.individual).toEqual(["s1", "s2", "s3"]);
    expect(many.marker?.count).toBe(6);
    expect(many.marker?.hiddenIds).toEqual(["s4", "s5", "s6", "s7", "s8", "s9"]);
  });

  it("gives the ones that ask their own bot before the rest, in input order", () => {
    const asking = new Set(["s4", "s5"]);
    const view = collapseCrew(ids(6), { nowMs: 0 }, (id) => (asking.has(id) ? 2 : 0));
    expect(view.individual).toEqual(["s1", "s4", "s5"]);
    expect(view.marker).toEqual({ count: 3, hiddenIds: ["s2", "s3", "s6"] });
  });

  it("shows one that asks itself before one whose own helper asks", () => {
    const rank = new Map([
      ["s4", 1],
      ["s5", 2],
      ["s6", 2],
    ]);
    const view = collapseCrew(ids(6), { nowMs: 0 }, (id) => rank.get(id) ?? 0);
    expect(view.individual).toEqual(["s4", "s5", "s6"]);
  });

  it("never puts two requests behind one marker, however many there are", () => {
    expect(collapseCrew(ids(5), { nowMs: 0 }, () => 2)).toEqual({ individual: ids(5) });

    const asking = new Set(["s4", "s5", "s6", "s7"]);
    const view = collapseCrew(ids(8), { nowMs: 0 }, (id) => (asking.has(id) ? 2 : 0));
    expect(view.individual).toEqual(["s4", "s5", "s6", "s7"]);
    expect(view.marker).toEqual({ count: 4, hiddenIds: ["s1", "s2", "s3", "s8"] });
  });

  it("shows whoever leads to a request even past the places", () => {
    const rank = new Map([
      ["s2", 2],
      ["s3", 2],
      ["s4", 2],
      ["s5", 1],
    ]);
    const view = collapseCrew(ids(6), { nowMs: 0 }, (id) => rank.get(id) ?? 0);
    expect(view.individual).toEqual(["s2", "s3", "s4", "s5"]);
    expect(view.marker).toEqual({ count: 2, hiddenIds: ["s1", "s6"] });
  });

  it("fans every bot out for a short time after a click on the marker", () => {
    const view = collapseCrew(ids(6), { fannedAtMs: 1000, nowMs: 1000 + FAN_OUT_MS - 1 });
    expect(view.individual).toEqual(ids(6));
    expect(view.marker).toBeUndefined();
  });

  it("collapses again once the fan-out time has passed", () => {
    expect(FAN_OUT_MS).toBeGreaterThan(0);
    const view = collapseCrew(ids(6), { fannedAtMs: 1000, nowMs: 1000 + FAN_OUT_MS });
    expect(view.individual).toEqual(["s1", "s2", "s3"]);
    expect(view.marker?.count).toBe(3);
  });

  it("does not fan out before the click happened (injected clock behind it)", () => {
    const view = collapseCrew(ids(5), { fannedAtMs: 5000, nowMs: 4000 });
    expect(view.marker?.count).toBe(2);
  });
});

describe("crewMarkerLabel", () => {
  it("reads +N crew", () => {
    expect(crewMarkerLabel(2)).toBe("+2 crew");
    expect(crewMarkerLabel(11)).toBe("+11 crew");
  });
});
