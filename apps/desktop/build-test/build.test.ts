// What a build holds, file by file, and that the same tree gives the same build.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import * as ResEdit from "resedit";
import { afterAll, beforeAll, expect, it } from "vitest";
import { privateHomeProblem } from "../../engine/src/config/private-files.ts";
import { type Build, buildDesktop, type Manifest } from "../scripts/pack/build.ts";
import { openCompileCache } from "../scripts/pack/compile-cache.ts";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const scratch = mkdtempSync(join(tmpdir(), "tv-build-test-"));
let first: Build;
let second: Build;
let manifest: Manifest;

const windows = process.platform === "win32";

beforeAll(async () => {
  first = await buildDesktop(root, join(scratch, "one"));
  // Also a way with a space and letters outside ASCII, as a person's own folder may have.
  second = await buildDesktop(root, join(scratch, "two words/f\u00fcrther/down"));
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
      "engine/LICENSE",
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
  // Our own, beside those of what is inside: the LICENSE next to the program is Electron's.
  expect(paths.filter((path) => path.endsWith("licenses/Taskville.txt"))).toHaveLength(1);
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

// The folder of this test is under the temporary folder of this account, which only this account,
// the system and administrators may open. What the build makes there must be the same: nothing in
// it brings a right of its own.
it.runIf(windows)("on Windows, gives no other account a right that its folder does not", () => {
  expect(privateHomeProblem(first.folder, { fresh: true })).toBeUndefined();
});

it.runIf(windows)("names Taskville.exe as ours, with our version and icon", () => {
  const program = readFileSync(join(first.folder, "Taskville.exe"));
  const { entries } = ResEdit.NtExecutableResource.from(ResEdit.NtExecutable.from(program));
  const [version] = ResEdit.Resource.VersionInfo.fromEntries(entries);
  const [language] = version?.getAvailableLanguages() ?? [];
  expect(version?.getStringValues(language as { lang: number; codepage: number })).toMatchObject({
    ProductName: "Taskville",
    FileDescription: "Taskville",
    OriginalFilename: "Taskville.exe",
    ProductVersion: `${manifest.version}.0`,
  });
  const [icons] = ResEdit.Resource.IconGroupEntry.fromEntries(entries);
  expect(icons?.icons.map((icon) => icon.width || 256)).toEqual([16, 32, 48, 64, 256]);
  // The name of the compile cache is out of it: there is one place to put it back.
  expect(() => openCompileCache(program)).not.toThrow();
});
