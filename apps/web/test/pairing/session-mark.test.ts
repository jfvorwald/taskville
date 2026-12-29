// The page says whether it holds a session in one attribute, `data-session` on the document. The
// desktop app reads it: content on the page does not say that it is paired.
import { describe, expect, it } from "vitest";
import { sessionMark } from "../../src/pairing/pair.ts";

describe("sessionMark", () => {
  it.each(["checking", "unpaired"] as const)("is %s", (status) => {
    expect(sessionMark({ status })).toBe(status);
  });

  it("is paired, and never carries the secret", () => {
    expect(sessionMark({ status: "paired", secret: "s3cret" })).toBe("paired");
  });

  it.each(["invalid_code", "network", "pairing_network", "storage"] as const)(
    "names why it failed: %s",
    (reason) => {
      expect(sessionMark({ status: "failed", reason, keyListener: true })).toBe(reason);
    },
  );
});
