import { execFile } from "node:child_process";
import { realpathSync } from "node:fs";
import { basename } from "node:path";
import { slugify } from "@taskville/engine/src/config/config.ts";
import type { CreateProjectResponse, ProjectsResponse } from "@taskville/protocol";
import type { Io } from "../context.ts";
import { parseCommand } from "../context.ts";
import { CliError, EXIT } from "../errors.ts";
import { install } from "./install.ts";

const USAGE =
  "taskville init [--name <name>] [--yes] [--no-hooks] [--ask-first] [--home <dir>] [--url <base>]";
const LATER =
  "To watch Claude Code sessions here later, run: taskville install claude-code --scope project";

/** The Git top-level of the current folder as a real path, or undefined outside a repository. */
function gitTopLevel(io: Io): Promise<string | undefined> {
  return new Promise((resolve) => {
    execFile(
      "git",
      ["rev-parse", "--show-toplevel"],
      { cwd: io.cwd, env: { ...process.env, ...io.env }, encoding: "utf8" },
      (error, stdout) => {
        const top = stdout.trim();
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
function freeId(base: string, taken: Set<string>): string {
  const root = base === "" ? "project" : base.slice(0, 55);
  let id = root;
  for (let n = 2; taken.has(id); n += 1) id = `${root}-${n}`;
  return id;
}

/** Asks through `io`, or refuses where nobody can be asked or the answer is no. */
async function agreed(io: Io, question: string): Promise<void> {
  if (io.confirm === undefined) {
    throw new CliError(
      EXIT.failure,
      "not a terminal, so nothing was written; review what is shown above and rerun with --yes",
    );
  }
  if (!(await io.confirm(question))) {
    throw new CliError(EXIT.failure, "not confirmed; nothing was written");
  }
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
  const name = typeof values.name === "string" && values.name !== "" ? values.name : basename(top);
  const client = context.client();
  const { projects } = await client.json<ProjectsResponse>("GET", "/v1/projects");
  const existing = projects.find((p) => p.roots.includes(top));
  const id = freeId(slugify(name), new Set(projects.map((p) => p.id)));
  const add = async () => {
    const created = await client.json<CreateProjectResponse>("POST", "/v1/projects", {
      id,
      name,
      roots: [top],
    });
    io.stdout(`Added project ${created.name} (${created.id}) for ${top}.\n`);
  };
  const yes = values.yes === true;
  const askFirst = values["ask-first"] === true && !yes;
  // With `--ask-first` a new project waits for the yes, like the hooks.
  let waiting = askFirst && existing === undefined;
  if (existing !== undefined) {
    io.stdout(`${existing.name} is already set up (project ${existing.id}, ${top}).\n`);
  } else if (waiting) {
    io.stdout(`Project: add ${name} (${id}) for ${top}\n`);
  } else {
    await add();
  }

  const next = `Next: open ${context.url} in your browser.\n`;
  if (values["no-hooks"] === true) {
    if (waiting) {
      await agreed(io, `Add ${name}?`);
      await add();
    }
    io.stdout(`${next}${LATER}\n`);
    return EXIT.ok;
  }
  const ask = io.confirm;
  if (!yes && !askFirst && ask === undefined) {
    io.stdout(`${next}${LATER}\n`);
    return EXIT.ok;
  }
  let declined = false;
  const confirm =
    ask === undefined
      ? undefined
      : async (question: string) => {
          const asked = waiting ? `Add ${name} and w${question.slice(1)}` : question;
          declined = !(await ask(asked));
          if (!declined && waiting) {
            await add();
            waiting = false;
          }
          return !declined;
        };
  try {
    const code = await install({ ...io, confirm }, [
      "claude-code",
      "--scope",
      "project",
      "--project-dir",
      top,
      "--home",
      context.home,
      "--url",
      context.url,
      ...(yes ? ["--yes"] : []),
    ]);
    // The hooks were there already, so nothing asked yet.
    if (waiting) {
      await agreed(io, `Add ${name}?`);
      await add();
    }
    io.stdout(next);
    return code;
  } catch (error) {
    if (!declined || askFirst) throw error;
    io.stdout(`${next}${LATER}\n`);
    return EXIT.ok;
  }
}
