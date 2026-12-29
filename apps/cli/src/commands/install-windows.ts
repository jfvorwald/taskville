import { randomUUID } from "node:crypto";
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  realpathSync,
  rmdirSync,
  rmSync,
} from "node:fs";
import { dirname, join } from "node:path";
import {
  type FileList,
  fileList,
  openPrivateHome,
  type PrivateOptions,
  plannedHomeProblem,
  programCheck,
  sameList,
} from "@taskville/engine/src/config/private-files.ts";
import { CliError, EXIT } from "../errors.ts";
import type { Plan } from "./install.ts";
import { type FileState, readBytes, writeAtomic } from "./install-files.ts";
import {
  type HookFiles,
  powershellCommand,
  powershellQuote,
  WINDOWS_FILTER_NAME,
  WINDOWS_HOOK_NAME,
} from "./install-settings.ts";

// The hooks on Windows (M13.03): the shell shims' work is done by one Node program,
// hooks/taskville-hook.mjs, so that no hook needs a POSIX shell, curl or Git Bash. Claude Code
// runs it with no shell (`command` with `args`); Codex has no such form and runs a command string
// with PowerShell. Both get the Node that ran the installer, by its full path.

const fail = (message: string): never => {
  throw new CliError(EXIT.failure, message);
};

const refused = (p: Plan, why: string): never =>
  fail(`settings file ${p.target.shown} ${why}; nothing was written`);

const UNCHECKED = "cannot be checked for an access list of its own";
const INHERITED = 0x10;

/** A list without what a file does not take from its folder, which a new file would not have. */
const fromFolder = ({ entries }: FileList): FileList => ({
  protected: false,
  entries: entries?.filter((entry) => (entry.flags & INHERITED) !== 0),
});

const otherList = (p: Plan): never =>
  refused(
    p,
    `has an access list that a rewritten file would not have (in PowerShell, icacls ${powershellQuote(p.target.path)} /reset gives it its folder's list again)`,
  );

/**
 * Refuses a settings file that cannot be replaced, or that a new file would not stand in for: the
 * file is written beside the old one and renamed over it. Reads only, for before the yes.
 */
export function checkReplaceable(p: Plan, state: FileState): void {
  const { path } = p.target;
  if (state.text === undefined) return;
  try {
    // Also how a read-only file is found, which a rename cannot replace; nothing is written.
    closeSync(openSync(path, "r+"));
  } catch (error) {
    refused(p, `cannot be written (${(error as NodeJS.ErrnoException).code})`);
  }
  const list = fileList(path, p.io.checkWindows);
  if (list === undefined) refused(p, UNCHECKED);
  else if (!sameList(list, fromFolder(list))) otherList(p);
}

/**
 * After the yes and before anything else: makes the settings file's folder where it is missing,
 * and a file in it, to see that one can be made there and that it gets the old file's list, which
 * both new files, the backup and the replacement, would get. Returns what takes the made folders
 * away again.
 */
export function prepareReplace(p: Plan, state: FileState): () => void {
  const { path } = p.target;
  const folder = dirname(path);
  const missing: string[] = [];
  for (let at = folder; !existsSync(at) && dirname(at) !== at; at = dirname(at)) missing.push(at);
  const undo = () => {
    // Only what is empty goes: rmdir leaves a folder that something was put into.
    for (const made of missing) {
      try {
        rmdirSync(made);
      } catch {
        return;
      }
    }
  };
  const probe = join(folder, `.taskville-probe-${randomUUID()}`);
  try {
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    closeSync(openSync(probe, "wx"));
    if (state.text !== undefined) {
      const old = fileList(path, p.io.checkWindows);
      const next = fileList(probe, p.io.checkWindows);
      if (old === undefined || next === undefined) return refused(p, UNCHECKED);
      if (!sameList(next, old)) otherList(p);
    }
    rmSync(probe);
    return undo;
  } catch (error) {
    rmSync(probe, { force: true });
    undo();
    if (error instanceof CliError) throw error;
    return refused(
      p,
      `cannot be replaced: no file can be made in ${folder} (${(error as Error).message})`,
    );
  }
}

/** The events whose text passes the context filter first. */
const CONTEXT_EVENTS = ["SessionStart", "UserPromptSubmit"];

export interface WindowsSources {
  /** The text of taskville-hook.mjs and of context-filter.mjs, as shipped. */
  hook: string;
  filter: string;
}

/**
 * Checks, without writing, that the hooks can be installed, and says what they would be. The home
 * is made, with its access list, only by `install()`.
 */
export function windowsHooks(
  p: Plan,
  tool: "claude-code" | "codex",
  url: string,
  sources: WindowsSources,
  notes: string[],
): HookFiles {
  const check: PrivateOptions = { platform: "win32", run: p.io.checkWindows };
  // The path as Windows itself names it, which is what is checked and written.
  const runtime = realpathSync.native(process.execPath);
  const program = programCheck(runtime, check);
  if ("problem" in program) {
    return fail(
      `${program.problem} Run Taskville with a Node that only you, the system and administrators can change; nothing was written.`,
    );
  }
  const problem = plannedHomeProblem(p.home, check);
  if (problem !== undefined) fail(problem);

  const script = join(p.home, "hooks", WINDOWS_HOOK_NAME);
  const filter = join(p.home, "hooks", WINDOWS_FILTER_NAME);
  const files = [
    { label: "Hook program", path: script, source: sources.hook },
    { label: "Context filter", path: filter, source: sources.filter },
  ].map((file) => ({
    ...file,
    changes: !readBytes(file.path).bytes?.equals(Buffer.from(file.source)),
  }));

  const optIn = p.values["prompt-line"] === true;
  const words = (event: string) => {
    const context = CONTEXT_EVENTS.includes(event);
    const line = event === "UserPromptSubmit" && optIn ? ["--prompt-line"] : [];
    return [
      script,
      tool,
      context ? "context" : "tool",
      p.home,
      url,
      program.me,
      ...(context ? [event, ...line] : []),
    ];
  };
  return {
    command:
      tool === "claude-code"
        ? (event) => ({ command: runtime, args: words(event) })
        : (event) => powershellCommand([runtime, ...words(event)]),
    permission: powershellCommand([runtime, script, tool, "permission", p.home, url, program.me]),
    changes: files.some((file) => file.changes),
    preview: [
      tool === "claude-code"
        ? `Hooks run ${runtime} with no shell, which needs Claude Code 2.1.139 or later.`
        : `Hooks run ${runtime} through PowerShell, as Codex runs every command hook.`,
      ...files.map((file) =>
        file.changes
          ? `${file.label}: copy to ${file.path}`
          : `${file.label}: ${file.path} is current`,
      ),
      ...notes,
    ],
    install() {
      // Before anything goes into it: a folder Node made would take its parent's access list.
      const changed = openPrivateHome(p.home, { ...check, fresh: true });
      if (changed !== undefined) fail(changed);
      for (const file of files) writeAtomic(file.path, file.source, undefined);
    },
  };
}
