import { describe, expect, it } from "vitest";
import { fileSuffix, localQuote, quoted, shownName, wholeFolder } from "../../src/data/privacy.ts";

// M11.13: what may be shown of recorded text (design "Recorded words", "Local evidence").

const TOKEN = `ghp_${"a1B2c3D4e5".repeat(4)}`;

describe("quoted", () => {
  it("quotes the first physical line, marking what it leaves out", () => {
    expect(quoted("Build the client")).toBe("“Build the client”");
    expect(quoted("Build\nthen ship")).toBe("“Build…”");
    for (const separator of ["\r", "\u2028", "\u2029", "\u0085"]) {
      expect(quoted(`Build${separator}ship`)).toBe("“Build…”");
    }
    expect(quoted("Build\n")).toBe("“Build”");
  });

  it("never takes a later line for a blank first one", () => {
    expect(quoted("\nrm -rf /")).toBeUndefined();
    expect(quoted("  \u0000 ")).toBeUndefined();
    expect(quoted("")).toBeUndefined();
  });

  it("masks secrets before it cuts", () => {
    const text = quoted(`${"word ".repeat(17)}${TOKEN} end`);
    expect(text).not.toContain("a1B2");
    expect([...(text ?? "")].length).toBeLessThanOrEqual(99);
    expect(quoted(`echo\n${TOKEN}`)).not.toContain("a1B2");
  });

  it("drops control and bidirectional characters", () => {
    expect(quoted("a\u202Eb\u0007c\u2066d\te")).toBe("“abcd e”");
  });

  it("is bounded to 96 code points without splitting one", () => {
    const text = quoted("😀".repeat(200)) as string;
    expect([...text]).toHaveLength(98);
    expect(text.endsWith("…”")).toBe(true);
    expect(text).not.toMatch(/\p{Cs}/u);
  });
});

describe("localQuote", () => {
  it("applies the excerpt rules of a prompt line or title again", () => {
    expect(localQuote("Sort the kites")).toBe("“Sort the kites”");
    expect(localQuote("password: hunter2")).toBeUndefined();
    expect(localQuote(undefined)).toBeUndefined();
  });
});

describe("shownName", () => {
  it("cleans and bounds a name", () => {
    expect(shownName("a\u0000b\nc\u202Ed")).toBe("abcd");
    expect(shownName("\u0000 ")).toBeUndefined();
    expect(shownName(undefined)).toBeUndefined();
    expect(shownName("x".repeat(80))).toBe(`${"x".repeat(21)}...`);
    expect(shownName(`key ${TOKEN}`)).not.toContain("a1B2");
  });
});

describe("fileSuffix", () => {
  const known = ["/r/src/a/index.ts", "/r/src/b/index.ts", "/r/src/only.ts"];

  it("is the shortest that no other known file ends with", () => {
    expect(fileSuffix("/r/src/only.ts", known)).toBe("only.ts");
    expect(fileSuffix("/r/src/a/index.ts", known)).toBe("a/index.ts");
    expect(fileSuffix("C:\\r\\a\\index.ts", ["C:\\r\\b\\index.ts"])).toBe("a/index.ts");
  });

  it("treats one file under two spellings as one", () => {
    expect(fileSuffix("/r/./src//only.ts", known)).toBe("only.ts");
  });

  it("masks a secret that only shows once unprintable characters are gone", () => {
    const split = `${TOKEN.slice(0, 2)}\u200B${TOKEN.slice(2)}`;
    expect(fileSuffix(`/r/${split}/a.ts`, ["/r/b/a.ts"])).not.toContain("a1B2");
    expect(fileSuffix(`/r/${split}`, [])).not.toContain("a1B2");
  });

  it("keeps two long names apart that differ only by folder", () => {
    const name = `${"long-report-name-".repeat(4)}.ts`;
    const paths = [`/r/alpha/${name}`, `/r/beta/${name}`];
    const [a, b] = paths.map((path) => fileSuffix(path, paths));
    expect(a).not.toBe(b);
    expect(a).toMatch(/^alpha\/….*\.ts$/);
    for (const shown of [a, b] as string[]) expect([...shown].length).toBeLessThanOrEqual(48);
  });

  it("keeps them apart when the folders are long too", () => {
    const name = `${"n".repeat(60)}.ts`;
    const folder = "shared-folder-".repeat(4);
    const paths = [`/r/${folder}one/${name}`, `/r/${folder}two/${name}`];
    const [a, b] = paths.map((path) => fileSuffix(path, paths));
    expect(a).not.toBe(b);
    for (const shown of [a, b] as string[]) expect([...shown].length).toBeLessThanOrEqual(48);
  });

  it("masks, cleans and bounds", () => {
    expect(fileSuffix(`/r/${TOKEN}`, [])).not.toContain("a1B2");
    expect(fileSuffix("/r/a\u202Eb\nc.ts", [])).toBe("abc.ts");
    const long = fileSuffix(`/r/${"n".repeat(500)}.ts`, []);
    expect([...long].length).toBeLessThanOrEqual(48);
    expect(long).toMatch(/…n*\.ts$/);
    expect(fileSuffix("/", [])).toBe("a file");
  });
});

describe("wholeFolder", () => {
  it("keeps all of a folder, with its own spaces", () => {
    const long = `/work/${"nested/".repeat(60)}release  candidate`;
    expect(wholeFolder(long)).toBe(long);
    expect(wholeFolder("/work/a\u0000b\nc")).toBe("/work/abc");
    expect(wholeFolder(" \u0000 ")).toBeUndefined();
    expect(wholeFolder(undefined)).toBeUndefined();
  });

  it("hides whatever is hidden once the spaces are made plain", () => {
    const secret = "a1B2c3D4e5".repeat(3);
    for (const space of [" ", "  ", "\t", "\u00a0", "\u2003", " \u00a0", "\u200b \u3000"]) {
      const folder = wholeFolder(`/work/bearer${space}${secret}/end`);
      expect(folder, JSON.stringify(space)).not.toContain("a1B2");
      expect(folder).toContain("/work/");
    }
    expect(wholeFolder(`/work/${TOKEN}/two  spaces`)).not.toContain("a1B2");
  });
});
