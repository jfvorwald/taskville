import { chmodSync, lstatSync, mkdirSync } from "node:fs";
import { homedir as osHomedir } from "node:os";
import { join, resolve } from "node:path";
import { loadOrCreateToken } from "../auth/token-file.ts";
import {
  enterHome,
  macListProblem,
  openPrivateHome,
  type ReadAcl,
  type RunPowerShell,
  readMacList,
} from "./private-files.ts";

/** Raised when the Taskville home cannot be used safely. */
export class HomeError extends Error {
  override name = "HomeError";
}

export interface HomePaths {
  home: string;
  /** Optional user-edited settings (see config.ts). */
  config: string;
  /** CLI and telemetry-shim token, mode 0600. */
  token: string;
  /** Permission-bridge token, mode 0600. Separate so neither can stand in for the other. */
  bridgeToken: string;
  /** Event log and projections (storage module). */
  db: string;
  /** Evidence bodies (M2.06). */
  evidenceDb: string;
  /** Telemetry shim spool, ingested on the next engine start. */
  spoolDir: string;
}

export interface ResolveHomeOptions {
  /** The `--home` flag, if given. */
  flag?: string | undefined;
  env?: Record<string, string | undefined>;
  homedir?: string;
  cwd?: string;
  /** Whose rules apply; absent is `process.platform`. */
  platform?: string | undefined;
}

/**
 * `--home`, else `$TASKVILLE_HOME`, else `~/.taskville`, as an absolute path. On Windows it has
 * come through the door (`private-files.ts`): the real folder behind any link above it, or a
 * `HomeError`.
 */
export function resolveHome(options: ResolveHomeOptions = {}): string {
  return entered(givenHome(options), { platform: options.platform });
}

function entered(
  home: string,
  options: { platform?: string | undefined; run?: RunPowerShell | undefined },
) {
  const answer = enterHome(home, options);
  if ("problem" in answer) throw new HomeError(answer.problem);
  return answer.home;
}

/** The home as it was given, with any link still in its path. */
export function givenHome(options: ResolveHomeOptions = {}): string {
  const homedir = options.homedir ?? osHomedir();
  const cwd = options.cwd ?? process.cwd();
  const env = options.env ?? process.env;
  const raw = nonEmpty(options.flag) ?? nonEmpty(env.TASKVILLE_HOME) ?? join(homedir, ".taskville");
  return resolve(cwd, expandTilde(raw, homedir));
}

export function homePaths(home: string): HomePaths {
  return {
    home,
    config: join(home, "config.json"),
    token: join(home, "token"),
    bridgeToken: join(home, "bridge-token"),
    db: join(home, "taskville.db"),
    evidenceDb: join(home, "evidence.db"),
    spoolDir: join(home, "spool"),
  };
}

export interface PreparedHome {
  paths: HomePaths;
  cliToken: string;
  bridgeToken: string;
}

/**
 * Creates the home and spool directories (mode 0700, tightened if they
 * already exist with other modes) and both token files (mode 0600, via the
 * auth module), and returns the paths and tokens. Safe to call on every start.
 * On Windows, which has no modes, the home's access list is set when it is created and checked
 * here (`private-files.ts`); no token is made or read unless it passes.
 */
export function ensureHome(
  home: string,
  platform: string = process.platform,
  run?: RunPowerShell,
): PreparedHome {
  const paths = homePaths(entered(home, { platform, run }));
  // Looked at again, whatever was found before: the tokens are written next.
  const problem = openPrivateHome(paths.home, { platform, run, fresh: true });
  if (problem !== undefined) throw new HomeError(problem);
  ensurePrivateDir(paths.home, { shut: true });
  // Behind the home, which is shut.
  ensurePrivateDir(paths.spoolDir);
  const cliToken = loadOrCreateToken(paths.token);
  const bridgeToken = loadOrCreateToken(paths.bridgeToken);
  if (cliToken === bridgeToken) {
    throw new HomeError(
      `${paths.token} and ${paths.bridgeToken} hold the same token; delete ${paths.bridgeToken} so a new one is created`,
    );
  }
  return { paths, cliToken, bridgeToken };
}

/**
 * `read` reads a macOS access list; null leaves the list unread. `shut` says that nobody else has
 * any business in the folder (`macListProblem`), as in the home.
 */
export function ensurePrivateDir(
  dir: string,
  { read = readMacList, shut = false }: { read?: ReadAcl | null; shut?: boolean } = {},
): void {
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
  } catch (err) {
    // With the code and the path, by which a person is told what to do.
    const { code, message } = err as NodeJS.ErrnoException;
    const error = new HomeError(`cannot create directory ${dir}: ${message}`);
    throw Object.assign(error, { code, path: dir });
  }
  // lstat, not stat: a symlink would make the chmod below change some other folder.
  const stats = lstatSync(dir);
  if (stats.isSymbolicLink()) {
    throw new HomeError(
      `${dir} is a symlink; set TASKVILLE_HOME or --home to the real folder instead`,
    );
  }
  if (!stats.isDirectory()) throw new HomeError(`${dir} exists but is not a directory`);
  const uid = process.getuid?.();
  if (uid !== undefined && stats.uid !== uid) {
    throw new HomeError(`${dir} is owned by another user`);
  }
  // Before the mode is touched: a refusal changes nothing.
  const open = macListProblem(dir, read ?? undefined, { shut });
  if (open !== undefined) throw new HomeError(open);
  if ((stats.mode & 0o777) !== 0o700) chmodSync(dir, 0o700);
}

function nonEmpty(value: string | undefined): string | undefined {
  return value === undefined || value === "" ? undefined : value;
}

/** Expands a leading `~` or `~/`. Other `~user` forms are left alone. */
export function expandTilde(path: string, homedir: string): string {
  if (path === "~") return homedir;
  if (path.startsWith("~/")) return join(homedir, path.slice(2));
  return path;
}
