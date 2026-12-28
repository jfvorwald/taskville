import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, it } from "vitest";
import { openEvidenceStore } from "../../src/evidence/index.ts";
import { openStorage } from "../../src/storage/index.ts";

// Windows paths end at 260 characters unless written with `\\?\`, which SQLite does not add.
describe("databases at a long path", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  it("open, the event log and the evidence alike", () => {
    const base = mkdtempSync(join(tmpdir(), "tv-long-"));
    dirs.push(base);
    const home = join(base, "a".repeat(100), "b".repeat(100), "c".repeat(100));
    mkdirSync(home, { recursive: true });
    openStorage(join(home, "taskville.db")).close();
    openEvidenceStore(join(home, "evidence.db")).close();
  });
});
