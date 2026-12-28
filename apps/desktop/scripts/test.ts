// `pnpm test:desktop`: typechecks the Electron side and runs the real app (e2e/).
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { resolveWebDir } from "@taskville/engine/src/config/web-dir.ts";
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
if (resolveWebDir(process.env).dir === undefined) run(["--filter", "@taskville/web", "build"]);
run(["exec", "tsc", "--noEmit", "-p", "apps/desktop/tsconfig.json"]);
run(
  ["exec", "vitest", "run", "-c", "apps/desktop/e2e/vitest.config.ts", ...process.argv.slice(2)],
  {
    ...process.env,
    TASKVILLE_ELECTRON: electron,
  },
);
