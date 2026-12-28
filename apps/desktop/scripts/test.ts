// `pnpm test:desktop`: typechecks the Electron side and runs the real app (e2e/).
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { electronPath } from "./electron.ts";

const root = fileURLToPath(new URL("../../../", import.meta.url));
function run(args: string[], env: NodeJS.ProcessEnv = process.env): void {
  const done = spawnSync("pnpm", args, {
    cwd: root,
    env,
    stdio: "inherit",
    shell: process.platform === "win32",
  });
  if (done.status !== 0) process.exit(done.status ?? 1);
}

const electron = electronPath();
// Always: the app reads what the page of this tree says, and an older build may say less.
run(["--filter", "@taskville/web", "build"]);
run(["exec", "tsc", "--noEmit", "-p", "apps/desktop/tsconfig.json"]);
run(
  ["exec", "vitest", "run", "-c", "apps/desktop/e2e/vitest.config.ts", ...process.argv.slice(2)],
  {
    ...process.env,
    TASKVILLE_ELECTRON: electron,
  },
);
