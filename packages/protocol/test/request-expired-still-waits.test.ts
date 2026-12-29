import { describe, expect, it } from "vitest";
import { storedPayloadSchemas } from "../src/index.ts";

// M11.58 (#789): an expiry ends a hold. It says, in one optional, additive field, where the request
// still waits all the same.
describe("request.expired stillWaits", () => {
  const schema = storedPayloadSchemas["request.expired"];

  it("accepts yes and possibly next to the request", () => {
    for (const stillWaits of ["yes", "possibly"]) {
      expect(schema.safeParse({ requestId: "req-1", stillWaits }).success, stillWaits).toBe(true);
    }
  });

  it("stays optional, so existing events keep validating", () => {
    expect(schema.safeParse({ requestId: "req-1" }).success).toBe(true);
  });

  it("rejects any other value", () => {
    for (const stillWaits of ["no", "", "YES", null, true]) {
      expect(schema.safeParse({ requestId: "req-1", stillWaits }).success, String(stillWaits)).toBe(
        false,
      );
    }
  });
});
