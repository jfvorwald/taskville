import { execFile } from "node:child_process";
import { realpathSync } from "node:fs";
import { basename, isAbsolute, relative, sep } from "node:path";
import { slugify } from "@taskville/engine/src/config/config.ts";
import { sameFolder } from "@taskville/engine/src/sources/claude-code/resolve-project.ts";
import type { CreateProjectResponse, ProjectsResponse } from "@taskville/protocol";
import type { Io } from "../context.ts";
import { parseCommand } from "../context.ts";
import { CliError, EXIT } from "../errors.ts";
import { install, onWindows } from "./install.ts";
import { powershellQuote, shellQuote } from "./install-settings.ts";

const USAGE =
  "taskville init [--name <name>] [--yes] [--no-hooks] [--ask-first] [--home <dir>] [--url <base>]";
const NO_HOOKS = "To add the project without hooks, run: taskville init --no-hooks";
const LATER =
  "To watch Claude Code sessions here later, run: taskville install claude-code --scope project";

/**
 * The Git top-level of the current folder as a real path, or undefined outside a repository.
 * Throws where there is no git to ask.
 */
function gitTopLevel(io: Io): Promise<string | undefined> {
  return new Promise((resolve, reject) => {
    execFile(
      "git",
      ["rev-parse", "--show-toplevel"],
      { cwd: io.cwd, env: { ...process.env, ...io.env }, encoding: "utf8" },
      (error, stdout) => {
        if (error?.code === "ENOENT") {
          return reject(
            new CliError(EXIT.failure, "git was not found. Install Git, then try again."),
          );
        }
        // Only the end of the line goes: a folder's name can end in a space.
        const top = stdout.replace(/\r?\n$/, "");
        if (error !== null || top === "") return resolve(undefined);
        try {
          resolve(realpathSync(top));
        } catch {
          resolve(top);
        }
      },
    );
  });
}

/** `base`, or `base-2`, `base-3`, ... when a project already has that ID. */
export function freeId(base: string, taken: Set<string>): string {
  const root = base === "" ? "project" : base.slice(0, 55);
  let id = root;
  for (let n = 2; taken.has(id); n += 1) id = `${root}-${n}`;
  return id;
}

/**
 * `taskville init`: adds the Git top-level of the current folder as a project (once) and offers
 * the project-scope Claude Code hooks through the same flow as `install` (M7.10). With
 * `--ask-first` the project is part of what is shown and asked for, and a no adds nothing (M13.05).
 */
export async function init(io: Io, args: string[]): Promise<number> {
  const { values, context } = parseCommand(
    io,
    args,
    {
      name: { type: "string" },
      yes: { type: "boolean" },
      "no-hooks": { type: "boolean" },
      "ask-first": { type: "boolean" },
    },
    USAGE,
  );
  const top = await gitTopLevel(io);
  if (top === undefined) {
    throw new CliError(
      EXIT.failure,
      "This folder is not inside a Git repository; run taskville init from your project folder.",
    );
  }
  // A repository's own config can name any folder as its top (`core.worktree`).
  const below = relative(realpathSync.native(top), realpathSync.native(io.cwd));
  if (isAbsolute(below) || below.split(sep)[0] === "..") {
    throw new CliError(
      EXIT.failure,
      `Git says that this repository's folder is ${top}, which does not hold this folder (see core.worktree in .git/config), so nothing was written.`,
    );
  }
  const name = typeof values.name === "string" && values.name !== "" ? values.name : basename(top);
  // The engine refuses such a name too, but this shows it before the engine is asked.
  if (/\p{Cc}/u.test(name + top)) {
    throw new CliError(EXIT.failure, "The project's name or folder contains a control character");
  }
  const client = context.client();
  const listed = async () => {
    const { projects } = await client.json<ProjectsResponse>("GET", "/v1/projects");
    return {
      projects,
      existing: projects.find((p) => p.roots.some((root) => sameFolder(root, top, io.platform))),
    };
  };
  const hooks = ["claude-code", "--scope", "project", "--project-dir", top];
  const engine = ["--home", context.home, "--url", context.url];
  const alreadyThere = (p: { id: string; name: string }) =>
    io.stdout(`${p.name} is already set up (project ${p.id}, ${top}).\n`);
  const { projects, existing } = await listed();
  const yes = values.yes === true;
  const askFirst = values["ask-first"] === true;
  const ask = io.confirm;
  const offered = values["no-hooks"] !== true && (yes || askFirst || ask !== undefined);
  // On Windows the hooks can fail for reasons the folder itself does not show (who may change Node
  // or the Taskville folder), so they are tried first, and nothing is added where they cannot work.
  if (offered && existing === undefined && onWindows(io)) {
    try {
      await install({ ...io, stdout: () => {} }, [...hooks, ...engine, "--dry-run"]);
    } catch (error) {
      throw new CliError(
        EXIT.failure,
        `Taskville cannot install the hooks here, so nothing was added. ${(error as Error).message}\n${NO_HOOKS}`,
      );
    }
  }
  const id = freeId(slugify(name), new Set(projects.map((p) => p.id)));
  let added = false;
  const add = async () => {
    const created = await client.json<CreateProjectResponse>("POST", "/v1/projects", {
      id,
      name,
      roots: [top],
    });
    added = true;
    io.stdout(`Added project ${created.name} (${created.id}) for ${top}.\n`);
  };
  // With `--ask-first` a new project waits for the yes, like the hooks. On Windows it also waits
  // where the hooks are offered: `install` adds it once the folder for the settings is made.
  const deferred = !askFirst && offered && existing === undefined && onWindows(io);
  let waiting = (askFirst || deferred) && existing === undefined;
  if (existing !== undefined) alreadyThere(existing);
  else if (waiting) io.stdout(`Project: add ${name} (${id}) for ${top}\n`);
  else await add();
  let adding = false;
  const addWaiting = async () => {
    if (!waiting) return;
    adding = true;
    // Somebody may have added it while this one was read.
    const { existing: early } = await listed();
    if (early === undefined) await add();
    else alreadyThere(early);
    waiting = false;
  };
  /** For a project alone, where there is nothing to say yes to in `install`. */
  const askWaiting = async () => {
    if (!waiting) return;
    if (!yes && io.confirm === undefined) {
      throw new CliError(
        EXIT.failure,
        "not a terminal, so nothing was written; review what is shown above and rerun with --yes",
      );
    }
    if (!yes && !(await io.confirm?.(`Add ${name}?`))) {
      throw new CliError(EXIT.failure, "not confirmed; nothing was written");
    }
    await addWaiting();
  };

  const next = `Next: open ${context.url} in your browser.\n`;
  if (values["no-hooks"] === true) {
    await askWaiting();
    io.stdout(`${next}${LATER}\n`);
    return EXIT.ok;
  }
  if (!yes && !askFirst && ask === undefined) {
    io.stdout(`${next}${LATER}\n`);
    return EXIT.ok;
  }
  let declined = false;
  let installed = false;
  const confirm =
    ask === undefined
      ? undefined
      : async (question: string) => {
          const both = waiting && !deferred;
          const answer = await ask(both ? `Add ${name} and w${question.slice(1)}` : question);
          declined = !answer;
          return answer;
        };
  try {
    const code = await install(
      { ...io, confirm },
      [...hooks, ...engine, ...(yes ? ["--yes"] : [])],
      addWaiting,
    );
    installed = true;
    // The hooks were there already, so nothing has asked yet.
    await (deferred ? addWaiting() : askWaiting());
    io.stdout(next);
    return code;
  } catch (error) {
    if (!declined && added && !io.signal?.aborted) {
      // There is no way to take a project back, so what is done and what is left is said.
      const quote = onWindows(io) ? powershellQuote : shellQuote;
      const given = (["home", "url"] as const).flatMap((flag) => {
        const value = values[flag];
        return typeof value === "string" ? [`--${flag}`, quote(value)] : [];
      });
      const command = [
        "taskville install claude-code --scope project --project-dir",
        quote(top),
        ...given,
      ].join(" ");
      throw new CliError(
        error instanceof CliError ? error.code : EXIT.failure,
        `${name} was added as a project, but its hooks were not installed (${(error as Error).message}); put that right and run: ${command}`,
      );
    }
    // The hooks failed before the project was added: it can still be added without them.
    if (!declined && !installed && waiting && !adding && !io.signal?.aborted) {
      throw new CliError(
        error instanceof CliError ? error.code : EXIT.failure,
        `${(error as Error).message}\n${NO_HOOKS}`,
      );
    }
    if (!declined || askFirst) throw error;
    // A no to the hooks alone: the project is added as everywhere.
    if (deferred) await addWaiting();
    io.stdout(`${next}${LATER}\n`);
    return EXIT.ok;
  }
}
