import { describe, expect, it } from "vitest";
import { localLine } from "../src/redact/context.ts";
import { maskMarker, redactText } from "../src/redact/index.ts";

const credential = ["sk", "-ant-", "synthetic-context-test-1234".repeat(6)].join("");
const physicalBreaks = ["\n", "\r", "\r\n", "\u000b", "\u000c", "\u0085", "\u2028", "\u2029"];

describe("localLine", () => {
  it.each(physicalBreaks)("takes the first physical line across %j", (breakChar) => {
    expect.soft(localLine(`File a report${breakChar}private synthetic tail`)).toBe("File a report");
    expect.soft(localLine(` \t${breakChar}private synthetic tail`)).toBeUndefined();
  });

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

  it("masks chained password commands in a first-line excerpt", () => {
    const input = "Review sshpass -p first123 mysql -phunter42\nprivate synthetic tail";
    const mask = maskMarker("sensitive-value");
    expect(localLine(input)).toBe(`Review sshpass -p ${mask} mysql -p${mask}`);
  });

  it("masks chained password commands with a quoted executable in an excerpt", () => {
    const input = 'Review sshpass -e "mysql" -phunter42\nprivate synthetic tail';
    expect(localLine(input)).toBe(`Review sshpass -e "mysql" -p${maskMarker("sensitive-value")}`);
  });

  it.each([
    ["ANSI-C-quoted assignment", String.raw`MYSQL_PWD=$'orchid\tindigo92' mysql app`],
    ["assignment with an escaped space", String.raw`MYSQL_PWD=orchid\ indigo92 mysql app`],
    ["option with an escaped space", String.raw`mysql -porchid\ indigo92 app`],
    [
      "assignment joined across an apostrophe",
      String.raw`MYSQL_PWD='orchid'\''indigo92' mysql app`,
    ],
    ["SSH with bundled options", String.raw`ssh -vp 2222 host "mysql -p\"orchid indigo\" app"`],
    ["SSH with a quoted executable", String.raw`"ssh" host "mysql -p\"orchid indigo\" app"`],
  ])("protects password fragments in %s", (_name, command) => {
    const secondLine = "private synthetic tail";
    const excerpt = localLine(`${command}\n${secondLine}`) ?? "";
    for (const fragment of ["orchid", "indigo", secondLine]) {
      expect.soft(excerpt).not.toContain(fragment);
    }
  });

  it("keeps the SSH port and host in an ordinary first-line excerpt", () => {
    expect(localLine("ssh -v -p 2222 host\nprivate synthetic tail")).toBe("ssh -v -p 2222 host");
  });

  it("bounds and clips Unicode code points", () => {
    const seedling = "🌱";
    expect(localLine(seedling.repeat(96))).toBe(seedling.repeat(96));
    expect(localLine(seedling.repeat(97))).toBe(`${seedling.repeat(95)}…`);
  });

  it("preserves ordinary Unicode text", () => {
    const line = "Révision 日本語 🏳️‍🌈";
    expect(localLine(line)).toBe(line);
  });

  it.each([
    ["zero-width space before equals", "DB_PASSWORD\u200b="],
    ["word joiner in name", "DB_PASS\u2060WORD="],
    ["soft hyphen in name", "DB_PASS\u00adWORD="],
    ["zero-width no-break space in name", "DB_PASS\ufeffWORD="],
    ["combining grapheme joiner in name", "DB_PASS\u034fWORD="],
    ["variation selector in name", "DB_PASS\ufe0fWORD="],
    ["tab in password", "DB_PASS\tWORD="],
    ["tab after underscore", "DB_\tPASSWORD="],
  ])("protects a sensitive assignment with %s", (_name, assignment) => {
    const secret = "synthetic-quiet-thing";
    expect(redactText(`DB_PASSWORD=${secret}`).text).not.toContain(secret);
    expect(localLine(`${assignment}${secret}`) ?? "").not.toContain(secret);
  });

  describe("Bearer credentials", () => {
    const head = "synthetic-token";
    const tail = "-123456";
    const token = head + tail;

    it.each([
      ["no-break space", `Authorization: Bearer\u00a0${token}`],
      ["narrow no-break space", `Bearer\u202f${token}`],
      ["figure space", `Bearer\u2007${token}`],
      ["braille blank", `Bearer\u2800${token}`],
      ["zero-width space", `Bearer\u200b${token}`],
      ["soft hyphen", `Bearer\u00ad${token}`],
      ["hidden delimiter and split token", `Bearer\u200b${head}\u2060${tail}`],
      ["split scheme and token", `Bea\u2060rer\u200b${head}\u00ad${tail}`],
    ])("protects the token with %s", (_name, input) => {
      expect(redactText(`Authorization: Bearer ${token}`).text).not.toContain(token);
      const excerpt = localLine(input) ?? "";
      expect.soft(excerpt).not.toContain(head);
      expect.soft(excerpt).not.toContain(tail);
    });
  });

  it("masks a credential recognized by a sensitive field name on the next line", () => {
    const secret = "synthetic-quiet-thing";
    const multiline = `{"value":"${secret}",\n"name":"DB_PASSWORD"}`;
    expect(redactText(multiline).text).not.toContain(secret);
    const line = localLine(multiline) ?? "";
    expect(line).not.toContain(secret);
    expect(line).not.toContain("DB_PASSWORD");
  });

  it.each(physicalBreaks)("protects a value when %j precedes its sensitive name", (breakChar) => {
    const secret = "synthetic-quiet-thing";
    const input = `{"value":"${secret}","name":${breakChar}"DB_PASSWORD"}`;
    expect(localLine(input) ?? "").not.toContain(secret);
  });

  it("protects an earlier value when the sensitive name has an invisible character", () => {
    const secret = "synthetic-quiet-thing";
    const clean = `{"value":"${secret}",\n"name":"DB_PASSWORD"}`;
    expect(redactText(clean).text).not.toContain(secret);
    expect(localLine(clean.replace("DB_PASSWORD", "DB_PASS\u200bWORD")) ?? "").not.toContain(
      secret,
    );
  });

  it("keeps the original first-line boundary when a sensitive span crosses it", () => {
    const pem = "-----BEGIN PRIVATE KEY-----\nsynthetic body\n-----END PRIVATE KEY-----";
    const input = `Inspect ${pem} later visible words`;
    expect(redactText(input).text).toBe(`Inspect ${maskMarker("private-key")} later visible words`);
    expect(localLine(input)).toBe(`Inspect ${maskMarker("private-key")}`);
    expect(localLine(` \t\n${pem}`)).toBeUndefined();
  });
});
