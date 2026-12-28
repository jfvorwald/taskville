import { realpathSync } from "node:fs";
import { join } from "node:path";
import {
  openPrivateHome,
  type PrivateOptions,
  plannedHomeProblem,
  programCheck,
} from "@taskville/engine/src/config/private-files.ts";
import { CliError, EXIT } from "../errors.ts";
import type { Plan } from "./install.ts";
import { readState, writeAtomic } from "./install-files.ts";
import {
  type HookFiles,
  powershellCommand,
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
  const runtime = realpathSync(process.execPath);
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
  ].map((file) => ({ ...file, changes: readState(file.path).text !== file.source }));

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
