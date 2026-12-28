// M13.02: on Windows, looking up a network path signs in to the server it names. The engine looks
// up a folder that a hook, a transcript or a request named only when it is on a drive, or lies
// under a configured root by its text. One table of paths, run against every place that looks.

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ImportJobs } from "../src/importers/index.ts";
import type { Importer } from "../src/importers/types.ts";
import { resolveProjectId } from "../src/sources/claude-code/resolve-project.ts";
import {
  bootHarness,
  openBody,
  requestOpened,
  sessionStarted,
  useDbPath,
} from "./commands/helpers.ts";
import { addProject, bootInProcess } from "./stream/helpers.ts";

/** Every path the file system was asked about. */
const asked = vi.hoisted(() => [] as string[]);
const recording = vi.hoisted(() => <T extends object>(module: T, names: string[]): T => {
  const wrapped = { ...module } as Record<string, unknown>;
  for (const name of names) {
    const real = wrapped[name] as (...args: unknown[]) => unknown;
    wrapped[name] = Object.assign(
      (...args: unknown[]) => {
        asked.push(String(args[0]));
        // Not asked for real: on Windows these would look for the server.
        if (/^[\\/]{2}(server|attacker)/.test(String(args[0]))) {
          const missing = Object.assign(new Error("synthetic: not found"), { code: "ENOENT" });
          if (name === "existsSync") return false;
          if (name.endsWith("Sync")) throw missing;
          return Promise.reject(missing);
        }
        return real(...args);
      },
      // `realpathSync.native` and the like stay what they were.
      { ...real },
    );
  }
  return wrapped as T;
});
vi.mock("node:fs/promises", async (original) =>
  recording(await original<typeof import("node:fs/promises")>(), [
    "realpath",
    "stat",
    "lstat",
    "access",
    "open",
    "opendir",
    "readdir",
  ]),
);
vi.mock("node:fs", async (original) =>
  recording(await original<typeof import("node:fs")>(), [
    "realpathSync",
    "statSync",
    "lstatSync",
    "existsSync",
    "accessSync",
  ]),
);

/** Folders whose lookup would leave this computer, or whose place on it is not certain. */
const AWAY = [
  "\\\\attacker\\share\\x",
  "//attacker/share/x",
  "\\\\?\\UNC\\attacker\\share\\x",
  "\\\\.\\UNC\\attacker\\share\\x",
  "\\\\?\\GLOBALROOT\\Device\\Mup\\attacker\\share",
  "\\??\\UNC\\attacker\\share",
  "\\\\attacker\\share\\ALONGF~1",
  "\\\\attacker@SSL\\DavWWWRoot\\x",
];
/** A folder on a drive, outside every root: the lookup that shows the recording sees one. */
const HERE = "C:\\elsewhere\\attacker";
/** The POSIX root covers no network folder (a session from WSL has one). */
const ROOTS = ["C:\\work", "/", "\\\\server\\share"];

const dbPath = useDbPath();
const closers: (() => unknown)[] = [];
let dir = "";
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "taskville-named-"));
  asked.length = 0;
});
afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close();
  rmSync(dir, { recursive: true, force: true });
});

const lookups = () => asked.filter((path) => /attacker/i.test(path));

/** Each place in the engine that looks up a folder somebody else named. */
const PLACES: Record<string, (path: string, roots: string[]) => Promise<void>> = {
  "a hook's working folder, to find its project": async (path, roots) => {
    const projects = [{ id: "demo", roots, builtin: false }];
    await resolveProjectId(path, projects, { platform: "win32" });
  },
  "a session's recorded folder, to open it": async (path, roots) => {
    const harness = bootHarness(dbPath(), {
      sessionOpener: ["opener", "{cwd}"],
      roots,
      seed: [sessionStarted(path), requestOpened({})],
      serviceExtras: { platform: "win32" },
    });
    closers.push(() => harness.engine.close());
    await harness.post(openBody());
  },
  "a request's root, to import from it": async (path, roots) => {
    const { engine } = bootInProcess(join(dir, "jobs.db"));
    closers.push(() => engine.close());
    addProject(engine.storage, "demo", roots);
    const importer: Importer = {
      kind: "transcripts",
      async *run() {
        yield { events: [] };
        return { read: 0, imported: 0, skipped: 0, malformed: 0 };
      },
    };
    const jobs = new ImportJobs({
      storage: engine.storage,
      importers: [importer],
      platform: "win32",
    });
    closers.push(() => jobs.close());
    try {
      jobs.start({ kind: "transcripts", projectId: "demo", root: path });
    } catch {
      // Not one of the project's roots.
    }
  },
};

describe.each(Object.entries(PLACES))("%s", (_name, look) => {
  it.each(AWAY)("is not looked up: %s", async (path) => {
    await look(path, ROOTS);

    expect(lookups()).toEqual([]);
  });

  it("is looked up when it is on a drive", async () => {
    await look(HERE, ROOTS);

    expect(lookups()).not.toEqual([]);
  });
});
