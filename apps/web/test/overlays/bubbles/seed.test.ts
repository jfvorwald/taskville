import { describe, expect, it } from "vitest";
import { BUBBLE_TURN_MS } from "../../../src/city/breaks/types.ts";
import { bubbleCandidates } from "../../../src/overlays/bubbles/candidates.ts";
import { selectBubblesWithBreaks } from "../../../src/overlays/bubbles/chatter.ts";
import type { SeedOf } from "../../../src/overlays/bubbles/select.ts";
import { pickActivityLine, pickBanterLine } from "../../../src/quips/banter.ts";
import { pickQuip } from "../../../src/quips/index.ts";
import { quipVisibleAt } from "../../../src/quips/schedule.ts";

// M11.18 (#586, from the review of #591): the city tells apart projects that share an ID, but a
// quip is seeded from the IDs the project itself records, so that one wait says the same thing
// live and in History.

const T0 = Date.parse("2026-11-01T10:00:00.000Z");
const theme = "cyberpunk";
const scoped = (id: string) => JSON.stringify(["beta", id]);
const plain = (id: string) => (id.startsWith("[") ? (JSON.parse(id) as string[])[1] : id);
const seedOf: SeedOf = (agentId, eventId) => ({
  agentId: plain(agentId),
  eventId: plain(eventId),
});

const record = (agentId: string, requestId: string) => ({
  agentId,
  level: "needs_you" as const,
  kind: "permission" as const,
  since: new Date(T0).toISOString(),
  requestId,
  heuristic: false,
});

const nothing = { conversations: [], agents: new Map(), chatterEnabled: true };

describe("quips seeded from the project's own IDs", () => {
  it("shows a wait at the same moments, with the same line, as its recording does", () => {
    // Moments up to ten minutes on, so that the later, seeded windows are compared too.
    for (let now = T0; now < T0 + 600_000; now += 1000) {
      const recorded = bubbleCandidates([record("lead", "r1")], {}, now);
      const live = bubbleCandidates(
        [record(scoped("lead"), scoped("r1"))],
        { [scoped("r1")]: { toolName: "Bash" } },
        now,
        undefined,
        seedOf,
      );
      expect(live.length, `${now - T0} ms`).toBe(recorded.length);
      expect(live.length === 1).toBe(
        quipVisibleAt({ agentId: "lead", eventId: "r1", sinceMs: T0 }, now),
      );
    }
    const live = bubbleCandidates(
      [record(scoped("lead"), scoped("r1"))],
      { [scoped("r1")]: { toolName: "Bash" } },
      T0,
      undefined,
      seedOf,
    );
    const [bubble] = selectBubblesWithBreaks(live, nothing, {
      selectedAgentId: undefined,
      now: T0,
      theme,
      seedOf,
    });
    // Still the city's own agent, with the recording's line.
    expect(bubble.agentId).toBe(scoped("lead"));
    expect(bubble.fact).toBe("Needs OK: Bash");
    expect(bubble.line).toBe(
      pickQuip({ agentId: "lead", eventId: "r1", level: "needs_you", theme }),
    );
  });

  it("says the same on a break, alone or in conversation", () => {
    const agents = new Map([
      [
        scoped("lead"),
        { activity: "bar" as const, siteId: null, spot: 0, startedAt: T0, endsAt: T0 + 200_000 },
      ],
    ]);
    const options = { selectedAgentId: scoped("lead"), now: T0, theme, seedOf };
    const [alone] = selectBubblesWithBreaks([], { ...nothing, agents }, options);
    expect(alone.line).toBe(
      pickActivityLine({ agentId: "lead", activity: "bar", startedAt: T0, theme }),
    );
    for (const turn of [0, 1, 2, 3]) {
      const conversation = {
        a: scoped("lead"),
        b: scoped("mate"),
        siteId: "bar-1",
        turn,
        turnStartedAt: T0 + turn * BUBBLE_TURN_MS,
      };
      const [said] = selectBubblesWithBreaks(
        [],
        { ...nothing, conversations: [conversation] },
        { ...options, selectedAgentId: undefined },
      );
      const own = pickBanterLine({
        conversation: { ...conversation, a: "lead", b: "mate" },
        theme,
      });
      expect(said.line).toBe(own.line);
      expect(said.agentId).toBe(scoped(own.speakerId));
    }
  });
});
