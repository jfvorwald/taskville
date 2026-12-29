// The guide's lines for the command of a build (docs/guide/desktop-app.md), run as they are
// written there, against the build that is proved.
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import {
  handler,
  type Layout,
  MAC,
  ok,
  part,
  person,
  realPath,
  runsNode,
  say,
  system32,
  WINDOWS,
} from "./kit.ts";

export const GUIDE = new URL("../../../../docs/guide/desktop-app.md", import.meta.url);

/** What `install codex` says last, without the marks around `/hooks`. */
export const TRUST =
  "Codex runs a new hook only after you trust it: start Codex, open /hooks, and trust the Taskville hooks.";

export type System = "Linux" | "macOS" | "Windows";

/**
 * The line that names the command on each system, the fenced line after a paragraph that begins
 * with the system's name, and every `taskville` command in the section's blocks.
 */
export function guideLines(markdown: string): {
  define: Record<System, string>;
  commands: string[];
} {
  // Git for Windows writes a file with its own line ends unless told not to.
  const section = /^### The `taskville` command of a build\n([\s\S]*?)(?=^##|(?![\s\S]))/m.exec(
    markdown.replaceAll("\r\n", "\n"),
  )?.[1];
  const define = Object.fromEntries(
    (["Linux", "macOS", "Windows"] as const).map((system) => {
      const line = new RegExp(`^${system}[^\\n]*:\\n\\n\`\`\`\\w+\\n([^\\n]+)\\n\`\`\``, "m").exec(
        section ?? "",
      )?.[1];
      if (line === undefined) throw new Error(`The guide has no line for ${system}`);
      return [system, line];
    }),
  ) as Record<System, string>;
  const commands = [...(section ?? "").matchAll(/^```\w+\n([\s\S]*?)^```/gm)]
    .flatMap((block) => (block[1] as string).split("\n"))
    .filter((line) => line.startsWith("taskville "));
  return { define, commands };
}

/** The Mac's line for an app that is not in Applications, whatever letters its path has. */
export function macLine(line: string, app: string): string {
  const named = '"/Applications/Taskville.app/Contents/Resources"';
  if (!line.includes(named)) throw new Error("The guide's line for macOS names another place");
  return line.replace(named, () => `'${`${app}/Contents/Resources`.replaceAll("'", "'\\''")}'`);
}

/** Where the guide's line looks for the build: a folder in one's own, or Applications. */
const PLACE = { Linux: "Taskville-linux-x64", Windows: "Taskville-win32-x64" };

export function guideCommands(build: Layout, work: string): void {
  part("The guide's lines for the build's own command line, as they are written");
  const who = person(join(work, "guide-person"));
  const system: System = WINDOWS ? "Windows" : MAC ? "macOS" : "Linux";
  const { define, commands } = guideLines(readFileSync(GUIDE, "utf8"));
  let line = define[system];
  if (system === "macOS") {
    // Not moved to Applications, which is not the proof's to write in: the one change to the line.
    line = macLine(line, join(build.root, "Taskville.app"));
  } else {
    // The folder the line names, as a link to the build.
    const at = join(who.env.HOME as string, PLACE[system]);
    symlinkSync(build.root, at, WINDOWS ? "junction" : "dir");
  }
  say(`    ${line}`);
  const project = join(who.dir, "synthetic project \u00fc");
  mkdirSync(project, { mode: 0o700 });
  execFileSync("git", ["init", "-q"], { cwd: project, env: who.env });

  // The proof has nobody to say yes: `--yes` is added to each command.
  const run = (command: string) => {
    const script = `${line}\n${command} --yes`;
    const result = WINDOWS
      ? spawnSync(
          system32("WindowsPowerShell\\v1.0\\powershell.exe"),
          // By the environment: a command line would be read once more on the way.
          [
            "-NoProfile",
            "-NonInteractive",
            "-Command",
            "Invoke-Expression $env:TASKVILLE_PROOF_CODE",
          ],
          {
            cwd: project,
            env: { ...who.env, TASKVILLE_PROOF_CODE: `${script}\nexit $LASTEXITCODE` },
            encoding: "utf8",
          },
        )
      : spawnSync("/bin/sh", ["-c", script], { cwd: project, env: who.env, encoding: "utf8" });
    if (result.status !== 0) say(`    ${result.stdout}${result.stderr}`);
    ok(`\`${command}\` ends with 0`, result.status === 0);
    return result.stdout;
  };
  const [install, ...remove] = commands as [string, ...string[]];
  const claude = join(project, ".claude/settings.local.json");
  const codex = join(project, ".codex/hooks.json");
  const node = realPath(build.node);

  const said = run(install);
  ok("and says to trust the hooks in Codex, as the guide does", said.includes(TRUST));
  ok(
    `the hooks it wrote run the Node that the build brings (${node})`,
    runsNode(handler(codex, "SessionStart"), node),
  );
  // What the app's own screen connects, so that there is something for the other line to remove.
  run("taskville install claude-code --scope project");
  ok("and so do Claude Code's", runsNode(handler(claude, "SessionStart"), node));
  for (const command of remove) run(command);
  const left = [claude, codex].map((file) => {
    try {
      return readFileSync(file, "utf8");
    } catch {
      return "";
    }
  });
  ok("after the two removals neither file runs anything", !left.join("").includes("taskville"));
}
