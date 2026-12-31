// What the packaged app takes on its command line.
import { describe, expect, it } from "vitest";
import { refusedSwitch } from "../../scripts/pack/switches.ts";

const refused = (args: string[], platform = "linux") => refusedSwitch(args, platform);

describe("the command line of the packaged app", () => {
  it("takes its own two options and the screen", () => {
    expect(refused([])).toBeUndefined();
    expect(refused(["--home", "/tmp/h", "--port=4808"])).toBeUndefined();
    expect(
      refused([
        "--user-data-dir=/tmp/p",
        "--ozone-platform=headless",
        "--ozone-override-screen-size=1920,1080",
        "--ozone-platform-hint=auto",
      ]),
    ).toBeUndefined();
    expect(refused(["a-file", "--", "another"])).toBeUndefined();
  });

  it.each([
    "--remote-debugging-port=9222",
    "--remote-debugging-pipe",
    "--remote-debugging-address=0.0.0.0",
    "-remote-debugging-port=9222",
    "--inspect",
    "--inspect-brk=9229",
    "--renderer-cmd-prefix=/tmp/x",
    "--utility-cmd-prefix=/tmp/x",
    "--gpu-launcher=/tmp/x",
    "--browser-subprocess-path=/tmp/x",
    "--js-flags=--expose-gc",
    "--load-extension=/tmp/x",
    "--no-sandbox",
    "--disable-web-security",
    "-e",
  ])("refuses %s", (arg) => {
    expect(refused(["--home=/tmp/h", arg])).toBe(arg);
  });

  // Chromium takes white space off an argument before it reads it, and Windows' more kinds of it
  // than the others'.
  it.each([
    " --no-sandbox",
    "\t--disable-web-security",
    "\n--remote-debugging-port=9222",
    " \t --inspect",
    "\u0085--no-sandbox",
    "\u00a0--no-sandbox",
    "\u3000-no-sandbox",
  ])("refuses %j, white space before it or not", (arg) => {
    for (const platform of ["linux", "darwin", "win32"]) expect(refused([arg], platform)).toBe(arg);
  });

  it("takes its own switches with white space before them too", () => {
    expect(refused([" --home=/tmp/h", " a file", " "])).toBeUndefined();
  });

  it("refuses a switch after --, where someone might read none", () => {
    expect(refused(["--", "--remote-debugging-port=1"])).toBe("--remote-debugging-port=1");
  });

  it("reads Windows as Chromium does there: a slash, and either case", () => {
    expect(refused(["/remote-debugging-port=1"], "win32")).toBe("/remote-debugging-port=1");
    expect(refused(["--Remote-Debugging-Port=1"], "win32")).toBe("--Remote-Debugging-Port=1");
    expect(refused([" /remote-debugging-port=1"], "win32")).toBe(" /remote-debugging-port=1");
    expect(refused(["--Home=C:\\h"], "win32")).toBeUndefined();
    // Elsewhere a path starts with a slash.
    expect(refused(["--home", "/var/tmp/h"], "linux")).toBeUndefined();
  });

  it("lets the number macOS gives a process started by the Finder through", () => {
    expect(refused(["-psn_0_1234"], "darwin")).toBeUndefined();
    expect(refused(["-psn_0_1234"], "linux")).toBe("-psn_0_1234");
  });
});
