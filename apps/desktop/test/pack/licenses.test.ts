// The notices of the packages inside a build.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { notices, packageDirs } from "../../scripts/pack/licenses.ts";

const root = mkdtempSync(join(tmpdir(), "tv-licenses-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

/** A package as pnpm lays it out. */
function pkg(name: string, files: Record<string, string>, more: object = {}): string {
  const dir = join(
    root,
    "node_modules/.pnpm",
    `${name.replace("/", "+")}@1.0.0`,
    "node_modules",
    name,
  );
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "package.json"),
    JSON.stringify({ name, version: "1.0.0", license: "MIT", ...more }),
  );
  for (const [file, text] of Object.entries(files)) writeFileSync(join(dir, file), text);
  return dir;
}

const tools = { vite: join(root, "tool/vite"), rolldown: join(root, "tool/rolldown") };

describe("the packages of a build", () => {
  it("are found from the modules that went into it, once each", () => {
    const one = pkg("one", { LICENSE: "one's" });
    const two = pkg("@scope/two", { "LICENSE.md": "two's" });
    expect(
      packageDirs(
        [
          join(one, "index.js"),
          `${join(one, "lib/more.js")}?commonjs-proxy`,
          `\0${join(two, "a.js")}`,
          join(root, "apps/cli/src/main.ts"),
        ],
        tools,
      ),
    ).toEqual([two, one].map((dir) => dir.replaceAll("\\", "/")).sort());
  });

  it("include the tools whose code they carry", () => {
    expect(packageDirs(["\0vite/preload-helper.js", "\0rolldown/runtime.js"], tools)).toEqual(
      [tools.rolldown, tools.vite].sort(),
    );
    expect(packageDirs(["\0commonjsHelpers.js"], tools)).toEqual([tools.vite]);
  });

  it("refuse a module made by nobody known", () => {
    expect(() => packageDirs(["\0who/knows.js"], tools)).toThrow(/who\/knows/);
  });
});

describe("the notices", () => {
  it("hold each package's own texts, in one order", () => {
    const b = pkg("b-pkg", { LICENSE: "terms of b\r\n", NOTICE: "with thanks" });
    const a = pkg("a-pkg", { "license-MIT": "terms of a" }, { license: "Apache-2.0" });
    const text = notices([b, a]);
    expect(text.indexOf("a-pkg 1.0.0 (Apache-2.0)")).toBeGreaterThan(-1);
    expect(text.indexOf("a-pkg")).toBeLessThan(text.indexOf("b-pkg"));
    expect(text).toContain("terms of b\n");
    expect(text).toContain("with thanks");
    expect(text).not.toContain("\r");
    expect(text).not.toContain(root);
    expect(notices([a, b])).toBe(text);
  });

  it("take a text of ours where a package ships none", () => {
    const bare = pkg("bare", {});
    const extra = join(root, "extra");
    mkdirSync(extra, { recursive: true });
    writeFileSync(join(extra, "bare@1.0.0.txt"), "found upstream");
    expect(notices([bare], extra)).toContain("found upstream");
    expect(() => notices([pkg("bare", {}, { version: "2.0.0" })], extra)).toThrow(/bare 2\.0\.0/);
  });

  it("fail for a package with no license text", () => {
    const bare = pkg("no-text", { "README.md": "MIT, trust me" });
    expect(() => notices([bare])).toThrow(/no-text 1\.0\.0 has no license text/);
  });
});
