import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { slugify } from "@taskville/engine/src/config/config.ts";
import { projectTextProblem } from "@taskville/engine/src/projects/index.ts";
import type { ImportStarted, ImportStatusWire, ProjectsResponse } from "@taskville/protocol";
import { isAbort } from "../client.ts";
import type { Io, Values } from "../context.ts";
import { parseCommand, printJson, visible } from "../context.ts";
import { CliError, EXIT } from "../errors.ts";
import { shellWord } from "../watch/keep/format.ts";
import { freeId } from "./init.ts";
import { powershellQuote } from "./install-settings.ts";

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

/**
 * Whether `at` holds a repository's `.git`, by what Git itself looks for before it goes on to the
 * folder above: a head, and the objects and refs, which a linked worktree shares with another.
 */
function holdsRepository(at: string): boolean {
  const own = join(at, ".git");
  try {
    // A worktree or a submodule has a file there that names its folder.
    const named = isFolder(own)
      ? "."
      : /^gitdir: (.+?)[\r\n]*$/.exec(readFileSync(own, "utf8"))?.[1];
    if (named === undefined) return false;
    const folder = named === "." ? own : resolve(at, named);
    const shared = join(folder, "commondir");
    const common = existsSync(shared)
      ? resolve(folder, readFileSync(shared, "utf8").trim())
      : folder;
    return (
      existsSync(join(folder, "HEAD")) &&
      isFolder(join(common, "objects")) &&
      isFolder(join(common, "refs"))
    );
  } catch {
    return false;
  }
}

/** The top of the Git repository that `path` is in, past links, or undefined. */
function repositoryTop(path: string): string | undefined {
  for (let at = real(path); ; at = dirname(at)) {
    if (holdsRepository(at)) return at;
    if (dirname(at) === at) return undefined;
  }
}

/** What a printed command is made with: what was asked for, and the global options as typed. */
interface Asked {
  io: Io;
  kind: string;
  values: Values;
}

/** A word that would not be pasted as it reads: no command that holds it is printed. */
class Unpasteable extends Error {}

/** A flag and its value, as one word where the value alone would be read as a flag. */
const flag = (name: string, value: string): string[] =>
  value.startsWith("-") ? [`--${name}=${value}`] : [`--${name}`, value];

/** A command on a line of its own, as it can be pasted. */
function command({ io, values }: Asked, words: string[]): string {
  const quote =
    (io.platform ?? process.platform) === "win32"
      ? (word: string) => (/^[A-Za-z0-9@+=:.\\/_-]+$/.test(word) ? word : powershellQuote(word))
      : shellWord;
  const given = (["home", "url"] as const).flatMap((name) => {
    const value = values[name];
    return typeof value === "string" ? flag(name, value) : [];
  });
  const all = [...words, ...given];
  // The last such word: a folder's path, which says more than the name made from it.
  const odd = all.findLast((word) => visible(word) !== word);
  if (odd !== undefined) throw new Unpasteable(odd);
  return `  taskville ${all.map(quote).join(" ")}`;
}

/** The message, or where a command in it cannot be pasted safely, `why` and no command. */
function withCommands(why: string, message: () => string): string {
  try {
    return message();
  } catch (error) {
    if (!(error instanceof Unpasteable)) throw error;
    return `${why} The name ${visible(error.message)} holds a character that cannot be pasted safely, so no command is printed.`;
  }
}

const importing = (asked: Asked, projectId: string, root: string): string =>
  command(asked, ["import", asked.kind, ...flag("project", projectId), ...flag("root", root)]);

/**
 * The two commands that make a project of its own for `folder` and import it, or why none can be
 * made. No command changes a project's roots, so that is the way for a folder no project has.
 */
function itsOwn(
  asked: Asked,
  projects: Projects,
  folder: string,
): { commands: string } | { not: string } {
  if (asked.kind === "git" && repositoryTop(folder) === undefined) {
    return { not: `${visible(folder)} is in no Git repository, so there is no history to import.` };
  }
  const name = basename(folder).trim().slice(0, 100) || "project";
  const platform = asked.io.platform ?? process.platform;
  // What the engine would refuse is not offered.
  const unfit = projectTextProblem({ name, roots: [folder] }, platform);
  if (unfit !== undefined) return { not: `${unfit}, so no project can be made for it.` };
  const id = freeId(slugify(name), new Set(projects.map((p) => p.id)));
  const add = ["project", "add", ...flag("name", name), ...flag("id", id), ...flag("root", folder)];
  return { commands: `${command(asked, add)}\n${importing(asked, id, folder)}` };
}

const OWN = "that folder a project of its own, then import it:";

/** Why the engine takes `root` for no root of the project, and what does work. */
function otherRoot(asked: Asked, projects: Projects, projectId: string, root: string): string {
  const named = `the project "${visible(projectId)}"`;
  // One that can be imported: a root that was deleted or moved is refused too, and `git` needs a
  // history.
  const offered = (path: string) =>
    isFolder(path) && (asked.kind !== "git" || repositoryTop(path) !== undefined);
  const first = projects.find((p) => p.id === projectId)?.roots.find(offered);
  const has =
    first === undefined ? "" : ` Import a root that it has:\n${importing(asked, projectId, first)}`;
  if (!isFolder(root)) return `There is no folder at ${visible(root)}.${has}`;
  const isRoot = (at: { root: string } | undefined) =>
    at !== undefined && real(at.root) === real(root);
  const own = locate(projects, root, projectId).best;
  const any = locate(projects, root).best;
  // The folder itself before one above it, then the project's own before another's.
  const above = (isRoot(any) && !isRoot(own) ? [any, own] : [own, any]).filter(
    (at) => at !== undefined,
  );
  const found = isRoot(own) ? own : (above.find((at) => offered(at.root)) ?? above[0]);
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
    if (!offered(found.root)) {
      return `${visible(root)} ${what}. ${visible(found.root)} is in no Git repository, so there is no history to import.`;
    }
    return `${visible(root)} ${what}:\n${importing(asked, found.projectId, found.root)}`;
  }
  const why = `${visible(root)} is not a root of ${named}, and no command changes a project's roots.`;
  const made = itsOwn(asked, projects, root);
  if ("not" in made) return `${why} ${made.not}${has}`;
  return has === ""
    ? `${why} Give ${OWN}\n${made.commands}`
    : `${why}${has}\nOr give ${OWN}\n${made.commands}`;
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
  const flagRoot =
    typeof values.root === "string"
      ? isAbsolute(values.root)
        ? resolve(values.root)
        : resolve(io.cwd, values.root)
      : undefined;
  const asked: Asked = { io, kind, values };
  let projectId = flagProject;
  let root = flagRoot;
  if (projectId === undefined || root === undefined) {
    const { projects } = await client.json<ProjectsResponse>("GET", "/v1/projects");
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
      const why = `No project root contains ${visible(flagRoot ?? io.cwd)}.`;
      // One that was named, or a repository's: any folder a command is typed in could be the home.
      const folder = flagRoot ?? repositoryTop(io.cwd);
      const elsewhere =
        flagProject === undefined ? undefined : locate(projects, flagRoot ?? io.cwd).best;
      const message = withCommands(why, () => {
        // The named project has no root at all, and another has this folder.
        if (flagProject !== undefined && elsewhere !== undefined) {
          return otherRoot(asked, projects, flagProject, elsewhere.root);
        }
        const made =
          folder !== undefined && isFolder(folder)
            ? itsOwn(asked, projects, folder)
            : {
                not: "Pass --project <id> and --root <path>, as `taskville project list` shows them.",
              };
        return "not" in made ? `${why} ${made.not}` : `${why} Give ${OWN}\n${made.commands}`;
      });
      throw new CliError(EXIT.failure, message);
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
      const asRoot = `The engine takes ${visible(root)} for no root of the project "${visible(projectId)}".`;
      const message = withCommands(asRoot, () => otherRoot(asked, projects, projectId, root));
      throw new CliError(EXIT.failure, message);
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
