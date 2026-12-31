// The packaged app's first lines, before the app itself: what it takes on its command line, and
// where it does not start from. What the environment may tell Electron's
// program itself (NODE_OPTIONS, running as plain Node, --inspect) is closed by fuses in the binary,
// which no script has to remember.
import { writeSync } from "node:fs";
import { app, dialog } from "electron";
import { refusedPlace } from "../scripts/pack/environment.ts";
import { refusedSwitch } from "../scripts/pack/switches.ts";

// Asked of Chromium as well, so a way of writing them that we read differently does not pass.
const DEBUGGING = ["remote-debugging-port", "remote-debugging-pipe", "remote-debugging-address"];

const refused =
  refusedSwitch(process.argv.slice(1), process.platform) ??
  DEBUGGING.find((name) => app.commandLine.hasSwitch(name));
if (refused !== undefined) {
  writeSync(2, `Taskville: this build does not take ${refused.trim().split("=")[0]}.\n`);
  // Before the app is ready: nothing has opened a port yet, and no window is made.
  process.exit(1);
}

// Electron switches its sandbox off for a variable as well, before a line of ours runs. Asked of
// Chromium, so whatever else comes to do the same is caught too.
const unsafe = app.commandLine.hasSwitch("no-sandbox")
  ? "Taskville does not run without its sandbox. Take ELECTRON_DISABLE_SANDBOX out of your environment, then start it again."
  : undefined;

// A dialog too: nobody who double-clicked reads the line.
const why = unsafe ?? refusedPlace(process.execPath, process.platform);
if (why !== undefined) {
  writeSync(2, `Taskville: ${why}\n`);
  dialog.showErrorBox("Taskville", why);
  process.exit(1);
}
