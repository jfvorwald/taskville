// The names the owner chose for what others see (M12.05), in `<home>/watch-names.json`, mode
// 0600. Each is checked with the safe list's own schema when it is set and when it is read: one
// bad name would stop the whole state from being sent.

import { lstatSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { WatchInput } from "@taskville/domain/watch";
import { openPrivateHome } from "@taskville/engine/src/config/private-files.ts";
import { replaceFile } from "@taskville/engine/src/config/replace-file.ts";
import { WATCH_NAME_MAX, watchNameSchema } from "@taskville/protocol";
import { CliError, EXIT } from "../errors.ts";
import { readPlain } from "./state.ts";

export const NAMES_FILE = "watch-names.json";
/** Far more than a name for every project there could be. */
const MAX_NAMES_BYTES = 256 * 1024;

export type Names = WatchInput["names"];

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isName = (value: unknown): value is string => watchNameSchema.safeParse(value).success;

export function readNames(home: string): Names {
  const path = join(home, NAMES_FILE);
  try {
    lstatSync(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { projects: {} };
    throw error;
  }
  const broken = () =>
    new CliError(
      EXIT.failure,
      `The names file ${path} cannot be used: it must be a plain file of yours, with mode 600, that holds names. Fix or remove it, then set the names again`,
    );
  let value: unknown;
  try {
    value = JSON.parse(readPlain(path, MAX_NAMES_BYTES)?.text ?? "");
  } catch {
    throw broken();
  }
  if (!isObject(value)) throw broken();
  const { session, projects = {} } = value;
  if (!isObject(projects)) throw broken();
  return {
    ...(isName(session) ? { session } : {}),
    projects: Object.fromEntries(
      Object.entries(projects).filter((e): e is [string, string] => isName(e[1])),
    ),
  };
}

export function setName(home: string, of: "sessions" | { project: string }, name: string): void {
  if (!isName(name)) {
    throw new CliError(
      EXIT.failure,
      `A name has 1 to ${WATCH_NAME_MAX} characters that can all be seen, and no space at its ends`,
    );
  }
  const names = readNames(home);
  const next =
    of === "sessions"
      ? { ...names, session: name }
      : { ...names, projects: { ...names.projects, [of.project]: name } };
  const path = join(home, NAMES_FILE);
  const temp = `${path}.${process.pid}.tmp`;
  const problem = openPrivateHome(home);
  if (problem !== undefined) throw new CliError(EXIT.auth, problem);
  mkdirSync(home, { recursive: true, mode: 0o700 });
  rmSync(temp, { force: true });
  writeFileSync(temp, `${JSON.stringify(next)}\n`, { mode: 0o600, flag: "wx" });
  replaceFile(temp, path);
}
