import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { digestOf, newRigKey, sameDigest } from "../src/keys.ts";

describe("a rig key", () => {
  it("is tvw_ and 32 random bytes as base64url, different every time", () => {
    const keys = Array.from({ length: 50 }, newRigKey);
    for (const key of keys) {
      expect(key).toMatch(/^tvw_[A-Za-z0-9_-]{43}$/);
      expect(Buffer.from(key.slice(4), "base64url")).toHaveLength(32);
    }
    expect(new Set(keys).size).toBe(50);
  });

  it("is kept as its SHA-256 in hex", async () => {
    const key = newRigKey();
    expect(await digestOf(key)).toBe(createHash("sha256").update(key).digest("hex"));
  });

  it("is compared as a whole digest", () => {
    const digest = "ab".repeat(32);
    expect(sameDigest(digest, digest)).toBe(true);
    expect(sameDigest(digest, `${digest.slice(0, -1)}c`)).toBe(false);
    expect(sameDigest(digest, `c${digest.slice(1)}`)).toBe(false);
    expect(sameDigest(digest, digest.slice(0, -1))).toBe(false);
    expect(sameDigest(digest, "")).toBe(false);
  });
});
