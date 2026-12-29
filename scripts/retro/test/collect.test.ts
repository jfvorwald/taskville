import { describe, expect, it } from "vitest";
import { boardUnread } from "../src/collect.ts";

describe("boardUnread", () => {
  it("knows a sign-in that may not read the board, and nothing else", () => {
    const scopes = {
      stderr:
        "gh: Your token has not been granted the required scopes to execute this query. The 'name' field requires one of the following scopes: ['read:project']",
    };
    expect(boardUnread(scopes)).toBe(true);
    expect(boardUnread({ stderr: "gh: Bad credentials (HTTP 401)" })).toBe(false);
    expect(boardUnread(new Error("connect ETIMEDOUT"))).toBe(false);
  });
});
