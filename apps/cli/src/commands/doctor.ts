import {
  accessSync,
  constants,
  existsSync,
  lstatSync,
  readFileSync,
  realpathSync,
  statSync,
} from "node:fs";
import { delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { homePaths } from "@taskville/engine/src/config/home.ts";
import { onLocalDrive, presentHomeProblem } from "@taskville/engine/src/config/private-files.ts";
import { resolveWebDir } from "@taskville/engine/src/config/web-dir.ts";
import { containsFolder } from "@taskville/engine/src/sources/claude-code/resolve-project.ts";
import type { ProjectsResponse } from "@taskville/protocol";
import { EngineClient, NoToken, OtherAddress } from "../client.ts";
import {
  type Context,
  type DoctorProbes,
  discoverUrl,
  type Io,
  visible as oneLine,
  parseCommand,
} from "../context.ts";
import { databaseTrouble } from "../database.ts";
import { CliError, EXIT } from "../errors.ts";
import { onWindows } from "./install.ts";
import { readBytes } from "./install-files.ts";
import {
  isTaskvilleHook,
  SHIM_NAME,
  shellQuote,
  WINDOWS_FILTER_NAME,
  WINDOWS_HOOK_NAME,
} from "./install-settings.ts";

const USAGE = "taskville doctor [--json] [--home <dir>] [--url <base>]";
const REPO_PACKAGE = fileURLToPath(new URL("../../../../package.json", import.meta.url));
const FALLBACK_ENGINES = ">=26.8.2 <27";

export interface Check {
  id: string;
  status: "ok" | "warn" | "fail";
  message: string;
  fix?: string;
}

const ok = (id: string, message: string): Check => ({ id, status: "ok", message });
const fail = (id: string, message: string, fix: string): Check => ({
  id,
  status: "fail",
  message,
  fix,
});

/** Notes a `/health` that says the database cannot be read: 503 with `db: "error"`. */
class HealthProbe extends EngineClient {
  cannotRead = false;

  protected override async fetch(url: string, init: RequestInit): Promise<Response> {
    const response = await super.fetch(url, init);
    if (response.status === 503) {
      const body = (await response
        .clone()
        .json()
        .catch(() => undefined)) as { db?: unknown } | undefined;
      this.cannotRead = body?.db === "error";
    }
    return response;
  }
}

/** `start` is how this home's engine is started. */
function realProbes(context: Context, start: string): DoctorProbes {
  return {
    nodeVersion: process.versions.node,
    webClientBuilt: () => resolveWebDir(context.io.env).dir !== undefined,
    engineHealthy: async (url) => {
      // The proof's two askings, and the question itself.
      const signal = AbortSignal.timeout(6000);
      const { home, io, askedBy } = context;
      const client = new HealthProbe({ url, home, signal, io, askedBy });
      try {
        await (await client.send("GET", "/health")).body?.cancel();
        return true;
      } catch (error) {
        if (!(error instanceof CliError)) return false;
        // The engine's 401 or 403: a token file of no use is this computer's own matter.
        if (error.code === EXIT.auth && !(error instanceof NoToken)) return "unauthorized";
        if (client.cannotRead) {
          const file = discoverUrl(io, home) === url ? ` (${oneLine(homePaths(home).db)})` : "";
          return {
            why: `the engine at ${url} cannot read its database${file}`,
            fix: `stop that engine (Ctrl-C where it runs), then ${start}, which says what to do`,
          };
        }
        // An engine that could not answer well is no answer; else, why nothing was sent.
        if (error.message.startsWith("Engine error")) return false;
        const own = error instanceof OtherAddress || error instanceof NoToken;
        const fix = own ? { fix: error.fix } : {};
        return { why: error.message, ...fix };
      }
    },
    onPath: (command) =>
      (context.io.env.PATH ?? process.env.PATH ?? "").split(delimiter).some((dir) => {
        // An empty entry would resolve to the current folder, which a shell does not search here.
        if (dir === "") return false;
        try {
          accessSync(join(dir, command), constants.X_OK);
          return true;
        } catch {
          return false;
        }
      }),
    listProjects: async () =>
      (await context.client().json<ProjectsResponse>("GET", "/v1/projects")).projects,
  };
}

const parts = (version: string): number[] => version.split(".").map((n) => Number.parseInt(n, 10));
function compare(a: number[], b: number[]): number {
  for (let i = 0; i < 3; i += 1) {
    const d = (a[i] ?? 0) - (b[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

/** The engines.node range of this repository, as the minimum and the exclusive maximum. */
function enginesRange(): { text: string; min: number[]; max: number[] } {
  let text = FALLBACK_ENGINES;
  try {
    const engines = (
      JSON.parse(readFileSync(REPO_PACKAGE, "utf8")) as { engines?: { node?: string } }
    ).engines?.node;
    if (typeof engines === "string") text = engines;
  } catch {
    // Installed without the repository's package.json: use the range this release was built for.
  }
  const min = /(?:>=)\s*(\d+(?:\.\d+){0,2})/.exec(text)?.[1] ?? "0";
  const max = /<\s*(\d+(?:\.\d+){0,2})/.exec(text)?.[1] ?? "9999";
  return { text, min: parts(min), max: parts(max) };
}

function checkNode(version: string): Check {
  const range = enginesRange();
  const v = parts(version);
  if (compare(v, range.min) >= 0 && compare(v, range.max) < 0) {
    return ok("node", `Node ${version}`);
  }
  const major = range.min[0] ?? 26;
  return fail(
    "node",
    `Node ${version} is outside ${range.text}`,
    `install Node ${major} (for example: nvm install ${major})`,
  );
}

type Settings = { hooks?: Record<string, { hooks?: unknown[] }[]> };

/**
 * A settings file's JSON. Only a regular file is read, so that a FIFO in its place holds nothing;
 * what cannot be read is said in `unread`.
 */
function readSettings(path: string, unread: string[]): Settings | undefined {
  let bytes: Buffer | undefined;
  try {
    // The user's own file may be a link; a project's is not reached (`linkedSettings`).
    bytes = readBytes(existsSync(path) ? realpathSync(path) : path).bytes;
  } catch (error) {
    unread.push(`; ${(error as Error).message}`);
    return undefined;
  }
  try {
    return bytes === undefined ? undefined : (JSON.parse(bytes.toString("utf8")) as Settings);
  } catch {
    return undefined;
  }
}

type Hook = { command: string; args?: string[] };

/** An engine's address as the hooks take it: `localhost` is 127.0.0.1, a last slash says nothing. */
const engineAt = (url: string) =>
  url.replace(/(?<=.)\/+$/, "").replace(/^http:\/\/localhost:/, "http://127.0.0.1:");

/**
 * The Taskville hooks in the file that name this Taskville home and engine URL: commands for the
 * shell, or on Windows programs with arguments.
 */
function matchingHooks(
  settings: Settings | undefined,
  home: string,
  url: string,
  windows: boolean,
): Hook[] {
  const wantHome = `TASKVILLE_HOME=${shellQuote(home)} `;
  const sameEngine = (named: string | undefined) =>
    named !== undefined && engineAt(named) === engineAt(url);
  return Object.values(settings?.hooks ?? {})
    .flat()
    .flatMap((group) => (Array.isArray(group?.hooks) ? group.hooks : []))
    .filter(isTaskvilleHook)
    .map((handler) => handler as Hook)
    .filter(({ command, args }) =>
      windows
        ? args?.[3] === home && sameEngine(args[4])
        : args === undefined &&
          command.includes(wantHome) &&
          sameEngine(/ TASKVILLE_URL='([^']*)' /.exec(` ${command}`)?.[1]),
    );
}

/** Why `path` is no file that could be run or read, or undefined. */
function notAFile(path: string): string | undefined {
  try {
    const found = statSync(path, { throwIfNoEntry: false });
    if (found === undefined) return "which is not there";
    return found.isFile() ? undefined : "which is not a file";
  } catch {
    return "which cannot be looked at";
  }
}

/**
 * Why hooks cannot run `program`, or undefined. A project's settings can name anything, so nothing
 * on a share or a network drive is looked up: that would sign in to the server it names.
 */
function programProblem(io: Io, program: string): string | undefined {
  if (!onLocalDrive(program, io.checkWindows)) {
    return "which is not on a local drive, so it was not looked up";
  }
  // A program is named by its full path, so a Node that moved takes the hooks with it.
  return notAFile(program);
}

/**
 * The link on the way to a project's hook settings, if there is one. A project can come from
 * anyone, so a link in it is not followed: it may lead to a share.
 */
function linkedSettings(dir: string): string | undefined {
  const folder = join(dir, ".claude");
  for (const path of [folder, join(folder, "settings.local.json")]) {
    try {
      if (lstatSync(path).isSymbolicLink()) return path;
    } catch {
      return undefined;
    }
  }
  return undefined;
}

function checkHooks(io: Io, home: string, url: string): Check {
  const windows = onWindows(io);
  const configDir = io.env.CLAUDE_CONFIG_DIR;
  const userHome = windows ? io.env.USERPROFILE : io.env.HOME;
  const userDir =
    configDir !== undefined && configDir !== ""
      ? configDir
      : userHome === undefined || userHome === ""
        ? undefined
        : join(userHome, ".claude");
  const unread: string[] = [];
  const inFile = (path: string) => matchingHooks(readSettings(path, unread), home, url, windows);
  const found: { scope: "user" | "project"; hooks: Hook[] }[] = [];
  const user = userDir === undefined ? [] : inFile(join(userDir, "settings.json"));
  if (user.length > 0) found.push({ scope: "user", hooks: user });
  // Project settings live at the project root; look in this folder and each parent.
  for (let dir = resolve(io.cwd); ; dir = dirname(dir)) {
    const link = linkedSettings(dir);
    if (link !== undefined) unread.push(`; ${link} is a link, so it was not read`);
    const project = link === undefined ? inFile(join(dir, ".claude", "settings.local.json")) : [];
    if (project.length > 0) found.push({ scope: "project", hooks: project });
    if (project.length > 0 || dirname(dir) === dir) break;
  }
  if (found.length === 0) {
    return fail(
      "hooks",
      visible(`no Claude Code hooks point at ${home} and ${url}${unread.join("")}`),
      "taskville install claude-code --scope user  (or --scope project)",
    );
  }
  // Claude Code runs the hooks of both files, so every program, hook program and context filter
  // that either uses has to be a file.
  const filter = join(home, "hooks", WINDOWS_FILTER_NAME);
  const usesFilter = ({ command, args }: Hook) =>
    windows ? args?.[2] === "context" : command.includes(" --context ");
  const bad = found.flatMap(({ scope, hooks }) => {
    const programs = windows ? hooks.flatMap((hook) => [hook.command, hook.args?.[0] ?? ""]) : [];
    const needed = [...new Set(programs)].map((path) => ({ path, why: programProblem(io, path) }));
    // `<home>/hooks` or the filter may be a link, which can lead to a share as a program can.
    if (hooks.some(usesFilter)) {
      needed.push({ path: filter, why: windows ? programProblem(io, filter) : notAFile(filter) });
    }
    return needed.flatMap(({ path, why }) =>
      why === undefined
        ? []
        : [{ scope, says: `the hooks in ${scope} settings run ${path}, ${why}` }],
    );
  });
  if (bad.length > 0) {
    const scopes = [...new Set(bad.map(({ scope }) => `--scope ${scope}`))].join(" and ");
    return fail(
      "hooks",
      visible(`${bad.map(({ says }) => says).join("; ")}${unread.join("")}`),
      `taskville install claude-code again, with ${scopes}`,
    );
  }
  const scopes = found.map((f) => f.scope).join(" and ");
  return ok("hooks", visible(`installed in ${scopes} settings for ${url}${unread.join("")}`));
}

function checkShim(io: Io, home: string): Check {
  const windows = onWindows(io);
  const shim = join(home, "hooks", windows ? WINDOWS_HOOK_NAME : SHIM_NAME);
  if (windows) {
    // The program sends nothing from a folder that others may open.
    const check = { platform: "win32", run: io.checkWindows, fresh: true };
    const problem = presentHomeProblem(home, check);
    if (problem !== undefined) {
      return fail("shim", visible(problem), "move that folder away, then taskville start");
    }
    return existsSync(shim)
      ? ok("shim", shim)
      : fail("shim", `${shim} is missing`, "taskville install claude-code --scope user");
  }
  try {
    if ((statSync(shim).mode & 0o111) !== 0) return ok("shim", shim);
    return fail("shim", `${shim} is not executable`, "taskville install claude-code --scope user");
  } catch {
    return fail("shim", `${shim} is missing`, "taskville install claude-code --scope user");
  }
}

/** Replaces control characters (an ESC sequence could rewrite the terminal) with a placeholder. */
export const visible = (text: string): string => text.replace(/\p{Cc}/gu, "�");

/** `fix` is what the engine's own check names, since without an engine there is no list. */
async function checkProject(io: Io, probes: DoctorProbes, fix: string): Promise<Check> {
  const here = [io.cwd];
  try {
    here.push(realpathSync(io.cwd));
  } catch {
    // The folder is gone or unreadable: compare the path as given.
  }
  try {
    const found = (await probes.listProjects()).find((p) =>
      p.roots.some((root) => here.some((d) => containsFolder(root, d, io.platform))),
    );
    if (found !== undefined) return ok("project", visible(`${found.name} (${found.id})`));
    return fail("project", "this folder is not in any project", "taskville init");
  } catch {
    return fail("project", "could not list projects", fix);
  }
}

/** `taskville doctor`: one line per check, with the command that fixes a failing one (M7.10). */
export async function doctor(io: Io, args: string[]): Promise<number> {
  const { values, context } = parseCommand(io, args, {}, USAGE);
  // Without the option another home's engine would start.
  const start = `taskville start${values.home === undefined ? "" : " with the same --home"}`;
  const probes: DoctorProbes = { ...realProbes(context, start), ...io.doctor };
  const checks: Check[] = [checkNode(probes.nodeVersion)];

  checks.push(
    probes.webClientBuilt()
      ? ok("web", "web client is built")
      : fail(
          "web",
          "web client is not built",
          "pnpm bootstrap  (or: pnpm --filter @taskville/web build)",
        ),
  );

  const asked = (values.url as string | undefined) ?? io.env.TASKVILLE_URL;
  const engineUrl = asked ?? discoverUrl(io, context.home);
  const health = engineUrl === undefined ? false : await probes.engineHealthy(engineUrl);
  if (health === true) {
    checks.push(ok("engine", `running at ${engineUrl}`));
  } else if (health === "unauthorized") {
    checks.push(
      fail(
        "engine",
        `the engine at ${engineUrl} rejected the token in ${context.home}`,
        "taskville start  (use the same --home as the running engine)",
      ),
    );
  } else {
    const none = engineUrl === undefined && context.refused === undefined;
    const trouble = none ? databaseTrouble(context.home) : undefined;
    const why =
      engineUrl === undefined
        ? (context.refused ??
          (trouble === undefined
            ? "no engine is running"
            : `no engine is running, and ${trouble.what}`))
        : health === false
          ? `no answer from ${engineUrl}`
          : health.why;
    const fix =
      typeof health === "object"
        ? health.fix
        : trouble === undefined
          ? undefined
          : visible(trouble.fix);
    checks.push(fail("engine", visible(why), fix ?? start));
  }

  checks.push(checkHooks(io, context.home, engineUrl ?? context.url));
  checks.push(checkShim(io, context.home));
  checks.push(
    onWindows(io)
      ? ok("curl", "curl is not needed on Windows: the hooks run under Node")
      : probes.onPath("curl")
        ? ok("curl", "curl is on PATH")
        : fail(
            "curl",
            "curl is not on PATH; the hook shim needs it",
            "install curl with your package manager",
          ),
  );
  const engineFix = checks.find((c) => c.id === "engine")?.fix;
  checks.push(await checkProject(io, probes, engineFix ?? start));

  if (context.json) {
    io.stdout(`${JSON.stringify(checks, null, 2)}\n`);
  } else {
    for (const c of checks) {
      io.stdout(`${c.status} ${c.id}: ${c.message}\n`);
      if (c.fix !== undefined) io.stdout(`      fix: ${c.fix}\n`);
    }
  }
  return checks.some((c) => c.status === "fail") ? EXIT.failure : EXIT.ok;
}
