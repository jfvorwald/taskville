// What the packaged app starts with. The guard is first: the app is not touched if it refuses.
// Then its environment is set, before the app reads it.
// biome-ignore-all assist/source/organizeImports: the order is the point
import "./guard.js";
import "./environment.js";
import { join } from "node:path";
import { app } from "electron";
import "./apps/desktop/src/shell/main.js";

// Linux and Windows show a window's own icon in the taskbar; macOS shows the app's.
if (process.platform !== "darwin") {
  const icon = join(import.meta.dirname, "icon.png");
  app.on("browser-window-created", (_event, window) => window.setIcon(icon));
}
