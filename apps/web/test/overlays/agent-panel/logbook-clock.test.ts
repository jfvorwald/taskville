import { describe, expect, it } from "vitest";
import { formatTurn } from "../../../src/overlays/agent-panel/live/logbook.ts";

describe("the logbook's clock (M11.59)", () => {
  it("says a turn's time on the cards' 24-hour clock", () => {
    expect(formatTurn(new Date(2026, 0, 2, 14, 5).getTime())).toBe("14:05");
    expect(formatTurn(new Date(2026, 0, 2, 0, 7).getTime())).toBe("00:07");
  });
});
