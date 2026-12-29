// `pnpm desktop [--home <dir>] [--port N]`: starts the app from this checkout. Nothing else is
// passed on.
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { launchArgs, launchEnv } from "../src/rules/launch.ts";
import { APP_DIR, electronPath } from "./electron.ts";

// pnpm runs scripts from the checkout: a relative home is meant from where the person is.
const from = process.env.INIT_CWD ?? process.cwd();
const { args, ignored } = launchArgs(process.argv.slice(2), from);
if (ignored.length > 0) {
  console.error(
    `taskville desktop: left out ${ignored.join(" ")}: only --home and --port are passed on.`,
  );
}

const env = launchEnv(process.env, from);
// The Node that runs this is the one `taskville init` runs under, and the one its hooks then name.
env.TASKVILLE_NODE ??= process.execPath;
delete env.ELECTRON_RUN_AS_NODE; // Some editors' terminals set it; Electron would be plain Node.
// Under WSL, Mesa draws in software and Chromium then shows no city, unless it is told to use the
// card. It has to be said before the app starts: the graphics process does not hear it later.
if (process.platform === "linux" && existsSync("/dev/dxg")) env.GALLIUM_DRIVER ??= "d3d12";

const child = spawn(electronPath(), [APP_DIR, ...args], { stdio: "inherit", env });
// A terminal's Ctrl-C reaches the app by itself; passed on, it would be a second one, which ends
// Electron at once.
process.on("SIGINT", () => {});
for (const signal of ["SIGTERM", "SIGHUP"] as const) {
  process.on(signal, () => child.kill(signal));
}
child.on("exit", (code) => process.exit(code ?? 1));
