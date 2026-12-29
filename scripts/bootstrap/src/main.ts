// `pnpm bootstrap`: the entry that fills in the real io for bootstrap.ts (M7.10).

import { spawn, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { pnpmStart, searchPathOnly } from "../../../apps/engine/src/config/programs.ts";
import { bootstrap } from "./bootstrap.ts";

const root = fileURLToPath(new URL("../../../", import.meta.url));

searchPathOnly();

function pnpmVersion(): string | undefined {
  const pnpm = pnpmStart(["--version"]);
  const r = spawnSync(pnpm.command, pnpm.args, { cwd: root, encoding: "utf8", shell: pnpm.shell });
  return r.status === 0 ? r.stdout.trim() : undefined;
}

async function ask(question: string): Promise<boolean> {
  const { createInterface } = await import("node:readline/promises");
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return /^(y|yes)$/i.test((await rl.question(`${question} [y/N] `)).trim());
  } finally {
    rl.close();
  }
}

bootstrap(process.argv.slice(2), {
  stdout: (text) => process.stdout.write(text),
  stderr: (text) => process.stderr.write(text),
  root,
  packageJson: JSON.parse(readFileSync(`${root}package.json`, "utf8")),
  nodeVersion: process.versions.node,
  pnpmVersion: pnpmVersion(),
  run: (command, args, cwd, options) =>
    new Promise((resolve) => {
      const quiet = options?.quiet === true;
      const start = command === "pnpm" ? pnpmStart(args) : { command, args, shell: false };
      const child = spawn(start.command, start.args, {
        cwd,
        shell: start.shell,
        stdio: quiet ? ["inherit", "pipe", "pipe"] : "inherit",
      });
      if (quiet) {
        for (const stream of [child.stdout, child.stderr]) {
          stream?.setEncoding("utf8");
          stream?.on("data", (chunk: string) => options?.output?.(chunk));
        }
      }
      child.once("error", () => resolve(1));
      child.once("close", (code) => resolve(code ?? 1));
    }),
  confirm: process.stdin.isTTY ? ask : undefined,
}).then((code) => {
  process.exitCode = code;
});
