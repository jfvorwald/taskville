import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

const root = fileURLToPath(new URL("../../../../", import.meta.url));

// The owner chose it for all of Taskville (#568).
it("is the MIT license, and every package names it", () => {
  expect(readFileSync(join(root, "LICENSE"), "utf8")).toMatch(
    /^MIT License\r?\n\r?\nCopyright \(c\) 2026 Jack Vorwald\r?\n/,
  );
  const packages = execFileSync("git", ["ls-files", "--", "package.json", "*/package.json"], {
    cwd: root,
    encoding: "utf8",
  })
    .split("\n")
    .filter((path) => path !== "" && !path.startsWith("fixtures/"));
  expect(packages.length).toBeGreaterThan(10);
  const others = packages.filter(
    (path) => JSON.parse(readFileSync(join(root, path), "utf8")).license !== "MIT",
  );
  expect(others).toEqual([]);
});
