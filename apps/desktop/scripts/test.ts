// `pnpm test:desktop`: typechecks the Electron side and runs the real app (e2e/).
import { type SpawnSyncOptions, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { pnpmStart } from "../../engine/src/config/programs.ts";
import { electronPath } from "./electron.ts";

const root = fileURLToPath(new URL("../../../", import.meta.url));
function run(command: string, args: string[], more: SpawnSyncOptions = {}): void {
  const done = spawnSync(command, args, { cwd: root, stdio: "inherit", ...more });
  if (done.status !== 0) process.exit(done.status ?? 1);
}
function pnpm(...words: string[]): void {
  const { command, args, shell } = pnpmStart(words);
  run(command, args, { shell });
}

const electron = electronPath();
// Always: the app reads what the page of this tree says, and an older build may say less.
pnpm("--filter", "@taskville/web", "build");
pnpm("exec", "tsc", "--noEmit", "-p", "apps/desktop/tsconfig.json");
// By Node and without a shell: a filter such as -t "a new window" is one word.
const vitest = fileURLToPath(new URL("vitest.mjs", import.meta.resolve("vitest/package.json")));
run(
  process.execPath,
  [vitest, "run", "-c", "apps/desktop/e2e/vitest.config.ts", ...process.argv.slice(2)],
  { env: { ...process.env, TASKVILLE_ELECTRON: electron } },
);
