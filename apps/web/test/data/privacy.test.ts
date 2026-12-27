import { describe, expect, it } from "vitest";
import { redactText } from "../../../../packages/adapters/src/redact/text.ts";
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

describe("a secret and a character that is dropped, in one name (M11.37)", () => {
  const [HEAD, TAIL] = ["a1B2c3D4e5".repeat(2), "Zz9Yy8Xx7W".repeat(2)];
  const BREAKS = ["\n", "\r", "\r\n", "\n\n", "\v", "\f", "\u0085", "\u2028", "\u2029"];
  const INLINE = ["\u0000", "\u001f", "\u200b", "\u{e0020}"];
  const DROPPED = [...BREAKS, "\t", ...INLINE];

  const nothingOf = (text: string) => {
    expect(shownName(text, 500), JSON.stringify(text)).toBeUndefined();
    expect(fileSuffix(`/r/${text}`, [], 500), JSON.stringify(text)).toBe("a file");
  };

  it.each(DROPPED)("shows nothing where %j may stand for a space", (space) => {
    nothingOf(`/work/bearer${space}${HEAD}`);
    expect(quoted(`send /work/bearer${space}${HEAD}`) ?? "").not.toContain("a1B2");
  });

  const NAMES = ["bearer ", "password: ", "token=", "--api-key ", "sk-ant-api03-", "ghp_"];
  const wrapped = NAMES.flatMap((name) =>
    ["", ...DROPPED].flatMap((before) => DROPPED.map((within) => [name, before, within] as const)),
  );
  it.each(wrapped)("shows nothing after %j%j, wrapped by %j", (name, before, within) => {
    nothingOf(`${name}${before}${HEAD}${within}${TAIL}`);
  });

  it.each(NAMES.flatMap((name) => INLINE.map((within) => [name, within] as const)))(
    "quotes no part of it after %j, wrapped by %j",
    (name, within) => {
      const line = quoted(`${name}${HEAD}${within}${TAIL}\nmore`) ?? "";
      expect(line).not.toMatch(/a1B2|Zz9Y/u);
    },
  );

  it.each([
    // Some of the characters stand for a space, and others for nothing.
    `one\nbearer\na1B2c3\u200bD4e5a1B2\u200bc3D4e5`,
    `one\u200bbearer\na1B2c3\nD4e5a1B2\u0000c3D4e5`,
    `one bearer\u200ba1B2c3\nD4e5a1B2\u200bc3D4e5a1B2c3D4e5`,
    // One secret holds another, or is known by a word behind it, or by plain spaces alone.
    `bearer\u00a0abcdefgh-gh\u200bp_${"a".repeat(36)}`,
    `{"value":"orchid",\u200b "name":"DB_\u200bPASS\nWORD"}`,
    "docker\u200b-p orchid a lo\u200bgin",
    "one -----BEGIN PRIVATE  KEY-----\nexample\n-----END PRIVATE  KEY-----\n next",
    "https://me:orchid\u0000token=a1B2/c3D4\n@host",
    // A line break with its indentation, one that ends a command, and a space that is cut off.
    `ghp_${HEAD}\n    ${HEAD}`,
    `ghp_${HEAD} \u200b ${HEAD}`,
    "sshpass\nmysql\n-porchid",
    "docker -p orchid login\\\n ",
    // Known only with its own spaces, or without the folder in front of it.
    "docker x\\  -p orchid lo\ngin",
    "docker x\\  \u200b -p orchid lo\ngin",
    "/tmp/AKIA12345678\nABCDEFGH",
    "C:\\tmp\\AKIA12345678\u200bABCDEFGH\\a.ts",
    // The engine masked a part of it, and what is left may be the rest.
    `/work/[REDACTED:bearer-token]\n${TAIL}`,
    "one bearer abcde\n[REDACTED:high-entropy]",
    "/tmp/AKIAQ7W9E2\n[REDACTED:high-entropy]",
    "/tmp/\u200bQ7W9\u200bE2x-[REDACTED:high-entropy]",
    // A whole one, with the character somewhere else.
    `Fix 👩\u200d💻 ghp_${HEAD}${HEAD}`,
  ])("shows nothing of %j", nothingOf);

  it.each(DROPPED)("shows nothing where a backslash stands before %j", (within) => {
    nothingOf(`docker login \\${within} -p orchid`);
    nothingOf(`docker login \\ ${within}-p orchid`);
    nothingOf(`release\\${within}candidate`);
  });

  // Every gap of up to three characters, read in every way a person could read it.
  const GAPS = [" ", "\t", "\n", "\r\n", "\u200b"].flatMap((a, _, all) => [
    [a],
    ...all.flatMap((b) => [[a, b], ...all.map((c) => [a, b, c])]),
  ]);
  const dropped = (gap: string[]) => gap.some((unit) => unit !== " ");
  const readings = (gap: string[]) =>
    gap.reduce<string[]>(
      (so, unit) => {
        const ways = unit === " " ? [" "] : unit === "\u200b" ? ["", " "] : ["", " ", unit];
        return so.flatMap((one) => ways.map((way) => one + way));
      },
      [""],
    );
  it.each([
    ["docker login \\", "-p orchid"],
    ["docker login", "-p orchid"],
    ["docker login -p", "orchid"],
    ["mysql \\", "-porchid"],
    ["sshpass -p", "orchid mysql"],
    ["curl -u", "me:orchid https://x.example"],
    ["https://me:or", "chid@host/x"],
    ["export API_TOKEN=", "orchid"],
    ["bearer", HEAD],
    [`ghp_${HEAD}`, HEAD],
    ["-----BEGIN PRIVATE", "KEY-----\nexample\n-----END PRIVATE KEY-----"],
  ])("shows nothing of %j and %j if they hold a secret with any gap between them", (a, b) => {
    const holding = GAPS.filter(dropped).filter((gap) =>
      readings(gap).some((way) => redactText(`${a}${way}${b}`).spans.length > 0),
    );
    expect(holding.length).toBeGreaterThan(0);
    const shown = holding.map((gap) => `${a}${gap.join("")}${b}`).filter((name) => shownName(name));
    expect(shown).toEqual([]);
  });

  it("shows nothing of a name that cannot be read in every way", () => {
    nothingOf(`docker\u200b-p orchid ${"a\u200b".repeat(7)}a lo\u200bgin`);
    nothingOf(`${"word ".repeat(400_000)}${"cd\u200b".repeat(8)}`);
    nothingOf("a\n".repeat(1_000_000));
  });

  it("leaves the rest alone where there is no such character, or no secret", () => {
    expect(shownName(`ghp_${HEAD}${HEAD} end`, 500)).toBe("[REDACTED:github-token] end");
    expect(quoted(`ghp_${HEAD}${HEAD} end\nmore`)).toBe("“[REDACTED:github-token] end…”");
    expect(shownName("release\ncandidate")).toBe("releasecandidate");
    expect(shownName("a\u2028b c")).toBe("ab c");
    expect(shownName(`${"ab\u200b".repeat(8)}cd`, 500)).toBe(`${"ab".repeat(8)}cd`);
    expect(shownName("Fix 👩\u200d💻 login", 500)).toBe("Fix 👩💻 login");
    expect(shownName("word ".repeat(400_000))).toBe("word word word word w...");
  });
});
