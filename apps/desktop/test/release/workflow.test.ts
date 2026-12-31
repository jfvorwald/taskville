// The limits of .github/workflows/desktop-release.yml, read from the file: the run cannot be tried
// before it is on main, and this repository is public, so what it uploads is published.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { SYSTEMS } from "../../scripts/release/release.ts";

const read = (path: string) =>
  // Git for Windows may write a file with its own line ends.
  readFileSync(new URL(`../../../../${path}`, import.meta.url), "utf8").replaceAll("\r\n", "\n");

const workflow = read(".github/workflows/desktop-release.yml")
  .split("\n")
  .filter((line) => !/^\s*#/.test(line))
  .join("\n");

/** The lines under a key, down to the next line that is indented no further than the key. */
function block(text: string, key: string, indent: number): string {
  const found = new RegExp(`^ {${indent}}${key}:.*\\n((?:(?: {${indent + 1},}.*)?\\n)*)`, "m").exec(
    `${text}\n`,
  );
  if (found === null) throw new Error(`No ${key}`);
  return found[1] as string;
}

/** An expression of GitHub's, as the file has it. */
const expression = (text: string) => `\${{ ${text} }}`;

const jobs = block(workflow, "jobs", 0);
const names = [...jobs.matchAll(/^ {2}([\w-]+):$/gm)].map((match) => match[1] as string);
const build = block(jobs, "build", 2);
const publish = block(jobs, "publish", 2);
const steps = (job: string) =>
  block(job, "steps", 4)
    .split(/^ {6}- /m)
    .filter(Boolean);
const all = [...steps(build), ...steps(publish)];
/** What each step runs, as a script's text. */
const scripts = all.flatMap((step) => {
  const at = step.search(/^(?: {8})?run: /m);
  if (at < 0) return [];
  const [first, ...rest] = step.slice(at).split("\n");
  const run = (first as string).replace(/^ *run: /, "");
  if (run !== "|") return [run];
  const end = rest.findIndex((line) => !line.startsWith("          "));
  return [rest.slice(0, end < 0 ? rest.length : end).join("\n")];
});
const stepWith = (job: string, text: string) => {
  const found = steps(job).findIndex((step) => step.includes(text));
  if (found < 0) throw new Error(`No step with ${text}`);
  return found;
};

describe("the desktop release run", () => {
  it("is started by hand only", () => {
    const on = block(workflow, "on", 0);
    expect([...on.matchAll(/^ {2}(\S+):/gm)].map((match) => match[1])).toEqual([
      "workflow_dispatch",
    ]);
  });

  it("does not publish unless it is asked to, and is told the version", () => {
    const inputs = block(block(block(workflow, "on", 0), "workflow_dispatch", 2), "inputs", 4);
    expect(block(inputs, "publish", 6)).toMatch(/type: boolean\n/);
    expect(block(inputs, "publish", 6)).toMatch(/default: false\n/);
    expect(block(inputs, "version", 6)).toMatch(/type: string\n/);
    expect(block(inputs, "version", 6)).toMatch(/required: true\n/);
  });

  it("may write to the repository in the one job that publishes", () => {
    expect(names).toEqual(["build", "publish"]);
    expect(block(workflow, "permissions", 0).trim()).toBe("contents: read");
    expect(workflow.match(/: write\b|write-all/g)).toEqual([": write"]);
    expect(block(publish, "permissions", 4).trim()).toBe("contents: write");
    expect(build).not.toContain("permissions:");
    expect(workflow).not.toContain("secrets.");
    // The token that may write is handed to the one step that asks GitHub.
    expect(workflow.match(/github\.token/g)).toHaveLength(1);
    expect(steps(publish).at(-1)).toContain(`GH_TOKEN: ${expression("github.token")}`);
  });

  it("publishes only when asked, and only after all four systems", () => {
    expect(publish).toMatch(/^ {4}if: \$\{\{ inputs\.publish \}\}$/m);
    expect(publish).toMatch(/^ {4}needs: build$/m);
    expect(workflow).not.toMatch(/always\(\)|failure\(\)|cancelled\(\)|continue-on-error/);
    expect(build).toContain("fail-fast: false");
    const systems = [...build.matchAll(/\{ os: ([\w-]+), system: ([\w-]+) \}/g)];
    expect(systems.map((match) => `${match[1]} ${match[2]}`)).toEqual([
      "ubuntu-latest linux-x64",
      "macos-latest darwin-arm64",
      "macos-15-intel darwin-x64",
      "windows-latest win32-x64",
    ]);
    expect(systems.map((match) => match[2])).toEqual(SYSTEMS);
    for (const system of SYSTEMS) {
      const name = system.replace("-", "_");
      expect(block(build, "outputs", 4)).toContain(
        `sha256_${name}: ${expression(`steps.stage.outputs.sha256_${name}`)}`,
      );
      expect(publish).toContain(
        `SHA256_${name.toUpperCase()}: ${expression(`needs.build.outputs.sha256_${name}`)}`,
      );
    }
  });

  it("tells the first step of a build whether it is to be published", () => {
    expect(steps(build)[stepWith(build, "release/main.ts prepare")]).toContain(
      `PUBLISH: ${expression("inputs.publish")}\n`,
    );
  });

  it("uploads nothing unless it publishes, and then for one day", () => {
    const uploads = all.filter((step) => step.includes("upload-artifact"));
    expect(uploads).toHaveLength(1);
    expect(uploads[0]).toMatch(/^ {8}if: \$\{\{ inputs\.publish \}\}$/m);
    expect(uploads[0]).toContain("retention-days: 1\n");
    expect(uploads[0]).toContain(`path: ${expression("steps.stage.outputs.file")}\n`);
    // Nothing else leaves a build job: no cache, no page, no release.
    expect(build).not.toMatch(/\scache: |actions\/cache|gh release|upload-pages/);
  });

  it("proves the archive between the checksum and the upload", () => {
    const order = [
      "release/main.ts prepare",
      "pnpm install",
      "pnpm desktop:build",
      "release/main.ts checksum",
      "pnpm desktop:prove",
      "release/main.ts stage",
      "upload-artifact",
    ].map((text) => stepWith(build, text));
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(steps(build)[stepWith(build, "release/main.ts stage")]).toContain(
      `SHA256: ${expression("steps.checksum.outputs.sha256")}`,
    );
  });

  it("puts no input and no other job's word into a script", () => {
    expect(scripts.length).toBeGreaterThan(8);
    for (const script of scripts) expect(script).not.toMatch(/\$\{\{[^}]*(inputs|needs|github)\./);
  });

  it("installs nothing in the job that may write", () => {
    expect(publish).not.toMatch(/pnpm|npm |npx|\scache: /);
    expect(publish).toContain("package-manager-cache: false");
    const ran = scripts.filter((script) => publish.includes(script));
    expect(ran).toEqual(["node apps/desktop/scripts/release/main.ts publish in"]);
    const checkout = steps(publish)[stepWith(publish, "actions/checkout")] as string;
    expect(block(checkout, "sparse-checkout", 10).split("\n").filter(Boolean)).toEqual([
      "            /apps/desktop/package.json",
      "            /apps/desktop/scripts/release/",
      "            /docs/releases/",
    ]);
  });

  it("takes every action by a commit that the other runs use, and keeps no token", () => {
    const used = [...workflow.matchAll(/uses: (\S+)/g)].map((match) => match[1] as string);
    const known = `${read(".github/workflows/ci.yml")}\n${read(".github/workflows/release.yml")}`;
    for (const action of used) {
      expect(action).toMatch(/^[\w./-]+@[0-9a-f]{40}$/);
      expect(known).toContain(`uses: ${action}`);
    }
    for (const step of all.filter((one) => one.includes("actions/checkout"))) {
      expect(step).toContain("persist-credentials: false");
    }
  });
});
