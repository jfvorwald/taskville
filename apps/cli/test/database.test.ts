// M11.57 (#788): a database that is damaged, or of a newer Taskville. `start` names the file and
// what to do, `doctor` and `status` say the same with no engine running and write nothing, and a
// running engine that cannot read it does not say that all is well. Each remedy a message names is
// carried out here. Everything is invented and lives in a temporary folder.

import { execFileSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { cli, freePort, realTempDir, startServe } from "./helpers.ts";

const dir = realTempDir("tv-database-");
/** A home that ran once and has a project, to damage a copy of; it is also the backup. */
const backup = join(dir.path, "backup");
const home = join(dir.path, "home");
const nowhere = join(dir.path, "nowhere");
/** Stands for the built web client, which `start` asks for before anything else. */
const web = join(dir.path, "web");
const db = join(home, "taskville.db");
const evidence = join(home, "evidence.db");

const run = (argv: string[]) =>
  cli(argv, { cwd: nowhere, sourceCheckout: false, env: { TASKVILLE_HOME: home } });

beforeAll(async () => {
  mkdirSync(nowhere, { recursive: true });
  mkdirSync(web);
  writeFileSync(join(web, "index.html"), "<!doctype html>");
  const engine = await startServe(backup, await freePort(), () => new Date());
  const added = await cli(
    ["project", "add", "--id", "kept", "--name", "kept", "--root", dir.path],
    {
      cwd: nowhere,
      env: { TASKVILLE_HOME: backup },
    },
  );
  expect(added.code, added.stderr).toBe(0);
  await engine.stop();
});
beforeEach(() => {
  rmSync(home, { recursive: true, force: true });
  cpSync(backup, home, { recursive: true });
});
afterAll(() => dir.remove());

/** Runs SQL on a stopped database and leaves no journal beside it. */
function change(path: string, sql: string): void {
  const raw = new DatabaseSync(path);
  raw.exec(sql);
  raw.close();
}

/** What is in the home: names, sizes, modification times and the databases' bytes. */
const state = () =>
  readdirSync(home, { recursive: true, encoding: "utf8" })
    .sort()
    .map((name) => {
      const stat = statSync(join(home, name));
      const bytes = name.endsWith(".db") && stat.isFile() ? readFileSync(join(home, name)) : "";
      return `${name} ${stat.size} ${stat.mtimeMs} ${bytes.toString("base64")}`;
    });

/** `start`, until it listens (then stopped) or gives up. */
async function start(at = home): Promise<{ code: number; stderr: string }> {
  const controller = new AbortController();
  let stderr = "";
  const { run: main } = await import("../src/main.ts");
  const code = await main(["start", "--no-open", "--port", String(await freePort())], {
    cwd: nowhere,
    env: { TASKVILLE_HOME: at, TASKVILLE_WEB_DIR: web },
    sourceCheckout: false,
    signal: controller.signal,
    stdout: (s) => {
      if (s.includes("#pair=")) controller.abort();
    },
    stderr: (s) => {
      stderr += s;
    },
  });
  return { code, stderr };
}

/** The first remedy of a message: the home moved aside and kept, the backup in its place. */
function restoreBackup(): void {
  const aside = join(dir.path, "aside");
  rmSync(aside, { recursive: true, force: true });
  renameSync(home, aside);
  cpSync(backup, home, { recursive: true });
}

/** The other one: the named database and its journals moved out of the folder and kept. */
function moveOut(name: string): void {
  for (const each of [name, `${name}-wal`, `${name}-shm`]) {
    if (existsSync(join(home, each))) renameSync(join(home, each), join(dir.path, `moved-${each}`));
  }
}

const projects = async () => {
  const engine = await startServe(home, await freePort(), () => new Date());
  const listed = await run(["project", "list", "--json"]);
  await engine.stop();
  return (JSON.parse(listed.stdout) as { projects: { id: string }[] }).projects
    .map((p) => p.id)
    .sort();
};

const notADatabase = () => writeFileSync(db, "This is not a sqlite database".repeat(20));
const newer = () =>
  change(db, "INSERT INTO schema_migrations VALUES (999, '2026-12-29T00:00:00Z')");
/** A table that starting does not read. */
const tableGone = () => change(db, "DROP TABLE otlp_seen");
const pagesDamaged = () => {
  const raw = new DatabaseSync(db);
  const root = raw.prepare("SELECT rootpage FROM sqlite_schema WHERE name = 'otlp_seen'").get();
  raw.close();
  const bytes = readFileSync(db);
  const size = bytes.readUInt16BE(16);
  const at = (Number(root?.rootpage) - 1) * size;
  bytes.fill(0x5a, at, at + size);
  writeFileSync(db, bytes);
};

const DAMAGED = [
  ["not a database", notADatabase],
  ["a few bytes", () => writeFileSync(db, "SQLite")],
  ["without a table", tableGone],
  ["with damaged pages", pagesDamaged],
  ["without its own record of the schema", () => change(db, "DROP TABLE schema_migrations")],
] as const;

describe("start", () => {
  it.each(DAMAGED)("names a database that is %s, and what to do", async (_, damage) => {
    damage();
    const result = await start();
    expect(result.code).toBe(1);
    expect(result.stderr).toContain(`Cannot start the engine: ${db} is damaged`);
    expect(result.stderr).toContain(`move ${home} aside and keep it`);
    expect(result.stderr).toContain("(docs/RUNBOOK.md, section 4)");
    expect(result.stderr).toContain("move taskville.db, with any taskville.db-wal");
    expect(result.stderr).toContain("without the projects, history and paired browsers");
    expect(result.stderr).not.toMatch(/delete|remove/i);
    expect(existsSync(join(home, "engine.lock"))).toBe(false);
    expect(existsSync(join(home, "engine.json"))).toBe(false);
  });

  it("starts again with the backup put back, and with it the project", async () => {
    notADatabase();
    expect((await start()).code).toBe(1);
    restoreBackup();
    expect(await projects()).toEqual(["kept", "unsorted"]);
  });

  it("starts an empty one with the database moved out of the folder", async () => {
    notADatabase();
    expect((await start()).code).toBe(1);
    moveOut("taskville.db");
    expect(await projects()).toEqual(["unsorted"]);
    expect(existsSync(join(dir.path, "moved-taskville.db"))).toBe(true);
  });

  it("names a database of a newer Taskville, and offers no empty one", async () => {
    newer();
    const before = readFileSync(db);
    const result = await start();
    expect(result.code).toBe(1);
    expect(result.stderr).toContain(`${db} was written by a newer Taskville (schema version 999`);
    expect(result.stderr).toContain("Start that newer Taskville again, or restore a backup");
    expect(result.stderr).not.toContain("move taskville.db");
    expect(readFileSync(db)).toEqual(before);
    restoreBackup();
    expect(await projects()).toEqual(["kept", "unsorted"]);
  });

  it("names the database of tool inputs where that one is damaged", async () => {
    writeFileSync(evidence, "This is not a sqlite database".repeat(20));
    const result = await start();
    expect(result.code).toBe(1);
    expect(result.stderr).toContain(`${evidence} is damaged`);
    expect(result.stderr).toContain("move evidence.db, with any evidence.db-wal");
    expect(result.stderr).toContain("without the tool inputs and outputs");
    moveOut("evidence.db");
    expect(await projects()).toEqual(["kept", "unsorted"]);
  });

  it.each(["tool_call_bodies", "usage"])("names that one where it is without %s", async (table) => {
    change(evidence, `DROP TABLE ${table}`);
    const result = await start();
    expect(result.code).toBe(1);
    expect(result.stderr).toContain(`${evidence} is damaged`);
    moveOut("evidence.db");
    expect(await projects()).toEqual(["kept", "unsorted"]);
  });

  it("names that one where its own record of the schema is gone, also with no engine", async () => {
    change(evidence, "PRAGMA user_version = 0");
    expect((await start()).stderr).toContain(`${evidence} is damaged`);
    expect((await run(["status", "--project", "kept"])).stderr).toContain(`${evidence} is damaged`);
    expect((await run(["doctor"])).stdout).toContain(`${evidence} is damaged`);
    // An empty one is as good as none: a start writes into it.
    writeFileSync(evidence, "");
    expect((await run(["doctor"])).stdout).not.toContain("is damaged");
    expect(await projects()).toEqual(["kept", "unsorted"]);
  });

  it.each([
    [1, "is damaged"],
    [9, "was written by a newer Taskville"],
  ])("names that one where it says version %i and holds no table", async (version, what) => {
    rmSync(evidence);
    change(evidence, `PRAGMA user_version = ${version}`);
    expect((await start()).stderr).toContain(`${evidence} ${what}`);
    expect((await run(["status", "--project", "kept"])).stderr).toContain(`${evidence} ${what}`);
    expect((await run(["doctor"])).stdout).toContain(`${evidence} ${what}`);
  });

  it("names that one too where it is of a newer Taskville", async () => {
    change(evidence, "PRAGMA user_version = 9");
    const result = await start();
    expect(result.stderr).toContain(`${evidence} was written by a newer Taskville`);
  });
});

// Only the engine's own sentence tells of a newer schema, not a folder's name in another refusal.
it.skipIf(process.platform === "win32")(
  "start does not take a folder's name for the version of a database",
  async () => {
    const odd = join(dir.path, "schema 999 is newer");
    rmSync(odd, { recursive: true, force: true });
    cpSync(backup, odd, { recursive: true });
    renameSync(join(odd, "taskville.db"), join(dir.path, "led-to.db"));
    symlinkSync(join(dir.path, "led-to.db"), join(odd, "taskville.db"));
    const result = await start(odd);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("safely (it is a link)");
    expect(result.stderr).not.toContain("newer Taskville");
  },
);

// A line break in the path would put a line of its own, as a command, into the message.
it.skipIf(process.platform === "win32")(
  "names a damaged database on one line, whatever its path holds",
  async () => {
    const odd = join(dir.path, "odd\n  taskville unpair\u202e");
    cpSync(backup, odd, { recursive: true });
    writeFileSync(join(odd, "taskville.db"), "This is not a sqlite database".repeat(20));
    const at = (argv: string[]) =>
      cli([...argv, "--home", odd], {
        cwd: nowhere,
        sourceCheckout: false,
        env: { TASKVILLE_WEB_DIR: web },
      });
    const shown = join(dir.path, "odd\ufffd  taskville unpair\ufffd", "taskville.db");
    for (const argv of [
      ["start", "--no-open"],
      ["status", "--project", "kept"],
    ]) {
      const { stderr } = await at(argv);
      expect(stderr).toContain(shown);
      expect(stderr.slice(0, -1)).not.toMatch(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u);
    }
    const checks = JSON.parse((await at(["doctor", "--json"])).stdout) as Check[];
    const engine = checks.find((c) => c.id === "engine") as Check;
    expect(engine.message).toContain(shown);
    expect(`${engine.message}${engine.fix}`).not.toMatch(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u);
  },
);

it("names a schema that cannot be read on one line, whatever a table is called", async () => {
  const raw = new DatabaseSync(db, { defensive: false } as never);
  raw.exec("PRAGMA writable_schema = ON");
  raw
    .prepare("UPDATE sqlite_schema SET name = ?, sql = 'no sql' WHERE name = 'otlp_seen'")
    .run("odd\n  taskville unpair");
  raw.close();
  const { code, stderr } = await start();
  expect(code).toBe(1);
  expect(stderr).toContain(`${db} is damaged`);
  expect(stderr).toContain("odd\ufffd  taskville unpair");
  expect(stderr.trimEnd().split("\n")).toHaveLength(1);
});

interface Check {
  id: string;
  status: string;
  message: string;
  fix?: string;
}

async function doctor(): Promise<{ engine: Check; project: Check }> {
  const result = await run(["doctor", "--json"]);
  const checks = JSON.parse(result.stdout) as Check[];
  const named = (id: string) => checks.find((c) => c.id === id) as Check;
  return { engine: named("engine"), project: named("project") };
}

describe("doctor and status with no engine running", () => {
  it.each([
    ...DAMAGED.map(([name, damage]) => [name, damage, "is damaged"] as const),
    ["of a newer Taskville", newer, "was written by a newer Taskville"] as const,
  ])("say that the database is %s, and write nothing", async (_, damage, said) => {
    damage();
    const before = state();
    const checks = await doctor();
    expect(checks.engine.status).toBe("fail");
    expect(checks.engine.message).toContain(`no engine is running, and ${db} ${said}`);
    expect(checks.engine.fix).toContain("restore a backup");
    expect(checks.engine.fix).toContain("(docs/RUNBOOK.md, section 4)");
    expect(checks.project.fix).toBe(checks.engine.fix);
    const status = await run(["status", "--project", "kept"]);
    expect(status.code).toBe(3);
    expect(status.stderr).toContain(`No engine is running, and ${db} ${said}`);
    expect(state()).toEqual(before);
  });

  it("say it of the database of tool inputs", async () => {
    writeFileSync(evidence, "This is not a sqlite database".repeat(20));
    expect((await doctor()).engine.message).toContain(`${evidence} is damaged`);
  });

  it("say nothing of a database that is well, and write nothing", async () => {
    const before = state();
    const checks = await doctor();
    expect(checks.engine).toMatchObject({
      message: "no engine is running",
      fix: "taskville start",
    });
    const status = await run(["status", "--project", "kept"]);
    expect(status.stderr).not.toContain(db);
    expect(state()).toEqual(before);
  });

  // As a first start that ended between the two leaves it.
  it("call nothing damaged that holds only its own record of the schema, still empty", async () => {
    rmSync(db);
    change(
      db,
      "CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL) STRICT",
    );
    const before = state();
    expect((await doctor()).engine).toMatchObject({
      message: "no engine is running",
      fix: "taskville start",
    });
    expect((await run(["status", "--project", "kept"])).stderr).not.toContain(db);
    expect(state()).toEqual(before);
    expect((await start()).code).toBe(0);
    expect(await projects()).toEqual(["unsorted"]);
  });

  it("call nothing damaged whose latest writes are still in its journal", async () => {
    // As a crash leaves it: the file is behind what the journal beside it holds. The file alone
    // lacks a table here.
    tableGone();
    const writer = new DatabaseSync(db);
    writer.exec("PRAGMA wal_autocheckpoint = 0");
    writer.exec("CREATE TABLE otlp_seen (id INTEGER PRIMARY KEY, digest TEXT)");
    const crashed = [db, `${db}-wal`].map((path) => [path, readFileSync(path)] as const);
    writer.close();
    for (const [path, bytes] of crashed) writeFileSync(path, bytes);
    const before = state();
    expect((await doctor()).engine.message).toBe("no engine is running");
    expect(state()).toEqual(before);
  });

  it.skipIf(process.platform === "win32")("do not wait at a pipe in its place", async () => {
    rmSync(db);
    execFileSync("mkfifo", [db]);
    expect((await doctor()).engine.message).toBe("no engine is running");
  });
});

describe("a running engine that cannot read its database", () => {
  it("is not said to be well, and the fix leads to the file", async () => {
    const engine = await startServe(home, await freePort(), () => new Date());
    change(db, "ALTER TABLE projects RENAME TO scratch_projects");
    const checks = await doctor();
    expect(checks.engine).toMatchObject({
      status: "fail",
      message: `the engine at ${engine.url} cannot read its database (${db})`,
      fix: "stop that engine (Ctrl-C where it runs), then taskville start, which says what to do",
    });
    expect(checks.project.fix).toBe(checks.engine.fix);
    // Named by hand, it has to be named again, or another home's engine is what starts.
    const named = JSON.parse((await run(["doctor", "--json", "--home", home])).stdout) as Check[];
    expect(named.find((c) => c.id === "engine")?.fix).toContain(
      "then taskville start with the same --home, which says",
    );
    await engine.stop();
    const none = JSON.parse((await run(["doctor", "--json", "--home", home])).stdout) as Check[];
    expect(none.find((c) => c.id === "project")?.fix).not.toBe("taskville start");
    const result = await start();
    expect(result.stderr).toContain(`${db} is damaged`);
  });
});
