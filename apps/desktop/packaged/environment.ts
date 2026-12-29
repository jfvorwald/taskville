// The app's own environment, set before the app reads it. Apart from the guard, so that the copy
// that a driver attaches to still has it (docs/tasks/M13.08.md).
import { app } from "electron";
import { ownEnvironment } from "../scripts/pack/environment.ts";

ownEnvironment(process.env, app.getAppPath(), process.platform);
