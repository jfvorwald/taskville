import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  completeSession,
  jsonl,
} from "../../../../../packages/adapters/test/claude-code/transcripts/fixtures.ts";
import { ImportJobs, registerImportRoutes } from "../../../src/importers/index.ts";
import { createTranscriptImporter } from "../../../src/importers/transcripts/index.ts";
import { bearer, CLI_TOKEN, HOST, postJson } from "../../http/helpers.ts";
import { addProject, BASE, bootInProcess, type Engine } from "../../stream/helpers.ts";

// M13.02: a session's folder is compared with the project's root as it was read, and only what is
// stored or sent is masked. A folder the filter masks from inside the root onwards (here the run
// `Work/<random>`; on Windows `\Users\<name>\...`) is not inside any root once masked, which made
// the importer skip the whole file as outside the root.

const RANDOM = "q7RzWbBV3pvb94s4XAkT9mLc2Nd8Hf6G";

let dir = "";
let root = "";
let engine: Engine;
let app: ReturnType<typeof bootInProcess>["app"];
let jobs: ImportJobs;
const logged: unknown[] = [];
const saved = process.env.CLAUDE_CONFIG_DIR;

beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "taskville-masked-")));
  root = join(dir, "My Work");
  mkdirSync(root);
  process.env.CLAUDE_CONFIG_DIR = join(dir, "claude-config");
  const booted = bootInProcess(join(dir, "taskville.db"));
  engine = booted.engine;
  app = booted.app;
  addProject(engine.storage, "demo", [root]);
  logged.length = 0;
  const log = (...args: unknown[]) => void logged.push(args);
  jobs = new ImportJobs({
    storage: engine.storage,
    importers: [createTranscriptImporter()],
    logger: { info: log, warn: log, error: log, debug: log } as never,
  });
  registerImportRoutes(app, jobs);
});

afterEach(async () => {
  await jobs.close();
  engine.close();
  if (saved === undefined) delete process.env.CLAUDE_CONFIG_DIR;
  else process.env.CLAUDE_CONFIG_DIR = saved;
  rmSync(dir, { recursive: true, force: true });
});

function transcript(cwd: string): void {
  const folder = join(
    process.env.CLAUDE_CONFIG_DIR as string,
    "projects",
    root.replace(/[^A-Za-z0-9]/g, "-"),
  );
  mkdirSync(folder, { recursive: true });
  const lines = completeSession().map((line) =>
    typeof line === "string" ? line : { ...(line as object), cwd },
  );
  writeFileSync(join(folder, "session.jsonl"), jsonl(lines));
}

async function importIt() {
  const res = await app.request(
    `${BASE}/v1/imports`,
    postJson(
      { projectId: "demo", kind: "transcripts", root },
      { ...bearer(CLI_TOKEN), Host: HOST },
    ),
  );
  const started = (await res.json()) as { importId: string; archiveId: string };
  return { status: await jobs.settled(started.importId), archiveId: started.archiveId };
}

describe("a session folder the filter masks", () => {
  it("is imported, and only the masked text is stored and sent", async () => {
    transcript(join(root, RANDOM));
    const { status, archiveId } = await importIt();
    expect(status).toMatchObject({ status: "done" });
    expect(status.counts.imported).toBeGreaterThan(0);

    const stored = engine.storage.archives().events(archiveId, 1, 1_000_000);
    const started = stored.find((event) => event.type === "session.started");
    expect(
      (started?.payload as { workingDirectory?: string } | undefined)?.workingDirectory,
    ).toContain("[REDACTED:");
    // Nowhere in the database files, the write-ahead log included.
    for (const name of readdirSync(dir).filter((n) => n.startsWith("taskville.db"))) {
      expect(readFileSync(join(dir, name)).includes(RANDOM), name).toBe(false);
    }

    const headers = { ...bearer(CLI_TOKEN), Host: HOST };
    const listed = (await (
      await app.request(`${BASE}/v1/projects/demo/timelines`, { headers })
    ).json()) as { timelines: { id: string; kind: string }[] };
    const archive = listed.timelines.find((timeline) => timeline.kind === "archive");
    const sent = await (
      await app.request(`${BASE}/v1/timelines/${archive?.id}/events`, { headers })
    ).text();
    expect(sent).toContain("[REDACTED:");
    expect(sent).not.toContain(RANDOM);
    expect(JSON.stringify([status, logged])).not.toContain(RANDOM);
  });

  it("is still skipped when the folder as read is outside the root", async () => {
    transcript(join(dir, "My Work2", RANDOM));
    const { status } = await importIt();
    expect(status.counts).toMatchObject({ imported: 0, skipped: 1 });
    expect(JSON.stringify([status, logged])).not.toContain(RANDOM);
  });
});
