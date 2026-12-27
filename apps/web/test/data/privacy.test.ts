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

  it("is masked whichever of the characters stood for a space", () => {
    const parts = ["one", "bearer", "a1B2c3", "D4e5a1B2", "c3D4e5"];
    for (const [first, second, third, fourth] of [
      ["\n", "\n", "\u200b", "\u200b"],
      ["\u200b", "\n", "\n", "\u0000"],
      [" ", "\u200b", "\n", "\u200b"],
      [" ", " ", "\u0000", "\n"],
    ] as const) {
      const text = [parts[0], first, parts[1], second, parts[2], third, parts[3], fourth, parts[4]];
      expect(shownName(text.join(""), 500), JSON.stringify(text)).not.toMatch(/a1B2|D4e5/u);
    }
  });

  it("ends at the earliest secret of any reading", () => {
    const text = `bearer\u00a0abcdefgh-gh\u200bp_${"a".repeat(36)}`;
    expect(shownName(text, 500)).toMatch(/^bearer \[REDACTED:[a-z-]+\]…$/u);
  });

  it("keeps a name with a few such places, and an emoji made of several", () => {
    expect(shownName(`${"ab\u200b".repeat(8)}cd`, 500)).toBe(`${"ab".repeat(8)}cd`);
    expect(shownName("Fix 👩\u200d💻 login", 500)).toBe("Fix 👩💻 login");
  });

  it("shows nothing of a name with more of them than are tried", () => {
    // Whatever stands behind them can tell of a secret before them, as `login` does here.
    const text = `docker\u200b-p orchid ${"a\u200b".repeat(7)}a lo\u200bgin`;
    expect(shownName(text, 500)).toBeUndefined();
    expect(quoted(text)).toBeUndefined();
    expect(fileSuffix(`/r/${text}`, [])).toBe("a file");
    expect(shownName(`docker\u200b-p orchid a lo\u200bgin`, 500)).not.toContain("orchid");
  });

  it("marks what is left out of a quoted line once", () => {
    expect(quoted(`👩\u200d💻 ghp_${HEAD}${HEAD}\nmore`)).toBe("“👩💻 [REDACTED:github-token]…”");
    expect(quoted("wait…\nmore")).toBe("“wait…”");
    expect(quoted(`${"x".repeat(94)}…${"y".repeat(9)}`)).toBe(`“${"x".repeat(94)}…”`);
  });

  it("knows a secret by a name behind it", () => {
    const text = `{"value":"orchid",\u200b "name":"DB_\u200bPASS\nWORD"}`;
    expect(shownName(text, 500)).toBe('{"value":"[REDACTED:sensitive-value]…');
  });

  it("knows a secret that shows once another in it is masked", () => {
    // The slash ends a password in an address, until the token around it is masked. And only the
    // dropped character sets off the word that names the token.
    const text = "https://me:orchid\u0000token=a1B2/c3D4\n@host";
    expect(shownName(text, 500)).toBe("https://me:[REDACTED:url-password]…");
  });

  it("knows a secret that only plain spaces show", () => {
    const text = "one -----BEGIN PRIVATE  KEY-----\nexample\n-----END PRIVATE  KEY-----\n next";
    expect(shownName(text, 500)).toBe("one [REDACTED:private-key]…");
  });

  it("tries fewer places in a very long name", () => {
    // Every reading of all eight would be 512 million characters.
    expect(shownName(`${"word ".repeat(400_000)}${"cd\u200b".repeat(8)}`)).toBeUndefined();
    expect(shownName(`${"word ".repeat(400_000)}`)).toBe("word word word word w...");
  });

  it("takes a mask set earlier for the letters it may have been", () => {
    expect(shownName("one bearer abcde\n[REDACTED:high-entropy]", 500)).toBe(
      "one bearer [REDACTED:bearer-token]…",
    );
    expect(shownName(`gh\u200bp_a1B2[REDACTED:high-entropy]`, 500)).not.toContain("a1B2");
  });

  it("says that the text ends at a mask, whatever stands before it", () => {
    expect(shownName("/tmp/token=\norchid7", 500)).toBe("/tmp/token=[REDACTED:sensitive-value]…");
  });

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
