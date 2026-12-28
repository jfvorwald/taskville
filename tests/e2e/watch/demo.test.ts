// M12.07: what `pnpm rehearse:watch` starts, against the stand-in page: the link serves the page,
// the view comes through the front with all three rigs, and ending it leaves nothing behind.

import { existsSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { startDemo } from "./demo.ts";
import { HERE, Stack, until } from "./lib/proc.ts";
import { online, viewer } from "./lib/relay.ts";
import { RIG, SIM_A, SIM_B } from "./lib/stage.ts";

describe("pnpm rehearse:watch", () => {
  it("serves the page and the view of three rigs, says it is invented, and ends it all", async () => {
    const said: string[] = [];
    const demo = await startDemo(join(HERE, "stand-in"), (line) => said.push(line));
    const stack = new Stack();
    const dir = demo.stage.dir;
    const pid = demo.stage.publisher().child.pid as number;
    try {
      const page = await fetch(`${demo.url}/`);
      expect(await page.text()).toContain("Everything here is invented");
      // No header of its own: the front adds the sign-in.
      const view = await viewer(stack, demo.url);
      expect(view.status()).toBe(200);
      await view.next("three rigs", (shown) => online(shown, RIG, SIM_A, SIM_B));
      const text = said.join("\n");
      expect(text).toContain("Everything here is invented");
      expect(text).toContain(`${demo.url}/`);
      // The publisher came in through the front, not past it.
      expect(demo.stage.record.requests).toEqual([]);
    } finally {
      await stack.close();
      await demo.close();
    }
    expect(existsSync(dir)).toBe(false);
    expect(demo.stage.publisher().exited()).toBe(true);
    await until("the publisher gone", () => {
      try {
        process.kill(pid, 0);
        return false;
      } catch {
        return true;
      }
    });
    await expect(fetch(`${demo.url}/`)).rejects.toThrow();
  });
});
