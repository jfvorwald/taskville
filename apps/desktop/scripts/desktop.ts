// `pnpm desktop [--home <dir>] [--port N]`: starts the app from this checkout. Nothing else is
// passed on.
import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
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

// Windows gives a terminal's Ctrl-C to every program on it, and the app cannot take one: it would
// end at once and leave its engine's record. In a group of its own it hears none, and is asked from
// here. What it prints then comes through this command.
const windows = process.platform === "win32";
const child = spawn(electronPath(), [APP_DIR, ...args], {
  env,
  ...(windows ? { detached: true, stdio: ["ignore", "pipe", "pipe"] } : { stdio: "inherit" }),
});
child.stdout?.pipe(process.stdout);
child.stderr?.pipe(process.stderr);

let asked = false;
/** Asks the app on Windows to close, as a click on its window's X does. A second time, ends it. */
function close(): void {
  const taskkill = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "taskkill.exe");
  // It has no window yet while it starts: then there is nothing to ask.
  if (asked || spawnSync(taskkill, ["/PID", String(child.pid)], { stdio: "ignore" }).status !== 0) {
    child.kill();
  }
  asked = true;
}

if (windows) {
  for (const signal of ["SIGINT", "SIGBREAK", "SIGTERM", "SIGHUP"] as const) {
    process.on(signal, close);
  }
} else {
  // A terminal's Ctrl-C reaches the app by itself; passed on, it would be a second one, which ends
  // Electron at once.
  process.on("SIGINT", () => {});
  for (const signal of ["SIGTERM", "SIGHUP"] as const) {
    process.on(signal, () => child.kill(signal));
  }
}
child.on("close", (code) => process.exit(code ?? 1));
