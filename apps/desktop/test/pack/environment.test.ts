// What the packaged app keeps of its surroundings. A command it runs (the connect screen's `init`)
// runs under a plain Node, which would take these; fuses close them for Electron's program alone.
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { ownEnvironment, refusedPlace } from "../../scripts/pack/environment.ts";

const app = fileURLToPath(new URL("../../packaged", import.meta.url));

describe("the environment of the packaged app", () => {
  it("names the Node that is packed with it, whatever was named before", () => {
    const env: NodeJS.ProcessEnv = { TASKVILLE_NODE: "/elsewhere/node", PATH: "/usr/bin" };
    ownEnvironment(env, app, "linux");
    expect(env).toEqual({ TASKVILLE_NODE: join(app, "../node/bin/node"), PATH: "/usr/bin" });
    ownEnvironment(env, app, "win32");
    expect(env.TASKVILLE_NODE).toBe(join(app, "../node/node.exe"));
  });

  it("drops what would make that Node run other code, and another program's AppImage", () => {
    const env: NodeJS.ProcessEnv = {
      NODE_OPTIONS: "--require=/elsewhere/x.js",
      NODE_PATH: "/elsewhere",
      NODE_COMPILE_CACHE: "/elsewhere",
      NODE_REPL_EXTERNAL_MODULE: "/elsewhere/x.js",
      OPENSSL_CONF: "/elsewhere/openssl.cnf",
      OPENSSL_MODULES: "/elsewhere",
      APPIMAGE: "/elsewhere/Other.AppImage",
      ELECTRON_DISABLE_SANDBOX: "1",
    };
    ownEnvironment(env, app, "linux");
    expect(Object.keys(env)).toEqual(["TASKVILLE_NODE"]);
  });

  it("drops them under Windows' names in any case", () => {
    const env: NodeJS.ProcessEnv = { Node_Options: "--require=x", taskville_node: "x" };
    ownEnvironment(env, app, "win32");
    expect(Object.keys(env)).toEqual(["TASKVILLE_NODE"]);
  });
});

describe("where the packaged app runs from", () => {
  const moved = "/private/var/folders/a/b/T/AppTranslocation/0-1/d/Taskville.app/Contents/MacOS/x";

  it("is not macOS' temporary copy, whose path is gone with the app", () => {
    expect(refusedPlace(moved, "darwin")).toMatch(/Move Taskville\.app .*Applications/);
  });

  it("is anywhere else", () => {
    expect(refusedPlace("/Applications/Taskville.app/Contents/MacOS/x", "darwin")).toBeUndefined();
    expect(refusedPlace(moved, "linux")).toBeUndefined();
  });
});
