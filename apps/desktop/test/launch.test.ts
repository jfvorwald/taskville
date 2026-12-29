import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { launchArgs, launchEnv, lookOrigin } from "../src/rules/launch.ts";

const from = resolve("/somewhere");

describe("launchArgs: what `pnpm desktop` hands to Electron", () => {
  it("passes --home and --port, in both forms, a relative home from where the person is", () => {
    expect(launchArgs(["--home", "h", "--port", "5000"], from)).toEqual({
      args: ["--home", resolve(from, "h"), "--port", "5000"],
      ignored: [],
    });
    expect(launchArgs(["--home=h", "--port=5000"], from)).toEqual({
      args: [`--home=${resolve(from, "h")}`, "--port=5000"],
      ignored: [],
    });
  });

  // A shell leaves the tilde in `--home=~/tv`: the engine takes it for the person's own folder.
  it("reads a tilde as the engine does", () => {
    expect(launchArgs(["--home=~/tv"], from)).toEqual({
      args: [`--home=${join(homedir(), "tv")}`],
      ignored: [],
    });
    expect(launchArgs(["--home", "~"], from)).toEqual({
      args: ["--home", homedir()],
      ignored: [],
    });
  });

  // An empty one would mean the folder the person is in, which the engine would make its home.
  it("leaves out an empty --home or --port, in both forms", () => {
    expect(launchArgs(["--home=", "--port="], from)).toEqual({
      args: [],
      ignored: ["--home=", "--port="],
    });
    expect(launchArgs(["--home", "", "--port", ""], from)).toEqual({
      args: [],
      ignored: ["--home", "--port"],
    });
  });

  it("passes no switch of Electron's or Chromium's, and names what it left out", () => {
    const given = [
      "--",
      "--remote-debugging-port=9222",
      "--inspect",
      "--no-sandbox",
      "extra",
      "--home",
      "h",
      "--home",
    ];
    expect(launchArgs(given, from)).toEqual({
      args: ["--home", resolve(from, "h")],
      ignored: ["--remote-debugging-port=9222", "--inspect", "--no-sandbox", "extra", "--home"],
    });
  });

  it("takes no switch for the value of an option", () => {
    expect(launchArgs(["--port", "--remote-debugging-port=9222"], from)).toEqual({
      args: [],
      ignored: ["--port", "--remote-debugging-port=9222"],
    });
  });
});

// The launcher runs in the checkout: the variable is meant from where the person is, as `--home` is.
describe("launchEnv: the environment `pnpm desktop` hands to Electron", () => {
  it.each([
    ["tv", resolve(from, "tv")],
    ["~/tv", join(homedir(), "tv")],
    [resolve("/elsewhere"), resolve("/elsewhere")],
  ])("reads a TASKVILLE_HOME of %s as the engine does, from there", (given, home) => {
    expect(launchEnv({ TASKVILLE_HOME: given, PATH: "p" }, from)).toEqual({
      TASKVILLE_HOME: home,
      PATH: "p",
    });
  });

  // Empty is unset to the engine: made a path, it would be the folder the person is in.
  it("leaves an empty or missing one alone", () => {
    expect(launchEnv({ TASKVILLE_HOME: "" }, from)).toEqual({ TASKVILLE_HOME: "" });
    expect(launchEnv({ PATH: "p" }, from)).toEqual({ PATH: "p" });
  });
});

// The door to a home is the app's to keep, so that its window can say why it is shut (main.ts).
describe.runIf(process.platform === "win32")("a home that Windows' door is shut to", () => {
  const share = "\\\\127.0.0.1\\tv-shut\\home";

  it("is handed to the app as it was given", () => {
    expect(launchArgs(["--home", share], from).args).toEqual(["--home", share]);
    expect(launchEnv({ TASKVILLE_HOME: share }, from).TASKVILLE_HOME).toBe(share);
  });
});

describe("lookOrigin: where an engine started from the home would listen", () => {
  const homes: string[] = [];
  afterAll(() => {
    for (const home of homes) rmSync(home, { recursive: true, force: true });
  });
  const homeWith = (config?: string) => {
    const home = mkdtempSync(join(tmpdir(), "tv-look-"));
    homes.push(home);
    if (config !== undefined) writeFileSync(join(home, "config.json"), config, { mode: 0o600 });
    return home;
  };

  it("is the port of the option, else the usual one", () => {
    expect(lookOrigin(homeWith(), "5000")).toBe("http://127.0.0.1:5000");
    expect(lookOrigin(homeWith(), undefined)).toBe("http://127.0.0.1:4807");
  });

  // On Windows a config file has to be private in a way that a test's file is not.
  it.skipIf(process.platform === "win32")("is the home's port where no option names one", () => {
    expect(lookOrigin(homeWith('{"port":5001}'), undefined)).toBe("http://127.0.0.1:5001");
    expect(lookOrigin(homeWith('{"port":5001}'), "5000")).toBe("http://127.0.0.1:5000");
  });

  // Another port than the one asked for is not looked at in its place.
  it.each([
    ["a config file that cannot be read", "{", "5000"],
    ["a port that is none", undefined, "no"],
    ["a port out of range", undefined, "70000"],
    // `taskville start` takes digits only, so no engine of this home would be there.
    ["a port in hexadecimal", undefined, "0x12c7"],
    ["a port with an exponent", undefined, "4.807e3"],
    ["a port with spaces", undefined, " 4807"],
    ["an empty port", undefined, ""],
  ])("is not known with %s", (_what, config, port) => {
    expect(lookOrigin(homeWith(config), port)).toBeUndefined();
  });
});
