// M12.07: Ctrl-C on `--browser` where the browser hangs. It is in a process group of its own and no
// longer hears its driver end, so the run has to end it itself.

import { execFileSync } from "node:child_process";
import { afterAll, describe, expect, it } from "vitest";
import { Stack, until } from "./lib/proc.ts";
import { nothingLeft, run } from "./lib/runner.ts";

const stack = new Stack();
afterAll(() => stack.close());

const ps = (): string[] =>
  execFileSync("ps", ["-A", "-ww", "-o", "pid=,pgid=,args="], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  }).split("\n");

describe("Ctrl-C with a browser that hangs", () => {
  it("leaves no process of the browser and no folder", async () => {
    // The inner run takes the page's test alone, not this file again.
    const check = run(stack, [
      "--browser",
      "--page",
      process.env.REHEARSAL_PAGE as string,
      "page.",
    ]);
    // The one the others of the browser belong to: it has their profile and no `--type`.
    const browser = await until(
      "the browser",
      () => {
        const line = ps().find(
          (l) => l.includes(`--user-data-dir=${check.tmp}`) && !l.includes("--type="),
        );
        return line === undefined ? undefined : Number.parseInt(line, 10);
      },
      90_000,
    );
    const group = () => ps().filter((line) => Number(line.trim().split(/\s+/)[1]) === browser);
    stack.add(() => {
      try {
        process.kill(-browser, "SIGKILL");
      } catch {
        // Gone, as it should be.
      }
    });
    process.kill(-browser, "SIGSTOP");
    check.signal("SIGINT");
    expect(await check.ended()).toEqual({ code: 130 });
    await until("its group gone", () => group().length === 0, 10_000);
    await nothingLeft(check.tmp);
  }, 150_000);
});
