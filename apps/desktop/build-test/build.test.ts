// What a build holds, file by file, and that the same tree gives the same build.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, expect, it } from "vitest";
import { type Build, buildDesktop, type Manifest } from "../scripts/pack/build.ts";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const scratch = mkdtempSync(join(tmpdir(), "tv-build-test-"));
let first: Build;
let second: Build;
let manifest: Manifest;

beforeAll(async () => {
  first = await buildDesktop(root, join(scratch, "one"));
  second = await buildDesktop(root, join(scratch, "two/further/down"));
  manifest = JSON.parse(readFileSync(first.manifest, "utf8")) as Manifest;
});
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

it("gives the same files with the same hashes and modes wherever it is made", () => {
  const other = JSON.parse(readFileSync(second.manifest, "utf8")) as Manifest;
  expect(other.files).toEqual(manifest.files);
  expect(other.id).toBe(manifest.id);
});

it.runIf(process.platform === "linux")("and, on Linux, the same archive byte for byte", () => {
  expect(readFileSync(second.archive).equals(readFileSync(first.archive))).toBe(true);
});

it("packs our files and no others", () => {
  const prefix = process.platform === "darwin" ? "Taskville.app/Contents/Resources/" : "resources/";
  const ours = manifest.files
    .filter((entry) => entry.sha256 !== undefined && entry.path.startsWith(`${prefix}app/`))
    .map((entry) => entry.path.slice(`${prefix}app/`.length))
    // The web client is Vite's own names; only their kinds are fixed.
    .filter((path) => !/^engine\/web\/assets\/[\w-]+\.(js|css|wav|woff2|png|svg)$/.test(path));
  const hooks = execFileSync("git", ["ls-files", "apps/cli/hooks"], { cwd: root, encoding: "utf8" })
    .split("\n")
    .filter(Boolean)
    .map((path) => path.replace("apps/cli/", "engine/"));
  const page = execFileSync("git", ["ls-files", "apps/desktop/src/shell/page"], {
    cwd: root,
    encoding: "utf8",
  })
    .split("\n")
    .filter(Boolean);
  expect(ours.sort()).toEqual(
    [
      "package.json",
      "entry.js",
      "environment.js",
      "guard.js",
      "icon.png",
      "apps/desktop/src/shell/main.js",
      ...page,
      "apps/web/src/styles/tokens.css",
      "engine/bin/taskville.js",
      "engine/package.json",
      "engine/release.json",
      "engine/web/index.html",
      ...hooks,
    ].sort(),
  );
});

it("holds no test, document, source or map anywhere", () => {
  const unwanted = manifest.files.filter((entry) =>
    /(^|\/)(tests?|__tests__|fixtures|e2e|docs|specs)\/|\.(test|spec)\.|\.(map|ts|tsx|md)$/.test(
      entry.path,
    ),
  );
  expect(unwanted).toEqual([]);
});

it("takes the licenses of what is inside with it", () => {
  const paths = manifest.files.map((entry) => entry.path);
  for (const name of ["licenses/LICENSE", "licenses/LICENSES.chromium.html"]) {
    const linux = name.replace("licenses/", "");
    expect(paths).toContain(
      process.platform === "darwin" ? `Taskville.app/Contents/Resources/${name}` : linux,
    );
  }
  expect(paths.filter((path) => path.endsWith("licenses/NOTICES.txt"))).toHaveLength(1);
  expect(
    paths.filter(
      (path) => path.endsWith("resources/node/LICENSE") || path.endsWith("Resources/node/LICENSE"),
    ),
  ).toHaveLength(1);
});

// Windows has no such bits: what keeps others out there comes with the Windows build.
it.runIf(process.platform !== "win32")("lets neither group nor others change anything", () => {
  expect(manifest.files.filter((entry) => (entry.mode ?? 0) & 0o022)).toEqual([]);
});
