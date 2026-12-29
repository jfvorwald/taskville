import { posix, win32 } from "node:path";
import { isMatchablePath } from "@taskville/engine/src/sources/claude-code/resolve-project.ts";
import type { CreateProjectResponse, ProjectsResponse } from "@taskville/protocol";
import type { Io } from "../context.ts";
import { parseCommand, printJson, required } from "../context.ts";
import { CliError, EXIT } from "../errors.ts";

const ADD = "taskville project add --name <name> [--id <id>] [--root <dir>]...";
const LIST = "taskville project list";

/** On Windows: what is said of a folder that no session's could be matched against. */
export const NOT_MATCHABLE =
  "cannot be matched against the folder of a session; name a folder on a drive or a network share, without a name ending in a dot or a space";

/** Whether `path` names a drive or a share and a folder there, so needs no folder to start from. */
export const isWholeOnWindows = (path: string): boolean => /^(?:[A-Za-z]:|[\\/])[\\/]/.test(path);

export async function project(io: Io, args: string[]): Promise<number> {
  const [sub, ...rest] = args;
  if (sub === "add") return add(io, rest);
  if (sub === "list") return list(io, rest);
  throw new CliError(EXIT.failure, `Unknown project command\nUsage: ${ADD}\n       ${LIST}`);
}

async function add(io: Io, args: string[]): Promise<number> {
  const { values, context } = parseCommand(
    io,
    args,
    { name: { type: "string" }, id: { type: "string" }, root: { type: "string", multiple: true } },
    ADD,
  );
  const name = required(values, "name", ADD);
  const roots = rootsFrom(io, (values.root as string[] | undefined) ?? []);
  const body = { ...(typeof values.id === "string" ? { id: values.id } : {}), name, roots };
  const created = await context.client().json<CreateProjectResponse>("POST", "/v1/projects", body);
  if (context.json) printJson(io, created);
  else io.stdout(`Added project ${created.id} (${created.name})\n`);
  return EXIT.ok;
}

/**
 * The roots as absolute folders, from the folder the command was typed in (which on Windows also
 * gives a root without a drive its drive). There, a root that no session's folder could be matched
 * against is refused instead of being kept and never matching.
 */
function rootsFrom(io: Io, typed: readonly string[]): string[] {
  const windows = (io.platform ?? process.platform) === "win32";
  return typed.map((root, index) => {
    const full = (windows ? win32 : posix).resolve(io.cwd, root);
    // One typed whole is also judged as typed: resolving takes `..` away, which Windows does not
    // do behind `\\?\`.
    const whole = isWholeOnWindows(root);
    if (
      windows &&
      !(isMatchablePath(full, "win32") && (!whole || isMatchablePath(root, "win32")))
    ) {
      // The argument is not repeated: a folder's name may be a secret.
      throw new CliError(EXIT.failure, `--root number ${index + 1} ${NOT_MATCHABLE}`);
    }
    return full;
  });
}

async function list(io: Io, args: string[]): Promise<number> {
  const { context } = parseCommand(io, args, {}, LIST);
  const body = await context.client().json<ProjectsResponse>("GET", "/v1/projects");
  if (context.json) printJson(io, body);
  else {
    for (const p of body.projects) {
      io.stdout(
        `${p.id}\t${p.name}\t${p.roots.length === 0 ? "-" : p.roots.join(",")}\t${p.head}\n`,
      );
    }
  }
  return EXIT.ok;
}
