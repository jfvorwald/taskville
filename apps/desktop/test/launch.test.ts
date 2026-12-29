import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { launchArgs } from "../src/rules/launch.ts";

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
