// How a new build takes the place of the last one in `--out`.
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { replaceBuild } from "../../scripts/pack/publish.ts";

const root = mkdtempSync(join(tmpdir(), "tv-publish-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
let count = 0;

const NAME = "Taskville-test-x64";
const ARCHIVE = `${NAME}.tar.gz`;
const MANIFEST = `${NAME}.manifest.json`;

const out = () => {
  const folder = join(root, String(++count));
  mkdirSync(folder);
  return folder;
};

/** Writes the three things a build leaves, marked with `text`. */
const writes = (text: string) => async (staging: string) => {
  mkdirSync(join(staging, NAME));
  writeFileSync(join(staging, NAME, "program"), text);
  writeFileSync(join(staging, ARCHIVE), text);
  writeFileSync(join(staging, MANIFEST), JSON.stringify({ format: 1, name: NAME, id: text }));
};
const build = (into: string, make = writes("new")) => replaceBuild(into, NAME, ARCHIVE, make);

/** What is in `--out` now. */
const there = (into: string) => ({
  all: readdirSync(into).sort(),
  program: readFileSync(join(into, NAME, "program"), "utf8"),
  archive: readFileSync(join(into, ARCHIVE), "utf8"),
});
const whole = (text: string) => ({
  all: [NAME, MANIFEST, ARCHIVE].sort(),
  program: text,
  archive: text,
});

describe("a new build in --out", () => {
  it("is made apart, and replaces the last one", async () => {
    const into = out();
    await build(into, writes("first"));
    expect(there(into)).toEqual(whole("first"));
    let staged = "";
    await build(into, async (staging) => {
      staged = staging;
      expect(readFileSync(join(into, NAME, "program"), "utf8")).toBe("first");
      await writes("second")(staging);
    });
    expect(staged.startsWith(into)).toBe(true);
    expect(there(into)).toEqual(whole("second"));
  });

  // Windows keeps no mode: there the folder has the access list of the one named by `--out`.
  it.skipIf(process.platform === "win32")(
    "is made in a folder only this account can reach",
    async () => {
      let mode = 0;
      await build(out(), async (staging) => {
        mode = statSync(staging).mode & 0o777;
        await writes("new")(staging);
      });
      expect(mode).toBe(0o700);
    },
  );

  it("leaves the last one as it was when it fails", async () => {
    const into = out();
    await build(into, writes("first"));
    const failing = async (staging: string) => {
      await writes("half")(staging);
      throw new Error("no license");
    };
    await expect(build(into, failing)).rejects.toThrow("no license");
    expect(there(into)).toEqual(whole("first"));
  });

  it("puts the last one back where it cannot be put in its place", async () => {
    const into = out();
    await build(into, writes("first"));
    // The folder is in place by the time the archive is missed.
    const halfway = async (staging: string) => {
      await writes("second")(staging);
      rmSync(join(staging, ARCHIVE));
    };
    await expect(build(into, halfway)).rejects.toThrow(/ENOENT/);
    expect(there(into)).toEqual(whole("first"));
    expect(readFileSync(join(into, MANIFEST), "utf8")).toContain("first");
    // Where there was none before, nothing is left that the next build would take for another's.
    const empty = out();
    await expect(build(empty, halfway)).rejects.toThrow(/ENOENT/);
    expect(readdirSync(empty)).toEqual([]);
  });

  it("is not taken where it names the folder it was made in", async () => {
    const into = out();
    await build(into, writes("first"));
    const naming = async (staging: string) => {
      await writes("second")(staging);
      writeFileSync(join(staging, NAME, "signature"), `made in ${staging}/x`);
    };
    await expect(build(into, naming)).rejects.toThrow(/signature names the folder/);
    expect(there(into)).toEqual(whole("first"));
  });

  it.each([
    ["no manifest", undefined],
    ["a manifest that is not JSON", "nonsense"],
    ["another build's manifest", JSON.stringify({ format: 1, name: "Taskville-other" })],
    ["a manifest of another format", JSON.stringify({ format: 2, name: NAME })],
  ])("does not replace a folder with %s", async (_what, manifest) => {
    const into = out();
    mkdirSync(join(into, NAME));
    writeFileSync(join(into, NAME, "theirs"), "kept");
    if (manifest !== undefined) writeFileSync(join(into, MANIFEST), manifest);
    let made = false;
    const make = async () => {
      made = true;
    };
    await expect(build(into, make)).rejects.toThrow(/no build of ours wrote/);
    expect(made).toBe(false);
    expect(readFileSync(join(into, NAME, "theirs"), "utf8")).toBe("kept");
  });

  it("does not replace somebody's file that has the archive's name", async () => {
    const into = out();
    writeFileSync(join(into, ARCHIVE), "theirs");
    await expect(build(into)).rejects.toThrow(/no build of ours wrote/);
    expect(readFileSync(join(into, ARCHIVE), "utf8")).toBe("theirs");
  });

  it("replaces a link at the manifest's place and never follows it", async () => {
    const into = out();
    const theirs = join(out(), "theirs.json");
    writeFileSync(theirs, "kept");
    symlinkSync(theirs, join(into, MANIFEST));
    await build(into);
    expect(readFileSync(theirs, "utf8")).toBe("kept");
    expect(lstatSync(join(into, MANIFEST)).isFile()).toBe(true);
    expect(there(into)).toEqual(whole("new"));
  });

  it("does not take a linked manifest's word that a folder is ours", async () => {
    const into = out();
    await build(into, writes("first"));
    const elsewhere = join(out(), MANIFEST);
    writeFileSync(elsewhere, readFileSync(join(into, MANIFEST)));
    rmSync(join(into, MANIFEST));
    symlinkSync(elsewhere, join(into, MANIFEST));
    await expect(build(into)).rejects.toThrow(/no build of ours wrote/);
    expect(readFileSync(join(into, NAME, "program"), "utf8")).toBe("first");
  });
});
