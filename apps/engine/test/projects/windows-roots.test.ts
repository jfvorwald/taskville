import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createProject, projectTextProblem } from "../../src/projects/index.ts";
import { openStorage } from "../../src/storage/index.ts";

// M13.02: the secret filter judges a `\` path name by name and a `/` path as one run, and one run
// from `\Users\` on reads as a random token. A Windows drive root is therefore written with `\`
// before the filter looks at it. No rule of the filter changes.

const problem = (root: string, platform = "win32") =>
  projectTextProblem({ name: "p", roots: [root] }, platform);
/** Refused written `/` as one run, taken written `\`. */
const AS_ONE_RUN = "C:/Users/JSmith/Work2026/ClientQz9/Kx7Rb";
const LONG_NAME = "q7RzWbBV3pvb94s4XAkT9mLc2Nd8Hf6G";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("a Windows project root and the secret filter", () => {
  it("answers the same for both kinds of slash", () => {
    expect(problem(AS_ONE_RUN)).toBeUndefined();
    expect(problem(AS_ONE_RUN.replaceAll("/", "\\"))).toBeUndefined();
  });

  it("keeps the root in that one form", () => {
    const dir = mkdtempSync(join(tmpdir(), "taskville-roots-"));
    dirs.push(dir);
    const storage = openStorage(join(dir, "taskville.db"));
    createProject(storage, { id: "p", name: "p", roots: [AS_ONE_RUN] }, { platform: "win32" });
    const kept = "C:\\Users\\JSmith\\Work2026\\ClientQz9\\Kx7Rb";
    expect(storage.projects().find((project) => project.id === "p")?.roots).toEqual([kept]);
    expect([...storage.events("p")][0]?.payload).toMatchObject({ roots: [kept] });
    storage.close();
  });

  it("refuses a long random name, says which kind of name and what to do, without repeating it", () => {
    for (const root of [`C:\\dev\\${LONG_NAME}`, `C:/dev/${LONG_NAME}`]) {
      const sentence = problem(root);
      expect(sentence, root).toMatch(
        /looks like it contains a secret: a folder name .*20 characters or more.*random.*Rename/,
      );
      expect(sentence).not.toContain(LONG_NAME);
    }
  });

  it("says of a key or a password that it is one", () => {
    for (const root of ["C:\\dev\\AKIAIOSFODNN7EXAMPLE", "C:/dev/password=Hunter2abc123/x"]) {
      const sentence = problem(root);
      expect(sentence, root).toMatch(
        /contains a secret: a folder name .*key or a password.*Rename/,
      );
      expect(sentence).not.toMatch(/AKIA|Hunter2/);
    }
  });

  it("changes nothing on another system", () => {
    expect(problem(AS_ONE_RUN, "linux")).toBe("The project root looks like it contains a secret");
  });
});
