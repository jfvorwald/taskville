// What the packaged app keeps of its surroundings, and where it does not start. A command it runs,
// such as `init` from the connect screen, runs under the Node that is packed with it, and the hooks
// that writes name that Node for as long as the project is connected. That Node is a plain one: the
// fuses of Electron's program say nothing to it.
import { join } from "node:path";

/**
 * Each but the last two names code that a plain Node loads. `APPIMAGE` is another program's: we are
 * none. The last one makes Electron start without its sandbox: on Linux the start script takes it
 * away in time, elsewhere the guard does not start with it.
 */
export const DROPPED = [
  "NODE_OPTIONS",
  "NODE_PATH",
  "NODE_COMPILE_CACHE",
  "NODE_REPL_EXTERNAL_MODULE",
  "OPENSSL_CONF",
  "OPENSSL_MODULES",
  "APPIMAGE",
  "ELECTRON_DISABLE_SANDBOX",
];

export function ownEnvironment(env: NodeJS.ProcessEnv, app: string, platform: string): void {
  const same = (name: string) => (platform === "win32" ? name.toUpperCase() : name);
  const gone = new Set([...DROPPED, "TASKVILLE_NODE"]);
  for (const name of Object.keys(env)) if (gone.has(same(name))) delete env[name];
  // Not only where none is named: the surroundings do not choose the program the app runs.
  env.TASKVILLE_NODE = join(app, "../node", platform === "win32" ? "node.exe" : "bin/node");
}

/** Why the app does not start from where it is, if it does not. */
export function refusedPlace(program: string, platform: string): string | undefined {
  // macOS runs a downloaded app that was not moved from a copy that is gone when it closes.
  if (platform !== "darwin" || !program.includes("/AppTranslocation/")) return undefined;
  return "Move Taskville.app to your Applications folder with the Finder, then open it again.";
}
