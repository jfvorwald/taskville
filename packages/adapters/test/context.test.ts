import { describe, expect, it } from "vitest";
import { localLine } from "../src/redact/context.ts";
import { maskMarker, redactText } from "../src/redact/index.ts";

const credential = ["sk", "-ant-", "synthetic-context-test-1234".repeat(6)].join("");

describe("localLine", () => {
  it.each(["\n", "\r", "\r\n", "\u2028", "\u2029", "\u000b", "\u000c"])(
    "takes the first physical line across %j",
    (breakChar) => {
      expect
        .soft(localLine(`File a report${breakChar}private synthetic tail`))
        .toBe("File a report");
      expect.soft(localLine(` \t${breakChar}private synthetic tail`)).toBeUndefined();
    },
  );

  it("omits text when no string was supplied", () => {
    for (const value of [undefined, null, 123, ["synthetic"], { title: "synthetic" }]) {
      expect(localLine(value)).toBeUndefined();
    }
  });

  it("normalizes in-line controls and bidirectional overrides", () => {
    const line = localLine("Review \u0000files \u001b\u202e\u2066today\u2069");
    expect(line).toMatch(/Review.*files.*today/u);
    for (const control of ["\u0000", "\u001b", "\u202e", "\u2066", "\u2069"]) {
      expect(line).not.toContain(control);
    }
  });

  it("masks the entire credential before clipping the first line", () => {
    const line = localLine(`Inspect ${credential} checkpoint`);
    expect(line).toBe(`Inspect ${maskMarker("anthropic-key")} checkpoint`);

    const clipped = localLine(`${"🌱".repeat(88)} ${credential}`);
    expect(clipped).toMatch(/…$/u);
    expect(clipped).not.toContain("sk-ant-");
    expect([...(clipped ?? "")].length).toBeLessThanOrEqual(96);
  });

  it("bounds and clips Unicode code points", () => {
    const seedling = "🌱";
    expect(localLine(seedling.repeat(96))).toBe(seedling.repeat(96));
    expect(localLine(seedling.repeat(97))).toBe(`${seedling.repeat(95)}…`);
  });

  it("masks a credential recognized by a sensitive field name on the next line", () => {
    const secret = "synthetic-quiet-thing";
    const multiline = `{"value":"${secret}",\n"name":"DB_PASSWORD"}`;
    expect(redactText(multiline).text).not.toContain(secret);
    const line = localLine(multiline) ?? "";
    expect(line).not.toContain(secret);
    expect(line).not.toContain("DB_PASSWORD");
  });

  it("keeps the original first-line boundary when a sensitive span crosses it", () => {
    const pem = "-----BEGIN PRIVATE KEY-----\nsynthetic body\n-----END PRIVATE KEY-----";
    const input = `Inspect ${pem} later visible words`;
    expect(redactText(input).text).toBe(`Inspect ${maskMarker("private-key")} later visible words`);
    expect(localLine(input)).toBe(`Inspect ${maskMarker("private-key")}`);
    expect(localLine(` \t\n${pem}`)).toBeUndefined();
  });
});
