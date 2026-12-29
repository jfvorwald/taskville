import { lstatSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep, win32 } from "node:path";
import { slugify } from "@taskville/engine/src/config/config.ts";
import { GitFailure, runImportGit } from "@taskville/engine/src/importers/git/run.ts";
import { projectTextProblem } from "@taskville/engine/src/projects/index.ts";
import {
  isMatchablePath,
  mayLookUp,
} from "@taskville/engine/src/sources/claude-code/resolve-project.ts";
import type { ImportStarted, ImportStatusWire, ProjectsResponse } from "@taskville/protocol";
import { isAbort } from "../client.ts";
import type { Io, Values } from "../context.ts";
import { parseCommand, printJson, visible } from "../context.ts";
import { CliError, EXIT } from "../errors.ts";
import { shellWord } from "../watch/keep/format.ts";
import { freeId } from "./init.ts";
import { isWholeOnWindows, NOT_MATCHABLE } from "./projects.ts";

const USAGE = "taskville import git|transcripts [--project <id>] [--root <path>] [--json]";
const KINDS = ["git", "transcripts"];
const DEFAULT_POLL_MS = 500;

/** The engine's refusals, in words for a terminal. Codes are matched as strings. */
const REFUSALS = new Map<string, string>([
  ["import_running", "An import is already running for this project; wait for it to finish"],
  ["unknown_import_kind", "The engine has no importer for that kind (not available)"],
  ["engine_closing", "The engine is shutting down; try again once it is back"],
]);

/** Consecutive status reads that may fail before the command gives up. */
const MAX_POLL_FAILURES = 5;

function real(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
}

function contains(root: string, path: string): boolean {
  const rel = relative(real(root), real(path));
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

type Projects = ProjectsResponse["projects"];

/**
 * The deepest configured root that contains `path`, with its project. Projects whose deepest
 * roots resolve to the same real path are a tie, reported as `tied` (their IDs).
 */
function locate(projects: Projects, path: string, only?: string) {
  let best: { projectId: string; root: string } | undefined;
  let tied: string[] = [];
  for (const p of projects) {
    if (only !== undefined && p.id !== only) continue;
    for (const root of p.roots) {
      if (!contains(root, path)) continue;
      const depth = real(root).length;
      const bestDepth = best === undefined ? -1 : real(best.root).length;
      if (depth > bestDepth) {
        best = { projectId: p.id, root };
        tied = [p.id];
      } else if (depth === bestDepth && best !== undefined && real(root) === real(best.root)) {
        if (!tied.includes(p.id)) tied.push(p.id);
      }
    }
  }
  return { best, tied };
}

function isFolder(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

const nothingThere = (path: string, why = "is in no Git repository") =>
  `${visible(path)} ${why}, so there is no history to import.`;

/**
 * Why a project's root has no history to import, or undefined. Asked of Git as the import asks it,
 * so that no command is offered which the import refuses.
 *
 * Only ever of a root that a project has. Git goes where the files of a repository point, on
 * Windows also to another computer, where it signs in: a folder that nobody has made a project may
 * be anyone's, and a hint is no reason to start Git in it.
 */
async function noHistory(root: string): Promise<string | undefined> {
  try {
    await runImportGit(root, ["rev-parse", "--git-dir"], new AbortController().signal, {
      timeoutMs: 10_000,
      maxOutputBytes: 64 * 1024,
    });
    return undefined;
  } catch (error) {
    const none = error instanceof GitFailure && error.message === "not_a_repository";
    return nothingThere(root, none ? undefined : "cannot be read by Git");
  }
}

/** Whether something is there by its name alone. No link is followed. */
function isNamed(path: string): boolean {
  try {
    return lstatSync(path, { throwIfNoEntry: false }) !== undefined;
  } catch {
    return false;
  }
}

/** The nearest folder from `path` up that has a `.git`, which may be a repository, or undefined. */
function marked(path: string): string | undefined {
  for (let at = path; ; at = dirname(at)) {
    if (isNamed(join(at, ".git"))) return at;
    if (dirname(at) === at) return undefined;
  }
}

/** What a printed command is made with: what was asked for, and the global options as typed. */
interface Asked {
  io: Io;
  kind: string;
  values: Values;
}

/** A way on: what introduces it, and the words of its commands. */
interface WayOn {
  lead: string;
  commands: string[][];
}

/** A flag and its value, as one word where the value alone would be read as a flag. */
const flag = (name: string, value: string): string[] =>
  value.startsWith("-") ? [`--${name}=${value}`] : [`--${name}`, value];

/**
 * What PowerShell and the Command Prompt both leave alone between double quotes, which are the
 * only ones that both know. `%` acts there in the second, `$` and a backtick in the first.
 */
const BOTH_SHELLS = /^[\p{L}\p{N}\p{M} ._:@+=,~#'()[\]{}\\/-]*$/u;

/** A word of `BOTH_SHELLS` as both take it. A backslash before the closing quote is doubled. */
export const windowsWord = (word: string): string =>
  /^[A-Za-z0-9+=:.\\/_-]+$/.test(word) ? word : `"${word.replace(/\\+$/, "$&$&")}"`;

/**
 * `why`, and under it each way on with its commands, each on a line of its own as it can be pasted.
 * A way with a word that would not be pasted as it reads is left out.
 */
function withWays({ io, values }: Asked, why: string, ways: (WayOn | undefined)[]): string {
  const windows = (io.platform ?? process.platform) === "win32";
  const given = (["home", "url"] as const).flatMap((name) => {
    const value = values[name];
    return typeof value === "string" ? flag(name, value) : [];
  });
  const isOdd = (word: string) => visible(word) !== word || (windows && !BOTH_SHELLS.test(word));
  const shown: string[] = [];
  let odd: string | undefined;
  for (const { lead, commands } of ways.filter((way) => way !== undefined)) {
    const all = commands.map((words) => [...words, ...given]);
    // The last such word: a folder's path, which says more than the name made from it.
    const found = all.flat().findLast(isOdd);
    odd ??= found;
    if (found !== undefined) continue;
    const said = shown.length > 0 ? `Or ${lead}` : lead.charAt(0).toUpperCase() + lead.slice(1);
    const lines = all.map(
      (words) => `  taskville ${words.map(windows ? windowsWord : shellWord).join(" ")}`,
    );
    shown.push([said, ...lines].join("\n"));
  }
  if (shown.length > 0) return `${why} ${shown.join("\n")}`;
  if (odd === undefined) return why;
  return `${why} The name ${visible(odd)} holds a character that cannot be pasted safely, so no command is printed.`;
}

const importing = ({ kind }: Asked, projectId: string, root: string): string[] => [
  "import",
  kind,
  ...flag("project", projectId),
  ...flag("root", root),
];

/**
 * Makes a project of its own for `folder` and imports it, or says why none can be made. No command
 * changes a project's roots, so that is the way for a folder no project has.
 */
function itsOwn(asked: Asked, projects: Projects, folder: string): WayOn | { not: string } {
  const git = asked.kind === "git";
  const top = git ? marked(real(folder)) : undefined;
  // One with no folder of files has its `HEAD` at the top.
  if (git && top === undefined && !isNamed(join(folder, "HEAD"))) {
    return { not: nothingThere(folder) };
  }
  // By character, as the engine counts them: half of a pair would be refused.
  const name = [...basename(folder).trim()].slice(0, 100).join("").trim() || "project";
  const platform = asked.io.platform ?? process.platform;
  // What the engine would refuse is not offered.
  const unfit = projectTextProblem({ name, roots: [folder] }, platform);
  if (unfit !== undefined) return { not: `${unfit}, so no project can be made for it.` };
  const id = freeId(slugify(name), new Set(projects.map((p) => p.id)));
  const add = ["project", "add", ...flag("name", name), ...flag("id", id), ...flag("root", folder)];
  // Git finds the repository from any folder of it, and its history is what is imported.
  const what =
    top === undefined || top === real(folder)
      ? "a Git repository"
      : `part of the Git repository at ${visible(top)}`;
  return {
    lead: git
      ? `if ${visible(folder)} is ${what}, give it a project of its own, then import it:`
      : "give that folder a project of its own, then import it:",
    commands: [add, importing(asked, id, folder)],
  };
}

/**
 * Why `path` may not be looked at (`mayLookUp`). On Windows a look at one on the network signs in
 * to the computer it names. One whose folder is not certain is not repeated: its name may be a
 * secret.
 */
const notLookedAt = (path: string, platform: string | undefined) =>
  isMatchablePath(path, platform)
    ? `${visible(path)} is on the network and in no project, so it was not looked at.`
    : `The folder to import ${NOT_MATCHABLE}.`;

/**
 * Why the engine takes `root` for no root of the project, and what does work. `whole` is what
 * would be a project of its own where `root` is only the folder that the command was typed in.
 */
async function otherRoot(
  asked: Asked,
  projects: Projects,
  projectId: string,
  root: string,
  whole = root,
): Promise<string> {
  const named = `the project "${visible(projectId)}"`;
  // One that can be imported: a root that was deleted or moved is refused too, and `git` needs a
  // history.
  // Asked once of each, and only where the message needs it: one that does not answer takes 10 s.
  const histories = new Map<string, Promise<string | undefined>>();
  const lacking = (path: string) => {
    const history = histories.get(path) ?? noHistory(path);
    histories.set(path, history);
    return history;
  };
  const offered = async (path: string) =>
    isFolder(path) && (asked.kind !== "git" || (await lacking(path)) === undefined);
  const firstOffered = async (paths: readonly string[]) => {
    for (const path of paths) if (await offered(path)) return path;
    return undefined;
  };
  const has = async (): Promise<WayOn | undefined> => {
    const first = await firstOffered(projects.find((p) => p.id === projectId)?.roots ?? []);
    if (first === undefined) return undefined;
    return {
      lead: `import a root of ${named}:`,
      commands: [importing(asked, projectId, first)],
    };
  };
  const known = projects.flatMap((p) => p.roots);
  const { platform } = asked.io;
  if (!mayLookUp(root, known, platform)) {
    return withWays(asked, notLookedAt(root, platform), [await has()]);
  }
  if (!isFolder(root)) {
    return withWays(asked, `There is no folder at ${visible(root)}.`, [await has()]);
  }
  const isRoot = (at: { root: string } | undefined) =>
    at !== undefined && real(at.root) === real(root);
  const own = locate(projects, root, projectId).best;
  const any = locate(projects, root).best;
  // The folder itself before one above it, then the project's own before another's.
  const above = (isRoot(any) && !isRoot(own) ? [any, own] : [own, any]).filter(
    (at) => at !== undefined,
  );
  const best = isRoot(own) ? own?.root : await firstOffered(above.map((at) => at.root));
  const found = above.find((at) => at.root === best) ?? above[0];
  if (found !== undefined) {
    const same = isRoot(found);
    // Its own root, refused all the same: naming it again would only be refused again.
    if (same && found === own) {
      return `The engine does not take ${visible(root)} for a root of ${named}; see \`taskville project list\`.`;
    }
    const of = found === own ? named : `the project "${visible(found.projectId)}"`;
    const what = same
      ? `is a root of ${of}`
      : `lies inside ${visible(found.root)}, a root of ${of}, and only a whole root is imported`;
    const why = `${visible(root)} ${what}.`;
    const none = asked.kind === "git" ? await lacking(found.root) : undefined;
    if (none !== undefined) {
      // A repository inside a plain folder has a history of its own.
      const made = same ? undefined : itsOwn(asked, projects, whole);
      const own = made === undefined || "not" in made ? undefined : made;
      return withWays(asked, `${why} ${none}`, [own, await has()]);
    }
    const there = {
      lead: same ? "import it there:" : "import that root:",
      commands: [importing(asked, found.projectId, found.root)],
    };
    return withWays(asked, why, [there]);
  }
  const why = `${visible(root)} is not a root of ${named}, and no command changes a project's roots.`;
  const made = itsOwn(asked, projects, whole);
  return "not" in made
    ? withWays(asked, `${why} ${made.not}`, [await has()])
    : withWays(asked, why, [await has(), made]);
}

/** Waits `ms`, or until the signal aborts; the abort listener never outlives the timer. */
function sleep(ms: number, signal: AbortSignal | undefined): Promise<void> {
  return new Promise((done) => {
    const finish = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", finish);
      done();
    };
    const timer = setTimeout(finish, ms);
    signal?.addEventListener("abort", finish, { once: true });
  });
}

/** A status read worth trying again: the engine did not answer, or answered 5xx. */
const transient = (error: unknown): boolean =>
  error instanceof CliError &&
  (error.code === EXIT.unreachable || /^Engine error 5\d\d/.test(error.message));

const progress = (c: ImportStatusWire["counts"]) =>
  `read ${c.read}, imported ${c.imported}, skipped ${c.skipped}, malformed ${c.malformed}`;

function interrupted(io: Io, id: string): number {
  io.stderr(`Interrupted; import ${id} keeps running on the engine\n`);
  return EXIT.failure;
}

/** `taskville import git|transcripts`: starts an import, polls it and prints counts (M8.08). */
export async function importCommand(io: Io, args: string[]): Promise<number> {
  const first = args[0];
  const kind = first !== undefined && !first.startsWith("-") ? first : undefined;
  if (kind === undefined || !KINDS.includes(kind)) {
    throw new CliError(
      EXIT.failure,
      `import needs a kind: git or transcripts${kind === undefined ? "" : ` (got "${kind}")`}\nUsage: ${USAGE}`,
    );
  }
  const { values, context } = parseCommand(
    io,
    args.slice(1),
    { project: { type: "string" }, root: { type: "string" } },
    USAGE,
  );
  const client = context.client();
  const flagProject = typeof values.project === "string" ? values.project : undefined;
  const windows = (io.platform ?? process.platform) === "win32";
  const flagRoot =
    typeof values.root === "string"
      ? windows && isWholeOnWindows(values.root)
        ? win32.resolve(values.root)
        : resolve(io.cwd, values.root)
      : undefined;
  const asked: Asked = { io, kind, values };
  let projectId = flagProject;
  let root = flagRoot;
  if (projectId === undefined || root === undefined) {
    const { projects } = await client.json<ProjectsResponse>("GET", "/v1/projects");
    const known = projects.flatMap((p) => p.roots);
    if (flagRoot !== undefined && !mayLookUp(flagRoot, known, io.platform)) {
      throw new CliError(EXIT.failure, notLookedAt(flagRoot, io.platform));
    }
    const { best, tied } = locate(projects, flagRoot ?? io.cwd, flagProject);
    if (tied.length > 1) {
      throw new CliError(
        EXIT.failure,
        `More than one project owns that root (${tied.join(", ")}); pass --project <id>`,
      );
    }
    let found = best;
    if (found === undefined && flagProject !== undefined && flagRoot === undefined) {
      // Outside every root of the named project: its only root is the default.
      const roots = projects.find((p) => p.id === flagProject)?.roots ?? [];
      if (roots.length > 1) {
        throw new CliError(
          EXIT.failure,
          `Project ${flagProject} has several roots (${visible(roots.join(", "))}); pass --root <path>`,
        );
      }
      if (roots[0] !== undefined) found = { projectId: flagProject, root: roots[0] };
    }
    if (found === undefined) {
      const named = projects.find((p) => p.id === flagProject);
      if (flagProject !== undefined && named === undefined) {
        throw new CliError(
          EXIT.notFound,
          `Unknown project "${visible(flagProject)}"; see \`taskville project list\``,
        );
      }
      const at = flagRoot ?? io.cwd;
      // One that was named, or may be a repository: any folder a command is typed in could be the
      // home.
      const folder = flagRoot ?? (kind === "git" ? marked(real(io.cwd)) : undefined);
      // The named project has no root at all, and another has this folder.
      if (flagProject !== undefined && locate(projects, at).best !== undefined) {
        throw new CliError(EXIT.failure, await otherRoot(asked, projects, flagProject, at, folder));
      }
      const why = `No project root contains ${visible(at)}.`;
      const made =
        folder !== undefined && isFolder(folder)
          ? itsOwn(asked, projects, folder)
          : {
              not: "Pass --project <id> and --root <path>, as `taskville project list` shows them.",
            };
      throw new CliError(
        EXIT.failure,
        "not" in made ? `${why} ${made.not}` : withWays(asked, why, [made]),
      );
    }
    projectId ??= found.projectId;
    root ??= found.root;
  }

  let started: ImportStarted;
  try {
    started = await client.json<ImportStarted>("POST", "/v1/imports", { projectId, kind, root });
  } catch (error) {
    if (isAbort(error) || io.signal?.aborted) {
      io.stderr(
        "Interrupted while starting the import; it may already be running on the engine. Run `taskville import` again: import_running means it is, or check `taskville status`.\n",
      );
      return EXIT.failure;
    }
    const code =
      error instanceof CliError
        ? /^Engine error \d+ \((\w+)\)/.exec(error.message)?.[1]
        : undefined;
    if (code === "root_not_configured") {
      const { projects } = await client.json<ProjectsResponse>("GET", "/v1/projects");
      throw new CliError(EXIT.failure, await otherRoot(asked, projects, projectId, root));
    }
    const refusal = code === undefined ? undefined : REFUSALS.get(code);
    if (refusal === undefined) throw error;
    throw new CliError(EXIT.failure, refusal);
  }

  const pollMs = io.importPollMs ?? DEFAULT_POLL_MS;
  const id = started.importId;
  let last = "";
  let failures = 0;
  for (;;) {
    let record: ImportStatusWire;
    try {
      record = await client.json<ImportStatusWire>("GET", `/v1/imports/${id}`);
      failures = 0;
    } catch (error) {
      if (isAbort(error) || io.signal?.aborted) return interrupted(io, id);
      if (error instanceof CliError && /^Engine error 404/.test(error.message)) {
        throw new CliError(EXIT.notFound, `Import ${id} not found on the engine`);
      }
      if (!transient(error)) throw error;
      failures += 1;
      if (failures >= MAX_POLL_FAILURES) {
        throw new CliError(
          EXIT.failure,
          `Import ${id} was started on the engine, but taskville could not read its status (${(error as Error).message}); it may still be running`,
        );
      }
      await sleep(pollMs, io.signal);
      continue;
    }
    if (record.status === "running") {
      const line = progress(record.counts);
      if (!context.json && line !== last) io.stdout(`Importing ${kind}: ${line}\n`);
      last = line;
      if (io.signal?.aborted) return interrupted(io, id);
      await sleep(pollMs, io.signal);
      continue;
    }
    if (context.json) {
      printJson(io, record);
    } else if (record.status === "done") {
      io.stdout(`Import done: ${progress(record.counts)}\n`);
      const byCode = Object.entries(record.counts.malformedByCode ?? {});
      if (byCode.length > 0)
        io.stdout(`Malformed by code: ${byCode.map(([c, n]) => `${c} ${n}`).join(", ")}\n`);
      if (record.counts.truncated === true) {
        io.stdout(
          "The import was truncated at the engine's event limit; later events were left out.\n",
        );
      }
    } else if (record.status === "failed") {
      const why =
        record.error === undefined ? "" : ` (${record.error.code}): ${record.error.message}`;
      io.stderr(`Import failed${why}\n`);
    } else if (record.status === "cancelled") {
      io.stderr(`Import cancelled: ${progress(record.counts)}\n`);
    } else {
      io.stderr(`import ended with status ${String(record.status)}\n`);
    }
    return record.status === "done" ? EXIT.ok : EXIT.failure;
  }
}
