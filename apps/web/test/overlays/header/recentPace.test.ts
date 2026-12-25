import { describe, expect, it } from "vitest";
import { paceChange } from "../../../src/overlays/header/pace.ts";

// M11.18: the sentence at the foot is held 750 ms, and a request or a failure does not wait.

const change = (eventId: string, kind = "session.started", phase?: string) => ({
  eventId,
  kind,
  ...(phase === undefined ? {} : { phase }),
});

describe("paceChange", () => {
  const first = paceChange(undefined, change("a"), 0);

  it("holds a sentence for 750 ms before painting the newest", () => {
    const held = paceChange(first, change("b"), 200);
    expect(held.change.eventId).toBe("a");
    expect(held.dueAt).toBe(750);
    expect(paceChange(held, change("c"), 750).change.eventId).toBe("c");
  });

  it.each([
    change("r", "request.opened"),
    change("s", "request.resolved"),
    change("f", "session.turn_failed"),
    change("t", "tool_call.finished", "failed"),
  ])("does not hold $kind back", (urgent) => {
    expect(paceChange(first, urgent, 1).change).toBe(urgent);
  });

  it("keeps the moment the sentence was first painted while nothing is newer", () => {
    expect(paceChange(first, change("a"), 500)).toMatchObject({ at: 0 });
  });
});
