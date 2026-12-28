import { describe, expect, it } from "vitest";
import { toMinute, toSecond } from "../../src/watch/time.ts";

// The domain makes these by hand; here they are held against Date.

describe("the times a watch is sent", () => {
  const instants = [
    "1970-01-01T00:00:00Z",
    "2000-02-29T23:59:59.999Z",
    "2100-02-28T23:59:59Z",
    "2100-03-01T00:00:00Z",
    "2025-12-31T23:30:00-02:00",
    "2026-01-01T00:30:00+05:45",
    "1969-12-31T23:59:59.5Z",
    // Every 1,000th hour or so from 1998, over more than a century.
    ...Array.from({ length: 1000 }, (_, n) => new Date(9e11 + n * 3_607_010_007).toISOString()),
  ];

  it("are the instant in UTC, the rest of a second or a minute dropped", () => {
    for (const at of instants) {
      const whole = new Date(Math.floor(Date.parse(at) / 1000) * 1000).toISOString();
      expect(toSecond(at), at).toBe(`${whole.slice(0, 19)}Z`);
      expect(toMinute(at), at).toBe(`${whole.slice(0, 16)}Z`);
    }
  });
});
