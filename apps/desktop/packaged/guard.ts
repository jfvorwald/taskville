// The packaged app's first lines, before the app itself: what it takes on its command line. The
// environment's part (NODE_OPTIONS, running as plain Node, --inspect) is closed by fuses in the
// binary, which no script has to remember.
import { writeSync } from "node:fs";
import { app } from "electron";
import { refusedSwitch } from "../scripts/pack/switches.ts";

// Asked of Chromium as well, so a way of writing them that we read differently does not pass.
const DEBUGGING = ["remote-debugging-port", "remote-debugging-pipe", "remote-debugging-address"];

const refused =
  refusedSwitch(process.argv.slice(1), process.platform) ??
  DEBUGGING.find((name) => app.commandLine.hasSwitch(name));
if (refused !== undefined) {
  writeSync(2, `Taskville: this build does not take ${refused.split("=")[0]}.\n`);
  // Before the app is ready: nothing has opened a port yet, and no window is made.
  process.exit(1);
}
