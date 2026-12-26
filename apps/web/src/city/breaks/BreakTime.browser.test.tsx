import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Bubbles } from "../../overlays/bubbles/Bubbles.tsx";
import { getSettingsStore } from "../../overlays/settings/store.ts";
import { breakEmote } from "../attention/emote.ts";
import { lightingController } from "../lighting/instance.ts";
import {
  breakPoint,
  dist,
  expectedPlan,
  type Harness,
  mountCity,
  overlayProps,
  SECOND,
  stateOf,
  WAITING_SINCE,
} from "./harness.fixture.tsx";

// M9.08: the break plan wired into the live city (ticket #451). One agent, a pinned data-store
// clock, reduced motion (walks snap), always-day lighting (so the planner's night input is false).
// A waiting agent stays at its workstation for the seeded delay (60 to 120 s after its waiting
// record began), then stands at the break spot the planner picked. New work ends the break; a
// needs-you raises its palm, its bubble and its label at once, and it stays where it is.
// Run: pnpm exec vitest run --root ../.. --project @taskville/web-browser src/city/breaks/BreakTime
// (or from apps/web: pnpm test:browser src/city/breaks/BreakTime.browser)

const POLL = { timeout: 15_000, interval: 100 };
const NEAR = 0.15;

let city: Harness | undefined;
const mounted = async (...args: Parameters<typeof mountCity>) => {
  city = await mountCity(...args);
  return city;
};

beforeEach(() => {
  lightingController.setSetting("always-day");
  getSettingsStore().set("breakTime", true);
});
afterEach(async () => {
  await city?.unmount();
  city = undefined;
  lightingController.setSetting("cycle");
  getSettingsStore().set("breakTime", true);
  getSettingsStore().set("strictAttribution", false);
});

/** Seats one agent at its workstation, turns it Waiting at WAITING_SINCE + 9 s, returns its seat. */
async function seatedAndWaiting(h: Harness) {
  const seat = h.at("a1");
  if (seat === undefined) throw new Error("a1 has no position");
  h.clock.now = WAITING_SINCE + 9 * SECOND;
  h.apply(stateOf({ a1: "waiting" }));
  await h.frames(3);
  return seat;
}

/** Moves the clock past the longest delay (120 s), into the agent's first break segment. */
async function intoFirstBreak(h: Harness) {
  h.clock.now = WAITING_SINCE + 125 * SECOND;
  const planned = expectedPlan(h.store, h.clock.now).agents.get("a1");
  if (planned === undefined) throw new Error("the pure planner has no break for a1 at +125 s");
  return planned;
}

describe("break time in the city", () => {
  it("keeps a waiting agent at its slot before the delay and sends it to its break spot after", async () => {
    const h = await mounted({ a1: "working" });
    const seat = await seatedAndWaiting(h);
    expect(seat.x === 0 && seat.z === 0).toBe(false);

    // 9 s into the wait: the planner has no break yet (the delay is at least 60 s).
    expect(expectedPlan(h.store, h.clock.now).agents.size).toBe(0);
    await new Promise((r) => setTimeout(r, 1500));
    expect(dist(h.at("a1") as { x: number; z: number }, seat)).toBeLessThan(NEAR);
    expect(h.labels.getSnapshot().find((r) => r.id === "a1")?.onBreak ?? false).toBe(false);

    const planned = await intoFirstBreak(h);
    const spot = breakPoint(planned);
    await expect
      .poll(() => dist(h.at("a1") as { x: number; z: number }, spot), POLL)
      .toBeLessThan(NEAR);
    expect(dist(spot, seat)).toBeGreaterThan(1);
    // The break emote replaces the waiting one while on break.
    expect(h.emotesOf("a1")).toContain(breakEmote(planned.activity));
    expect(h.emotesOf("a1")).not.toContain("...");
  }, 40_000);

  it("ends the break when new work arrives: the agent walks back to its workstation", async () => {
    const h = await mounted({ a1: "working" });
    const seat = await seatedAndWaiting(h);
    const planned = await intoFirstBreak(h);
    const spot = breakPoint(planned);
    await expect
      .poll(() => dist(h.at("a1") as { x: number; z: number }, spot), POLL)
      .toBeLessThan(NEAR);

    // A prompt is submitted: the agent works again.
    h.clock.now += 5 * SECOND;
    h.apply(stateOf({ a1: "working" }));
    await expect
      .poll(() => dist(h.at("a1") as { x: number; z: number }, seat), POLL)
      .toBeLessThan(NEAR);
    expect(h.labels.getSnapshot().find((r) => r.id === "a1")?.onBreak ?? false).toBe(false);
    expect(h.emotesOf("a1")).not.toContain(breakEmote(planned.activity));
  }, 40_000);

  it("shows a needs-you at once for an agent on break and keeps it where it is", async () => {
    const h = await mounted({ a1: "working" }, ({ store, anchors }) => (
      <Bubbles {...overlayProps(anchors)} store={store} />
    ));
    await seatedAndWaiting(h);
    const planned = await intoFirstBreak(h);
    const spot = breakPoint(planned);
    await expect
      .poll(() => dist(h.at("a1") as { x: number; z: number }, spot), POLL)
      .toBeLessThan(NEAR);
    await expect
      .poll(() => h.labels.getSnapshot().find((r) => r.id === "a1")?.onBreak, POLL)
      .toBe(true);

    // A permission request opens while the agent is at the bar, smoke corner or plaza.
    h.clock.now += 2 * SECOND;
    h.apply(stateOf({ a1: "waiting" }, { ids: ["a1"], openedAt: h.clock.now }));

    // The marker, the label and the bubble all follow the needs-you, without waiting for the walk.
    await expect
      .poll(() => h.labels.getSnapshot().find((r) => r.id === "a1")?.urgent, POLL)
      .toBe(true);
    expect(h.labels.getSnapshot().find((r) => r.id === "a1")?.onBreak ?? false).toBe(false);
    await expect.poll(() => h.asks("a1"), POLL).toBe(true);
    expect(h.emotesOf("a1")).toEqual([]);
    await expect
      .poll(
        () =>
          document
            .querySelector('[data-testid="quip-bubble"][data-agent-id="a1"]')
            ?.getAttribute("data-level"),
        POLL,
      )
      .toBe("needs_you");
    // M11.16: a request starts no trip. It holds where it stood, not at a plaza point or its desk.
    await new Promise((r) => setTimeout(r, 1500));
    expect(dist(h.at("a1") as { x: number; z: number }, spot)).toBeLessThan(NEAR);
  }, 40_000);

  it("marks the world label of an agent on break, and only while it is on break", async () => {
    const h = await mounted({ a1: "working" });
    await seatedAndWaiting(h);
    // Its last work sentence may stay for up to 650 ms (M11.13).
    await expect
      .poll(() => h.labels.getSnapshot().find((r) => r.id === "a1")?.status, POLL)
      .toBe("Waiting");
    expect(h.labels.getSnapshot().find((r) => r.id === "a1")?.onBreak ?? false).toBe(false);
    await intoFirstBreak(h);
    await expect
      .poll(() => h.labels.getSnapshot().find((r) => r.id === "a1")?.onBreak, POLL)
      .toBe(true);
    // The recorded status text is untouched (constitution IV).
    expect(h.labels.getSnapshot().find((r) => r.id === "a1")?.status).toBe("Waiting");
  }, 40_000);

  // roborev 7344: the planner reads the same attention view the city draws (strict applied).
  describe("strict attribution", () => {
    /** Waiting a1 plus an open, heuristically attributed permission request (strict hides it). */
    async function waitingWithHeuristicRequest(h: Harness) {
      await seatedAndWaiting(h);
      const base = stateOf(
        { a1: "waiting" },
        { ids: ["a1"], openedAt: WAITING_SINCE + 5 * SECOND },
      );
      const requests = Object.fromEntries(
        Object.entries(base.requests).map(([id, r]) => [id, { ...r, heuristic: true }]),
      );
      h.apply({ ...base, requests } as unknown as typeof base);
      await h.frames(3);
      h.clock.now = WAITING_SINCE + 125 * SECOND;
      await h.frames(3);
    }

    it("sends a waiting agent on break when strict hides its heuristic needs-you", async () => {
      getSettingsStore().set("strictAttribution", true);
      const h = await mounted({ a1: "working" });
      await waitingWithHeuristicRequest(h);
      // The city shows the agent as Waiting (the request is hidden), and not urgent.
      await expect
        .poll(() => h.labels.getSnapshot().find((r) => r.id === "a1")?.status, POLL)
        .toBe("Waiting");
      expect(h.labels.getSnapshot().find((r) => r.id === "a1")?.urgent ?? false).toBe(false);
      await expect
        .poll(() => h.labels.getSnapshot().find((r) => r.id === "a1")?.onBreak, POLL)
        .toBe(true);
    }, 40_000);

    it("keeps the agent at its desk when strict is off and the request counts", async () => {
      getSettingsStore().set("strictAttribution", false);
      const h = await mounted({ a1: "working" });
      await waitingWithHeuristicRequest(h);
      await expect
        .poll(() => h.labels.getSnapshot().find((r) => r.id === "a1")?.urgent, POLL)
        .toBe(true);
      await new Promise((r) => setTimeout(r, 1500));
      expect(h.labels.getSnapshot().find((r) => r.id === "a1")?.onBreak ?? false).toBe(false);
    }, 40_000);
  });
});
