// The self-hosted relay is not offered on Windows: it guards its files by file modes.

import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runCli } from "../src/node/cli.ts";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "tv-relay-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("relay on Windows", () => {
  it.each([[["add", "Desk"]], [["list"]], [["serve", "--keys", "keys.json"]], [[]]])(
    "says in one sentence that it is not offered there, and does nothing (%j)",
    async (args) => {
      const out: string[] = [];
      const err: string[] = [];
      const code = await runCli(args, {
        platform: "win32",
        env: { RELAY_HOME: join(dir, "home") },
        out: (line) => out.push(line),
        err: (line) => err.push(line),
        stopped: async () => {},
      });
      expect({ code, out, err }).toEqual({
        code: 1,
        out: [],
        err: ["The self-hosted relay is not offered on Windows yet; run it on Linux or macOS."],
      });
      expect(existsSync(join(dir, "home"))).toBe(false);
    },
  );
});
