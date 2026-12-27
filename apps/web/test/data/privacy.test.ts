import { describe, expect, it } from "vitest";
import { fileSuffix, localQuote, quoted, shownName } from "../../src/data/privacy.ts";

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

describe("a secret beside a character that is dropped (M11.37)", () => {
  const [HEAD, TAIL] = ["a1B2c3D4e5".repeat(2), "Zz9Yy8Xx7W".repeat(2)];
  const BREAKS = ["\n", "\r", "\r\n", "\n\n", "\v", "\f", "\u0085", "\u2028", "\u2029"];
  const DROPPED = [...BREAKS, "\t", "\u0000", "\u001f", "\u200b", "\u{e0020}"];

  it.each([" ", "\u00a0", ...DROPPED])("is masked behind %j as behind a space", (space) => {
    const text = `/work/bearer${space}${HEAD}`;
    expect(shownName(text, 500)).toMatch(/bearer ?\[REDACTED:bearer-token\]…?$/u);
    expect(fileSuffix(text, [], 500)).not.toContain("a1B2");
    expect(quoted(`send ${text}`)).not.toContain("a1B2");
  });

  const NAMES = ["bearer ", "password: ", "token=", "--api-key ", "sk-ant-api03-", "ghp_"];
  const wrapped = NAMES.flatMap((name) =>
    ["", ...DROPPED].flatMap((before) => DROPPED.map((within) => [name, before, within] as const)),
  );
  it.each(wrapped)("is masked whole after %j%j, wrapped by %j", (name, before, within) => {
    const text = `${name}${before}${HEAD}${within}${TAIL}`;
    expect(shownName(text, 500)).not.toMatch(/a1B2|Zz9Y/u);
    expect(fileSuffix(text, [], 500)).not.toMatch(/a1B2|Zz9Y/u);
  });

  const INLINE = ["\u0000", "\u001f", "\u200b", "\u{e0020}"];
  it.each(NAMES.flatMap((name) => INLINE.map((within) => [name, within] as const)))(
    "is masked whole in a quoted line after %j, wrapped by %j",
    (name, within) => {
      expect(quoted(`${name}${HEAD}${within}${TAIL}\nmore`)).not.toMatch(/a1B2|Zz9Y/u);
    },
  );

  it("counts what the engine has masked already", () => {
    expect(shownName(`/work/[REDACTED:bearer-token]\n${TAIL}`, 500)).toBe(
      "/work/[REDACTED:bearer-token]…",
    );
  });

  it("ends the text: what follows may be more of it, or name the next one", () => {
    const text = `one ghp_${HEAD}${HEAD}\u200bbearer ${TAIL} end`;
    expect(shownName(text, 500)).toBe("one [REDACTED:github-token]…");
    expect(quoted(text)).toBe("“one [REDACTED:github-token]…”");
  });

  it("leaves the rest alone where there is no such character, or no secret", () => {
    expect(shownName(`ghp_${HEAD}${HEAD} end`, 500)).toBe("[REDACTED:github-token] end");
    expect(quoted(`ghp_${HEAD}${HEAD} end\nmore`)).toBe("“[REDACTED:github-token] end…”");
    expect(shownName("release\ncandidate")).toBe("releasecandidate");
    expect(shownName("a\u2028b c")).toBe("ab c");
  });
});
