// What is in a built folder, what may not be in it, and who may change it.
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { closeModes, listing, problemsOf } from "../../scripts/pack/listing.ts";

const root = mkdtempSync(join(tmpdir(), "tv-listing-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const posix = process.platform !== "win32";

describe.skipIf(!posix)("the modes of a built folder", () => {
  it("leave nothing for group or others to write, whatever made it", () => {
    const dir = join(root, "modes");
    mkdirSync(join(dir, "sub"), { recursive: true });
    writeFileSync(join(dir, "sub/data"), "x");
    writeFileSync(join(dir, "sub/run"), "x");
    chmodSync(dir, 0o777);
    chmodSync(join(dir, "sub"), 0o775);
    chmodSync(join(dir, "sub/data"), 0o666);
    chmodSync(join(dir, "sub/run"), 0o4775);
    symlinkSync("sub/data", join(dir, "link"));
    closeModes(dir);
    const mode = (path: string) => statSync(join(dir, path)).mode & 0o7777;
    expect([mode("."), mode("sub"), mode("sub/data"), mode("sub/run")]).toEqual([
      0o755, 0o755, 0o644, 0o755,
    ]);
    expect(listing(dir).filter((entry) => (entry.mode ?? 0) & 0o022)).toEqual([]);
  });
});

describe("the listing", () => {
  it("names every file with its size and hash, in one order", () => {
    const dir = join(root, "list");
    mkdirSync(join(dir, "b"), { recursive: true });
    writeFileSync(join(dir, "b/two"), "2");
    writeFileSync(join(dir, "a"), "one");
    const files = listing(dir).filter((entry) => entry.sha256 !== undefined);
    expect(files.map((entry) => [entry.path, entry.size])).toEqual([
      ["a", 3],
      ["b/two", 1],
    ]);
    expect(files[0]?.sha256).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe("what may not be packed", () => {
  const machine = { paths: ["/home/someone", "/work/checkout"] };
  const problems = (path: string, text = "") =>
    problemsOf([{ path, content: Buffer.from(text) }], machine);

  it.each([
    "app/test/a.js",
    "app/tests/a.js",
    "app/fixtures/a.json",
    "app/docs/a.html",
    "app/e2e/a.js",
    "app/a.test.js",
    "app/a.spec.js",
    "app/a.js.map",
    "app/a.ts",
    "app/README.md",
    "app/.env",
    "app/.git/config",
  ])("is %s", (path) => {
    expect(problems(path)).toEqual([expect.stringContaining(path)]);
  });

  it("is a file that names a folder of this computer", () => {
    expect(problems("app/a.js", "const at = '/home/someone/x';")).toEqual([
      expect.stringContaining("app/a.js"),
    ]);
    expect(problems("app/a.js", "// from file:///work/checkout/apps")).toHaveLength(1);
    expect(problems("app/a.js", "//# sourceMappingURL=data:x")).toHaveLength(1);
  });

  it("is not an ordinary file", () => {
    expect(problems("app/engine/bin/taskville.js", "const p = '../../node';")).toEqual([]);
    expect(problems("licenses/NOTICES.txt", "Copyright someone")).toEqual([]);
  });
});
