// M13.02: whether a session's folder lies inside the root being imported, for forms of the folder
// that the plain comparison got wrong.

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  completeSession,
  jsonl,
} from "../../../../../packages/adapters/test/claude-code/transcripts/fixtures.ts";
import { createTranscriptImporter } from "../../../src/importers/transcripts/index.ts";
import type { ImportCounts } from "../../../src/importers/types.ts";

let dir = "";
const saved = process.env.CLAUDE_CONFIG_DIR;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "taskville-forms-"));
  process.env.CLAUDE_CONFIG_DIR = dir;
});
afterEach(() => {
  if (saved === undefined) delete process.env.CLAUDE_CONFIG_DIR;
  else process.env.CLAUDE_CONFIG_DIR = saved;
  rmSync(dir, { recursive: true, force: true });
});

/** Imports one session that ran in `cwd`, from the root `root`. */
async function importOne(root: string, cwd: string, platform?: string): Promise<ImportCounts> {
  const folder = join(dir, "projects", root.replace(/[^A-Za-z0-9]/g, "-"));
  mkdirSync(folder, { recursive: true });
  const lines = completeSession().map((line) =>
    typeof line === "string" ? line : { ...(line as object), cwd },
  );
  writeFileSync(join(folder, "session.jsonl"), jsonl(lines));
  const run = createTranscriptImporter(platform === undefined ? {} : { platform }).run({
    projectId: "demo",
    root,
    signal: new AbortController().signal,
    progress: () => {},
  });
  for (;;) {
    const next = await run.next();
    if (next.done) return next.value;
  }
}

describe("a Windows folder", () => {
  it.each(["C:\\work\\app\\src", "\\\\?\\C:\\work\\app\\src", "c:/WORK/app"])(
    "is inside its root when written %s",
    async (cwd) => {
      const counts = await importOne("C:\\work\\app", cwd, "win32");

      expect([counts.skipped, counts.imported > 0]).toEqual([0, true]);
    },
  );

  it.each(["\\\\?\\C:\\work\\other", "C:\\work\\app2", "\\\\?\\C:\\work\\app\\..\\x"])(
    "is outside it as %s",
    async (cwd) => {
      const counts = await importOne("C:\\work\\app", cwd, "win32");

      expect([counts.skipped, counts.imported]).toEqual([1, 0]);
    },
  );
});

describe("a long folder the filter masks", () => {
  // On Windows the folder rules refuse a folder over 4,096 UTF-16 units, as they do for a hook.
  it.runIf(process.platform !== "win32")(
    "is judged whole when only its count of UTF-16 units passes the limit",
    async () => {
      const root = join(dir, "My Work");
      // 2,100 code points, 4,200 UTF-16 units: under the limit of 4,096 code points.
      const cwd = join(root, "q7RzWbBV3pvb94s4XAkT9mLc2Nd8Hf6G", "\u{1D538}".repeat(2100));

      const counts = await importOne(root, cwd);

      expect([counts.skipped, counts.imported > 0]).toEqual([0, true]);
    },
  );
});
