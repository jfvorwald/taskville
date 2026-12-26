import { describe, expect, it } from "vitest";
import { displayPath } from "./displayPath.ts";

// The one rule for showing a recorded path (issue #338, made stricter in M11.19, brief 19d):
//   displayPath(path: string, { privacy }: { privacy: boolean }): string
// Privacy off: the path unchanged. Privacy on: no part of any path, however plain or crafted.

const HIDDEN = "a file";
const on = { privacy: true };
const off = { privacy: false };
const long = `/r/${"a".repeat(1990)}/MIDDLE_SENTINEL/${"b".repeat(1990)}/end.ts`;
const PATHS = [
  "/Users/me/app/src/a.ts",
  "notes.md",
  long,
  "/r/a.ts\nconst SENTINEL = 1;",
  "/r/a.ts\r\nrm -rf /",
  "/r/a.ts x",
  ...["\u0000", "\u0007", "\u001b[31m", "\u007f", "‮", "⁦", "‏"].map((bad) => `/r/a${bad}b.ts`),
];

describe("displayPath", () => {
  it("shows no folder, file name or extension under privacy", () => {
    for (const path of PATHS) expect(displayPath(path, on), JSON.stringify(path)).toBe(HIDDEN);
  });

  it("leaves every path unchanged with privacy off", () => {
    for (const path of PATHS) expect(displayPath(path, off)).toBe(path);
  });
});
